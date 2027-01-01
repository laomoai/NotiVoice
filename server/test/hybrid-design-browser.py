"""Verify selected A+B layout with genuine loopback backend, synthetic connections and four actual viewports."""
import os,socket,subprocess,sys,tempfile,json
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
checks=[]
def ck(name,condition=True):assert condition,name;checks.append(name)
def run(browser,label,viewport):
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        proc=subprocess.Popen(['node',str(HERE/'ui-combined-fixture.mjs'),str(port),str(Path(tmp)/'fixture.sqlite')],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        assert proc.stdout.readline().strip()=='ready'
        ctx=browser.new_context(viewport=viewport,service_workers='block')
        try:
            hdr={'Origin':origin};assert ctx.request.post(origin+'/web/login',data={'email':'owner@example.invalid','password':'synthetic-password-fixture-only'},headers=hdr).ok
            for kind,name,slot,muted,enabled in [('webhook','日内观察 · 合成',1,False,True),('webhook','市场监测 · 合成',2,True,True),('webhook','服务告警 · 合成',3,False,False),('mcp','个人智能助手 · 合成',1,False,True),('mcp','开发协作 · 合成',2,False,True)]:
                assert ctx.request.post(origin+'/web/apps',data={'kind':kind,'name':name,'prefix':'合成前缀','slot':slot,'translate':False,'enabled':enabled,'muted':muted,'use_ai':False,'instruction':'','rule_set_id':''},headers=hdr).ok
            before=ctx.request.get(origin+'/web/state').json();blocked=[];errors=[];hold_preview=[False];pending_preview=[]
            def route(r):
                u=urlsplit(r.request.url)
                if u.netloc!=urlsplit(origin).netloc or u.path.startswith('/h/') or u.path=='/mcp':
                    blocked.append(u.path);return r.abort()
                if u.path=='/web/rules-preview' and hold_preview[0]:
                    pending_preview.append(r);return
                return r.continue_()
            ctx.route('**/*',route);page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.goto(origin+'/')
            expect(page.locator('#workspace')).to_be_visible()
            def fit():return page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            def snap(name):page.screenshot(path=str(OUT/f'{label}-{name}.png'));ck(label+' fit '+name,fit())
            desktop=viewport['width']>=1000
            order=['inbox','brief','connections','devices','rules','settings']
            titles=['最新通知','智能简报','我的连接','我的设备','规则库','设置']
            short=['最新','简报','连接','设备','规则','设置']
            ck(label+' global nav exact six accessible names',[page.locator('nav button').nth(i).get_attribute('aria-label') for i in range(6)]==titles)
            ck(label+' DOM nav order exact',[page.locator('nav button').nth(i).get_attribute('id') for i in range(6)]==order)
            ck(label+' mobile short names exact',[page.locator('nav button').nth(i).get_attribute('data-short') for i in range(6)]==short)
            page.locator('#inbox').focus()
            for i,id in enumerate(order):
                ck(label+' keyboard focus '+id,page.evaluate('document.activeElement.id')==id)
                if i<5:page.keyboard.press('Tab')
            for id,title in zip(order,titles):
                page.locator('#'+id).click();expect(page.locator('#workspace h1')).to_have_text(title);expect(page).to_have_title('NotiVoice · '+title)
                ck(label+' correct title and current nav '+id,page.locator('#'+id).get_attribute('aria-current')=='true')
            page.locator('#inbox').click();expect(page.locator('#workspace h1')).to_have_text('最新通知');snap('latest-notifications')
            nav=page.locator('body>header nav')
            if desktop:
                ck(label+' fixed side nav',nav.evaluate('(e)=>getComputedStyle(e.parentElement).position==="fixed"&&getComputedStyle(e).flexDirection==="column"'))
            else:
                ck(label+' mobile one nav row without overflow',nav.evaluate('(e)=>new Set([...e.children].map(x=>Math.round(x.getBoundingClientRect().top))).size===1&&e.scrollWidth<=e.clientWidth+1'))
                ck(label+' mobile nav touch targets',nav.evaluate('(e)=>[...e.children].every(x=>x.getBoundingClientRect().height>=44)'))
                ck(label+' mobile entire header <=85px',nav.evaluate('(e)=>e.parentElement.getBoundingClientRect().height<=85'))
            page.locator('#connections').click();expect(page.locator('#type-webhook')).to_be_visible();ck(label+' Webhook list four only',page.locator('.connection-row').count()==4)
            snap('webhook-list')
            page.locator('.connection-row').filter(has_text='日内观察 · 合成').get_by_role('button',name='管理').click();expect(page.locator('#connectionDialog')).to_be_visible()
            ck(label+' correct selected row',page.locator('.connection-selected').count()==1 and page.locator('.connection-selected').inner_text().find('日内观察')>=0)
            ck(label+' Webhook address remains masked',page.locator('#receiver').get_attribute('type')=='password')
            if desktop:ck(label+' list and inspector physically side by side',page.evaluate('''()=>{const l=document.querySelector('#list').getBoundingClientRect(),d=document.querySelector('#connectionDialog').getBoundingClientRect();return l.right<d.left&&l.width>300&&d.width>400}'''))
            else:ck(label+' mobile detail fills viewport',page.locator('#connectionDialog').evaluate('(e)=>Math.abs(e.getBoundingClientRect().width-innerWidth)<=1'))
            ck(label+' save stays visible',page.locator('#save').evaluate('(e)=>e.getBoundingClientRect().bottom<=innerHeight'))
            snap('webhook-editor');page.locator('#close').click();expect(page.locator('#connectionDialog')).not_to_be_visible();expect(page.locator('.connection-selected')).to_have_count(0);ck(label+' selection clears')
            page.locator('#type-mcp').click();ck(label+' isolated MCP rows only',page.locator('.connection-row').count()==2);snap('mcp-list')
            page.locator('.connection-row').filter(has_text='个人智能助手 · 合成').get_by_role('button',name='管理').click();expect(page.locator('#credential')).to_be_visible()
            ck(label+' MCP true endpoint masked token',page.locator('#receiver').input_value()==origin+'/mcp' and page.locator('#credential input').get_attribute('type')=='password')
            snap('mcp-editor');page.locator('#close').click();expect(page.locator('#connectionDialog')).not_to_be_visible()
            page.locator('#rules').click();expect(page.get_by_role('tablist',name='规则集')).to_be_visible()
            tabs=page.get_by_role('tablist',name='规则集')
            ck(label+' three top rule-set tabs, exactly one active',tabs.get_by_role('tab').count()==3 and tabs.locator('[aria-selected=true]').count()==1)
            ck(label+' tab strip above rule entries, none duplicated left',page.evaluate('''()=>{const t=document.querySelector('.rule-set-tabs'),s=document.querySelector('.rule-side');return !s.contains(t)&&t.getBoundingClientRect().bottom<=s.getBoundingClientRect().top+1&&s.querySelectorAll('.rule-set-button').length===0}'''))
            active=tabs.locator('[aria-selected=true]');active.focus();page.keyboard.press('ArrowRight')
            ck(label+' arrow moves focus without activation',page.evaluate("document.activeElement.getAttribute('aria-selected')")== 'false' and tabs.locator('[aria-selected=true]').count()==1)
            snap('rules-tab-focus-versus-active')
            page.keyboard.press('Enter');expect(tabs.locator('[aria-selected=true]')).to_contain_text('订单状态')
            ck(label+' keyboard activation selects one exact tab',tabs.locator('[aria-selected=true]').count()==1 and page.locator('.rule-item-button').count()==3)
            page.keyboard.press('End');ck(label+' End focuses last but does not activate',page.evaluate("document.activeElement.id")=='rule-set-tab-2' and '订单状态' in tabs.locator('[aria-selected=true]').inner_text())
            page.keyboard.press('Space');expect(tabs.locator('[aria-selected=true]')).to_contain_text('系统告警')
            ck(label+' Space activates exact last set',tabs.locator('[aria-selected=true]').count()==1 and page.locator('.rule-item-button').count()==3)
            if not desktop:ck(label+' active last tab scrolls into local viewport',tabs.evaluate('''(e)=>{const t=e.querySelector('[aria-selected=true]').getBoundingClientRect(),b=e.getBoundingClientRect();return e.scrollLeft>0&&t.left>=b.left-1&&t.right<=b.right+1}''') and fit())
            page.keyboard.press('Home');ck(label+' Home focuses first while active unchanged',page.evaluate("document.activeElement.id")=='rule-set-tab-0' and '系统告警' in tabs.locator('[aria-selected=true]').inner_text())
            if not desktop:ck(label+' tab scroll remains local',tabs.evaluate('(e)=>e.scrollWidth>=e.clientWidth') and fit())
            page.keyboard.press('Enter');expect(tabs.locator('[aria-selected=true]')).to_contain_text('行情结构');ck(label+' rule entry list exact market',page.locator('.rule-item-button').count()==6)
            if not desktop:page.locator('.rule-item-button').first.click()
            expect(page.locator('.rule-row')).to_be_visible()
            page.get_by_label('规则名称').fill('合成未保存草稿')
            tabs.get_by_role('tab',name='订单状态',exact=False).click();expect(page.locator('#confirmDialog')).to_be_visible();page.locator('#confirmCancel').click()
            expect(tabs.locator('[aria-selected=true]')).to_contain_text('行情结构')
            ck(label+' cancel switch preserves original draft and selected tab',page.get_by_label('规则名称').input_value()=='合成未保存草稿' and tabs.locator('[aria-selected=true]').count()==1)
            tabs.get_by_role('tab',name='订单状态',exact=False).click();expect(page.locator('#confirmDialog')).to_be_visible();page.locator('#confirmYes').click()
            expect(tabs.locator('[aria-selected=true]')).to_contain_text('订单状态')
            ck(label+' confirmed discard changes set without write',page.locator('.rule-item-button').count()==3)
            tabs.get_by_role('tab',name='行情结构',exact=False).click()
            expect(tabs.locator('[aria-selected=true]')).to_contain_text('行情结构')
            if not desktop:page.locator('.rule-item-button').first.click()
            expect(page.locator('.rule-row')).to_be_visible()
            ck(label+' returning market original draft not saved',page.get_by_label('规则名称').input_value()=='离开区间')
            ck(label+' one rule editor not stacked',page.locator('.rule-row:visible').count()==1)
            if not desktop:
                page.locator('.rule-mobile-back').click();expect(page.locator('.rule-item-list')).to_be_visible();snap('rules-tabs-and-entries')
                ck(label+' back preserves current set and focuses current entry',tabs.locator('[aria-selected=true]').count()==1 and page.evaluate("document.activeElement.classList.contains('rule-item-button')"))
                page.locator('.rule-item-button').first.click()
            page.evaluate('window.scrollTo(0,0)');snap('rules-editor')
            ck(label+' natural document layout without nested vertical scroll',page.evaluate('''()=>['.rule-layout','.rule-side','.rule-card-body'].every(q=>{const e=document.querySelector(q);return getComputedStyle(e).overflowY==='visible'&&getComputedStyle(e).maxHeight==='none'&&e.scrollHeight<=e.clientHeight+1})'''))
            if not desktop:
                ck(label+' existing set metadata collapsed',not page.locator('.rule-set-meta').evaluate('(e)=>e.open'))
                page.get_by_label('匹配模板').scroll_into_view_if_needed()
                ck(label+' match input reachable by outer document',page.get_by_label('匹配模板').evaluate('(e)=>e.getBoundingClientRect().bottom<=innerHeight'))
                page.locator('.rule-set-meta summary').click();ck(label+' metadata can expand',page.get_by_label('规则集名称').is_visible())
                page.locator('.rule-set-meta summary').click()
            elif viewport['height']>=900:
                ck(label+' desktop both templates remain in natural editor',page.evaluate('''()=>{const b=document.querySelector('.rule-card-body').getBoundingClientRect(),r=[...document.querySelectorAll('.rule-row textarea')].map(e=>e.getBoundingClientRect());return r.length===2&&r.every(x=>x.top>=b.top&&x.bottom<=b.bottom)}'''))
            page.get_by_role('button',name='保存规则集').evaluate("(e)=>e.scrollIntoView({block:'center',behavior:'instant'})")
            ck(label+' rule save reachable by outer document',page.get_by_role('button',name='保存规则集').evaluate('(e)=>{const r=e.getBoundingClientRect();return r.top>=-1&&r.bottom<=innerHeight+1}'))
            page.locator('.rule-preview summary').click();page.locator('.rule-preview textarea').fill('synthetic delayed preview')
            hold_preview[0]=True;page.get_by_role('button',name='测试这套规则').click();page.wait_for_timeout(100)
            ck(label+' old rule preview in flight',len(pending_preview)==1)
            tabs.get_by_role('tab',name='订单状态',exact=False).click();expect(tabs.locator('[aria-selected=true]')).to_contain_text('订单状态')
            pending_preview.pop().fulfill(status=500,json={'message':'synthetic old preview failure'})
            page.wait_for_timeout(100);expect(page.locator('[role=status]')).not_to_be_visible()
            ck(label+' stale old preview failure does not enter new set',page.locator('.rule-preview output').text_content()=='' and tabs.locator('[aria-selected=true]').count()==1)
            def hold_rule_preview(text):
                if not desktop:page.locator('.rule-item-button').first.click()
                page.locator('.rule-preview summary').click();page.locator('.rule-preview textarea').fill(text)
                page.get_by_role('button',name='测试这套规则').click();page.wait_for_timeout(120)
                assert len(pending_preview)==1
            hold_rule_preview('synthetic current page error')
            pending_preview.pop().fulfill(status=500,json={'message':'synthetic current preview failure'})
            expect(page.locator('.rule-preview output')).to_contain_text('synthetic current preview failure')
            expect(page.locator('[role=status]')).to_contain_text('synthetic current preview failure')
            ck(label+' current preview errors still visible')
            page.locator('.rule-preview textarea').fill('synthetic stale route error')
            page.get_by_role('button',name='测试这套规则').click();page.wait_for_timeout(120)
            assert len(pending_preview)==1
            page.locator('#inbox').click();expect(page.locator('#workspace h1')).to_have_text('最新通知')
            pending_preview.pop().fulfill(status=500,json={'message':'synthetic detached preview failure'});page.wait_for_timeout(120)
            expect(page.locator('[role=status]')).not_to_be_visible()
            ck(label+' detached old preview HTTP500 cannot toast inbox')
            page.locator('#rules').click();expect(tabs).to_be_visible()
            hold_rule_preview('synthetic stale route success')
            page.locator('#inbox').click();expect(page.locator('#workspace h1')).to_have_text('最新通知')
            pending_preview.pop().fulfill(status=200,json={'status':'matched','rule':'synthetic','text':'synthetic late success'});page.wait_for_timeout(120)
            expect(page.locator('[role=status]')).not_to_be_visible()
            ck(label+' detached old preview success cannot change inbox',page.get_by_text('synthetic late success',exact=True).count()==0)
            page.locator('#settings').click();page.locator('.settings-menu-item').filter(has_text='AI 服务').click();expect(page.get_by_label('服务商')).to_be_visible();snap('ai-settings')
            ck(label+' API key unpopulated masked',page.get_by_label('API Key').input_value()=='' and page.get_by_label('API Key').get_attribute('type')=='password')
            ck(label+' settings only existing three sections',page.locator('.settings-menu-item').count()==3)
            after=ctx.request.get(origin+'/web/state').json()
            ck(label+' no write, same apps and history',after['apps']==before['apps'] and after['messages']==before['messages'])
            if not desktop:
                page.locator('.settings-menu-item').filter(has_text='账号与安全').click();expect(page.locator('.mobile-logout')).to_be_visible();page.locator('.mobile-logout').click();expect(page.locator('#login')).to_be_visible();expect(page).to_have_title('NotiVoice · 登录');ck(label+' mobile account logout same session action')
            else:ck(label+' desktop header logout retained',page.locator('#logout').is_visible())
            ck(label+' no external and no JS error',not blocked and not errors)
            print(label,'PASS',flush=True)
        finally:ctx.close();proc.terminate();proc.wait(timeout=5)
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.getenv('NV_CHROMIUM_PATH') or None,headless=True,args=['--disable-background-networking','--no-proxy-server'])
    try:
        for label,view in [('desktop',{'width':1440,'height':900}),('laptop',{'width':1280,'height':720}),('mobile',{'width':390,'height':844}),('small',{'width':320,'height':568})]:run(browser,label,view)
    finally:browser.close()
(OUT/'checks.json').write_text(json.dumps(checks,ensure_ascii=False,indent=2)+'\n')
print('PASS',len(checks),'hybrid layout checks')
