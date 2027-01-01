"""Isolated browser+real loopback HTTP, no API credentials/network."""
import os,sys,socket,subprocess,tempfile
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
here=Path(__file__).resolve().parent
out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
checks=[]
def ck(name,ok=True):assert ok,name;checks.append(name)
owner='owner@example.invalid';old='synthetic-password-fixture-only';new='synthetic-browser-changed-password'
def run(browser,name,view):
    with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(dir=out) as d:
        proc=subprocess.Popen(['node',str(here/'ui-combined-fixture.mjs'),str(port),str(Path(d)/'db')],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        assert proc.stdout.readline().strip()=='ready'
        ctx=browser.new_context(viewport=view,service_workers='block');other=browser.new_context()
        try:
            login={'email':owner,'password':old};headers={'Origin':origin}
            for c in (ctx,other):ck(name+' initial login',c.request.post(origin+'/web/login',data=login,headers=headers).status==200)
            initial=ctx.request.get(origin+'/web/state').json()
            posts=[];outside=[];errors=[]
            def route(r):
                path=urlsplit(r.request.url).path
                if urlsplit(r.request.url).netloc!=urlsplit(origin).netloc:
                    outside.append(path);return r.abort()
                if path=='/web/password-change':posts.append(path)
                assert not path.startswith('/h/') and path!='/mcp'
                r.continue_()
            ctx.route('**/*',route)
            page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin);expect(page.locator('#workspace')).to_be_visible()
            page.locator('#settings').click();box=page.locator('.account-password');expect(box).to_be_visible()
            ck(name+' collapsed initially',box.get_attribute('open') is None)
            box.locator('summary').click();fields=page.locator('.password-form input')
            expect(fields).to_have_count(3)
            ck(name+' all masked',fields.evaluate_all('(es)=>es.every(e=>e.type==="password")'))
            ck(name+' no horizontal overflow',page.evaluate('document.documentElement.scrollWidth <= innerWidth'))
            page.screenshot(path=str(out/(name+'-password.png')),full_page=True)
            button=box.get_by_role('button',name='修改并重新登录')
            fields.nth(0).fill(old);fields.nth(1).fill('short');fields.nth(2).fill('short');button.click()
            expect(box.locator('.password-feedback')).to_contain_text('至少16')
            ck(name+' weak password local no request',len(posts)==0)
            fields.nth(1).fill(new);fields.nth(2).fill(new+'mismatch');button.click()
            ck(name+' mismatch no request',len(posts)==0)
            fields.nth(0).fill('wrong');fields.nth(2).fill(new);button.click()
            expect(box.locator('.password-feedback')).to_have_text('当前密码不正确。')
            ck(name+' wrong old rejected',len(posts)==1 and fields.nth(0).input_value()=='')
            fields.nth(0).fill(old);button.click()
            expect(page.locator('#loginNotice')).to_be_visible();expect(page.locator('#loginNotice')).to_contain_text('所有网页会话已退出')
            ck(name+' one success request',len(posts)==2)
            ck(name+' old other browser invalid',other.request.get(origin+'/web/state').status==401)
            ck(name+' login password cleared',page.locator('#login [name=password]').input_value()=='')
            page.screenshot(path=str(out/(name+'-relogin.png')),full_page=True)
            ck(name+' old password rejected',other.request.post(origin+'/web/login',data=login,headers=headers).status==401)
            ck(name+' new login accepted',ctx.request.post(origin+'/web/login',data={'email':owner,'password':new},headers=headers).status==200)
            after=ctx.request.get(origin+'/web/state').json()
            for k in ['apps','messages','devices','rules','ai','modelSettings']:ck(name+' '+k+' retained',initial[k]==after[k])
            ck(name+' zero external and page errors',not outside and not errors)
        finally:ctx.close();other.close();proc.terminate();proc.wait(timeout=5)
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.getenv("NV_CHROMIUM_PATH") or None,headless=True,args=["--disable-background-networking","--no-proxy-server"])
    for name,view in [('1440',{'width':1440,'height':900}),('1280',{'width':1280,'height':800}),('390',{'width':390,'height':844}),('320',{'width':320,'height':568})]:run(browser,name,view)
    browser.close()
print(f'{len(checks)}/{len(checks)} PASS')
