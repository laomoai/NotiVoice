"""Actual loopback AI-rule UI with the real server and injected synthetic model responses."""
import json, os, socket, subprocess, sys, tempfile
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
checks=[]
def ck(name,v=True):assert v,name;checks.append(name)
def run(browser,label,viewport):
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        proc=subprocess.Popen(['node',str(HERE/'ui-combined-fixture.mjs'),str(port),str(Path(tmp)/'fixture.sqlite')],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        assert proc.stdout.readline().strip()=='ready'
        ctx=browser.new_context(viewport=viewport,service_workers='block')
        try:
            hdr={'Origin':origin};assert ctx.request.post(origin+'/web/login',data={'email':'owner@example.invalid','password':'synthetic-password-fixture-only'},headers=hdr).ok
            before=ctx.request.get(origin+'/web/state').json();outside=[];errors=[];calls=[];holds=[];holding=[False]
            def route(r):
                u=urlsplit(r.request.url)
                if u.netloc!=urlsplit(origin).netloc or u.path.startswith('/h/') or u.path=='/mcp':
                    outside.append(u.path);return r.abort()
                if u.path=='/web/rules-generate':
                    calls.append(r.request.post_data_json)
                    if holding[0]:holds.append((r,r.fetch()));return
                return r.continue_()
            ctx.route('**/*',route);page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.goto(origin+'/')
            expect(page.locator('#workspace')).to_be_visible()
            page.locator('#rules').click();expect(page.get_by_role('tablist',name='规则集')).to_be_visible()
            tabs=page.get_by_role('tablist',name='规则集')
            def open_ai():
                expect(page.get_by_role('tablist',name='规则集')).to_be_visible()
                if viewport['width']<=680 and not page.locator('.rule-side').is_visible():page.locator('.rule-mobile-back').click()
                page.get_by_role('button',name='AI 生成规则',exact=True).click();expect(page.locator('.rule-generator')).to_be_visible()
            def fill(idea='把监控温度转成中文，保留服务名和数值。',sample='Monitor CACHE temp -12.5%',target='监控CACHE温度-12.5%。'):
                if page.get_by_role('button',name='继续修改想法').is_visible():page.get_by_role('button',name='继续修改想法').click()
                page.get_by_label('你想让通知怎么处理？').fill(idea)
                if not page.locator('.rule-generator-examples').evaluate('(e)=>e.open'):page.locator('.rule-generator-examples summary').click()
                page.get_by_label('示例原文').fill(sample);page.get_by_label('期望中文').fill(target)
            def generate(accept=True):
                page.get_by_role('button',name='生成草稿',exact=True).click();expect(page.locator('#confirmDialog')).to_be_visible()
                expect(page.locator('#confirmMessage')).to_contain_text('api.openai.com')
                expect(page.locator('#confirmMessage')).to_contain_text('不会发送通知')
                page.locator('#confirmYes' if accept else '#confirmCancel').click();expect(page.locator('#confirmDialog')).not_to_be_visible()
            open_ai();fill();generate(False);ck(label+' cancel sends no AI request',calls==[])
            page.screenshot(path=str(OUT/f'{label}-ai-rule-input.png'))
            generate();expect(page.locator('.rule-generator-status')).to_contain_text('已添加未启用')
            ck(label+' only explicit input consent host model sent',len(calls)==1 and set(calls[0])=={'idea','sample','target','consent','host','model'} and calls[0]['consent'] is True and calls[0]['host']=='api.openai.com')
            ck(label+' AI draft not enabled',page.get_by_role('checkbox',name='启用规则',exact=True).is_checked() is False)
            expect(page.get_by_label('规则名称')).to_have_value('监控温度')
            expect(page.get_by_label('匹配模板')).to_have_value('Monitor {service:word} temp {n:number}%')
            expect(page.get_by_label('中文输出模板')).to_have_value('监控{service}温度{n}%。')
            expect(page.locator('.rule-generator-result')).to_contain_text('监控CACHE温度-12.5%。')
            ck(label+' input area folds after successful generation',not page.get_by_label('你想让通知怎么处理？').is_visible() and page.get_by_role('button',name='继续修改想法').is_visible())
            ck(label+' draft appended only, no write',ctx.request.get(origin+'/web/state').json()['rules']==before['rules'])
            ck(label+' natural outer scroll no vertical rule pane',page.evaluate('''()=>['.rule-layout','.rule-side','.rule-card-body'].every(q=>{let e=document.querySelector(q);return getComputedStyle(e).overflowY==='visible'&&getComputedStyle(e).maxHeight==='none'})'''))
            page.locator('.rule-generator-result').scroll_into_view_if_needed();page.screenshot(path=str(OUT/f'{label}-ai-rule-draft.png'))
            fill('请返回无效模板');generate()
            expect(page.locator('.rule-generator-status')).to_contain_text('没有添加草稿')
            ck(label+' invalid provider result does not append',page.locator('.rule-item-button').count()==7)
            # A held HTTP reply after switching to another set must not alter it.
            fill('生成另一条监控规则');holding[0]=True;generate();page.wait_for_timeout(200)
            ck(label+' one pending generation',len(holds)==1)
            tabs.get_by_role('tab',name='订单状态',exact=False).click();expect(page.locator('#confirmDialog')).to_be_visible();page.locator('#confirmYes').click()
            expect(tabs.locator('[aria-selected=true]')).to_contain_text('订单状态')
            old,reply=holds.pop();old.fulfill(response=reply);page.wait_for_timeout(120);holding[0]=False
            ck(label+' stale response cannot append to new group',page.locator('.rule-item-button').count()==3 and not page.locator('.rule-generator').is_visible())
            ck(label+' discarded draft never persisted',ctx.request.get(origin+'/web/state').json()['rules']==before['rules'])
            tabs.get_by_role('tab',name='行情结构',exact=False).click();open_ai();fill()
            generate();expect(page.locator('.rule-generator-status')).to_contain_text('已添加未启用')
            expect(page.get_by_role('checkbox',name='启用规则',exact=True)).not_to_be_checked()
            page.get_by_role('checkbox',name='启用规则',exact=True).check()
            expect(page.locator('.rule-generator-status')).to_contain_text('此前样例不再代表当前内容')
            ck(label+' manual edit invalidates previous generated sample',not page.locator('.rule-generator-result').is_visible())
            page.get_by_role('button',name='保存规则集').click();expect(page.locator('#confirmDialog')).to_be_visible()
            page.locator('#confirmYes').click();expect(page.locator('[role=status]')).to_contain_text('已保存')
            after=ctx.request.get(origin+'/web/state').json()
            m=next(r for r in after['rules'] if r['id']=='market-v1')
            ck(label+' only explicit enable and save activates generated rule',len(m['rules'])==7 and m['rules'][-1]['enabled'] is True and m['revision']==2)
            ck(label+' notification history and apps unaffected',after['messages']==before['messages'] and after['apps']==before['apps'])
            # Idea-only generation must be explicitly labelled a synthetic validation example.
            tabs.get_by_role('tab',name='订单状态',exact=False).click();open_ai()
            page.get_by_label('你想让通知怎么处理？').fill('只描述监控温度转换想法，不提供示例')
            generate();expect(page.locator('.rule-generator-status')).to_contain_text('已添加未启用')
            expect(page.locator('.rule-generator-result')).to_contain_text('系统构造的语法校验样例')
            expect(page.locator('.rule-generator-result')).to_contain_text('监控ALPHA温度-12.5%。')
            ck(label+' idea only produces clearly labelled generated sample',calls[-1]['sample']=='' and calls[-1]['target']=='')
            page.locator('#inbox').click();expect(page.locator('#confirmDialog')).to_be_visible();page.locator('#confirmYes').click();expect(page.locator('#workspace h1')).to_have_text('最新通知')
            ck(label+' idea-only discarded draft remains unsaved',ctx.request.get(origin+'/web/state').json()['rules']==after['rules'])
            # Unconfigured service points to existing settings; no generation request.
            assert ctx.request.post(origin+'/web/model',data={'remove':True},headers=hdr).ok
            page.reload();expect(page.locator('#workspace')).to_be_visible();page.locator('#rules').click()
            open_ai();expect(page.locator('.rule-generator')).to_contain_text('尚未配置 AI')
            expect(page.get_by_role('button',name='生成草稿',exact=True)).not_to_be_visible()
            page.get_by_role('button',name='前往 AI 服务设置').click();expect(page.locator('#workspace h1')).to_have_text('设置');expect(page.locator('.settings-menu-item[aria-current=true]')).to_contain_text('AI 服务')
            ck(label+' unconfigured model no extra call',len(calls)==5)
            ck(label+' no real outside or notifications or errors',not outside and not errors)
            print(label,'PASS',flush=True)
        finally:ctx.close();proc.terminate();proc.wait(timeout=5)
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.getenv('NV_CHROMIUM_PATH') or None,headless=True,args=['--disable-background-networking','--no-proxy-server'])
    try:
        for label,view in [('desktop',{'width':1440,'height':900}),('laptop',{'width':1280,'height':720}),('mobile',{'width':390,'height':844}),('small',{'width':320,'height':568})]:run(browser,label,view)
    finally:browser.close()
(OUT/'checks.json').write_text(json.dumps(checks,ensure_ascii=False,indent=2)+'\n')
print('PASS',len(checks),'AI rule UI checks')
