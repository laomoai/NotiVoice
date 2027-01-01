"""Independent real browser ABA and detached-route generation response controls."""
import os,socket,subprocess,sys,tempfile
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]);OUT.mkdir(parents=True,exist_ok=True)
checks=[]
def ck(n,v=True):assert v,n;checks.append(n)
def run(browser,label,viewport):
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        proc=subprocess.Popen(['node',str(HERE/'ui-combined-fixture.mjs'),str(port),str(Path(tmp)/'fixture.sqlite')],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        assert proc.stdout.readline().strip()=='ready'
        c=browser.new_context(viewport=viewport,service_workers='block')
        try:
            assert c.request.post(origin+'/web/login',data={'email':'owner@example.invalid','password':'synthetic-password-fixture-only'},headers={'Origin':origin}).ok
            before=c.request.get(origin+'/web/state').json();pending=[];calls=[];bad=[]
            def route(r):
                u=urlsplit(r.request.url)
                if u.netloc!=urlsplit(origin).netloc or u.path.startswith('/h/') or u.path=='/mcp':bad.append(u.path);return r.abort()
                if u.path=='/web/rules-generate':calls.append(1);pending.append((r,r.fetch()));return
                return r.continue_()
            c.route('**/*',route);page=c.new_page();page.goto(origin+'/');expect(page.locator('#workspace')).to_be_visible()
            page.locator('#rules').click();expect(page.get_by_role('tablist',name='规则集')).to_be_visible()
            page.get_by_role('button',name='AI 生成规则',exact=True).click()
            page.get_by_label('你想让通知怎么处理？').fill('监控温度转换为中文，保留服务和数值')
            def begin():
                page.get_by_role('button',name='生成草稿',exact=True).click();expect(page.locator('#confirmDialog')).to_be_visible()
                page.locator('#confirmYes').click();expect(page.locator('#confirmDialog')).not_to_be_visible()
                page.wait_for_timeout(120);assert len(pending)==1
                expect(page.get_by_role('button',name='生成草稿',exact=True)).to_be_disabled()
            begin()
            n=page.get_by_label('规则名称');old=n.input_value();n.fill('临时修改');n.fill(old)
            r,reply=pending.pop();r.fulfill(response=reply)
            expect(page.locator('.rule-generator-status')).to_contain_text('旧结果已忽略')
            ck(label+' same-value ABA invalidates in-flight draft',page.locator('.rule-item-button').count()==6 and not page.locator('.rule-generator-result').is_visible())
            begin();page.locator('#inbox').click();expect(page.locator('#workspace h1')).to_have_text('最新通知')
            r,reply=pending.pop();r.fulfill(response=reply);page.wait_for_timeout(120)
            expect(page.locator('[role=status]')).not_to_be_visible()
            ck(label+' detached rule generation no UI mutation',not page.locator('.rule-generator').count())
            page.locator('#rules').click();expect(page.get_by_role('tablist',name='规则集')).to_be_visible()
            ck(label+' no old draft, exactly two requests, no outside',page.locator('.rule-item-button').count()==6 and len(calls)==2 and not bad)
            after=c.request.get(origin+'/web/state').json();ck(label+' history and rules unchanged',before['rules']==after['rules'] and before['messages']==after['messages'])
            print(label,'PASS',flush=True)
        finally:c.close();proc.terminate();proc.wait(timeout=5)
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.getenv('NV_CHROMIUM_PATH') or None,headless=True,args=['--disable-background-networking','--no-proxy-server'])
    try:
        for label,viewport in [('desktop',{'width':1440,'height':900}),('small',{'width':320,'height':568})]:run(browser,label,viewport)
    finally:browser.close()
(OUT/'checks.txt').write_text('\n'.join(checks)+'\n');print('PASS',len(checks),'route/ABA checks')
