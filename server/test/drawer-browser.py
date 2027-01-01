"""Current corrected intent: actual outside click closes connection drawer,
guarding dirty edits. Local synthetic service only. Never sends notifications.
"""
import json,os,socket,subprocess,sys,tempfile
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
MODE=sys.argv[2] if len(sys.argv)>2 else 'candidate'
CHECKS=[]
def ck(name,ok=True):
    assert ok,name
    CHECKS.append(name)
def open_dialog(page,kind,manage):
    page.locator('#type-'+kind).click()
    if manage:page.get_by_role('button',name='管理',exact=True).first.click()
    else:page.locator('#add').click()
    expect(page.locator('#connectionDialog')).to_be_visible()
    expect(page.locator('#heading')).to_have_text(('管理 ' if manage else '新增 ')+('Webhook' if kind=='webhook' else 'MCP')+' 连接')
def outside_pos(page,view):
    r=page.locator('#connectionDialog').bounding_box();assert r
    if r['x']>3:return r['x']/2,view['height']/2
    if r['y']>3:return view['width']/2,r['y']/2
    if r['x']+r['width']<view['width']-3:return (r['x']+r['width']+view['width'])/2,view['height']/2
    if r['y']+r['height']<view['height']-3:return view['width']/2,(r['y']+r['height']+view['height'])/2
    return None
def outside_click(page,pos,touch):
    if touch:page.touchscreen.tap(*pos)
    else:page.mouse.click(*pos)
def discard(page,accept):
    expect(page.locator('#confirmDialog')).to_be_visible()
    expect(page.locator('#confirmYes')).to_have_text('放弃修改')
    if accept:page.locator('#confirmYes').click()
    else:page.locator('#confirmCancel').click()
    expect(page.locator('#confirmDialog')).not_to_be_visible()
def drag(page,start,end):
    page.mouse.move(*start);page.mouse.down();page.mouse.move(*end,steps=7);page.mouse.up()
def run(browser,label,view):
    with socket.socket() as s:
        s.bind(('127.0.0.1',0));port=s.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        p=subprocess.Popen(['/opt/homebrew/bin/node24',str(HERE/'ui-combined-fixture.mjs'),str(port),str(Path(tmp)/'fixture.sqlite')],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            assert p.stdout.readline().strip()=='ready',p.stderr.read()
            touch=view['width']<1000
            ctx=browser.new_context(viewport=view,has_touch=touch,service_workers='block')
            assert ctx.request.post(origin+'/web/login',data={'email':'owner@example.invalid','password':'synthetic-password-fixture-only'},headers={'Origin':origin}).status==200
            assert ctx.request.post(origin+'/web/apps',data={'kind':'mcp','name':'MCP夹具','prefix':'','slot':1,'translate':False,'enabled':True,'muted':False,'use_ai':False,'instruction':'','rule_set_id':''},headers={'Origin':origin}).status==200
            initial=ctx.request.get(origin+'/web/state').json()
            external=[];errors=[];writes=[];dialogs=[];blocked=[]
            def route(r):
                u=urlsplit(r.request.url);path=u.path
                if u.netloc!=urlsplit(origin).netloc:external.append(path);return r.abort()
                if path.startswith('/h/') or path=='/mcp':blocked.append(path);return r.abort()
                if r.request.method=='POST':writes.append(path)
                return r.continue_()
            ctx.route('**/*',route)
            page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.on('dialog',lambda d:(dialogs.append(d.type),d.dismiss()))
            page.goto(origin+'/');expect(page.locator('#workspace')).to_be_visible();page.locator('#connections').click()
            if MODE=='baseline':
                open_dialog(page,'webhook',True)
                pos=outside_pos(page,view)
                if pos:
                    outside_click(page,pos,touch)
                    expect(page.locator('#connectionDialog')).to_be_visible()
                    ck(label+' reproduces old backdrop no-op')
                else:ck(label+' no exposed backdrop in full-window mobile layout')
                return
            for kind in ('webhook','mcp'):
                for manage in (True,False):
                    case=label+' '+kind+' '+('manage' if manage else 'new')
                    open_dialog(page,kind,manage)
                    ck(case+' explicit native close request only',page.locator('#connectionDialog').get_attribute('closedby')=='closerequest')
                    original=page.locator('[name=name]').input_value()
                    pos=outside_pos(page,view)
                    if pos:
                        # Real primary click/touch on exposed backdrop.
                        outside_click(page,pos,touch)
                        expect(page.locator('#connectionDialog')).not_to_be_visible()
                        expect(page.locator('#confirmDialog')).not_to_be_visible()
                        ck(case+' clean backdrop '+('touch' if touch else 'click')+' closes immediately')
                        open_dialog(page,kind,manage)
                        pos=outside_pos(page,view);assert pos
                        # Inward/outward drag and nonprimary button do not dismiss.
                        control=page.locator('[name=name]').bounding_box()
                        inner=(control['x']+control['width']/2,control['y']+control['height']/2)
                        drag(page,inner,pos);expect(page.locator('#connectionDialog')).to_be_visible()
                        drag(page,pos,inner);expect(page.locator('#connectionDialog')).to_be_visible()
                        page.mouse.click(*pos,button='right');expect(page.locator('#connectionDialog')).to_be_visible()
                        ck(case+' crossing drags and nonprimary click ignored')
                    else:ck(case+' full-window editor no exposed backdrop')
                    # Inside focus and tab changes never close the drawer.
                    page.locator('[name=name]').click();expect(page.locator('#connectionDialog')).to_be_visible()
                    ck(case+' actual inside click remains open')
                    newname='新草稿-'+kind
                    page.locator('[name=name]').fill(newname)
                    expect(page.locator('#connectionDirty')).to_have_text('有未保存的修改')
                    page.locator('#ct-test').click()
                    page.locator('[name=sample]').fill('仅本地测试草稿')
                    expect(page.locator('#connectionDialog output')).to_contain_text('仅本地测试草稿')
                    if pos:
                        outside_click(page,pos,touch)
                        expect(page.locator('#confirmDialog')).to_be_visible()
                        expect(page.locator('#confirmYes')).to_have_text('放弃修改')
                        # Click backdrop of nested confirmation; it must not dismiss outer editor.
                        outside_click(page,pos,touch)
                        expect(page.locator('#confirmDialog')).to_be_visible()
                        expect(page.locator('#connectionDialog')).to_be_visible()
                        if kind=='webhook' and manage:
                            page.screenshot(path=str(OUT/f'{label}-dirty-backdrop-confirm.png'))
                        discard(page,False)
                        expect(page.locator('#connectionDialog')).to_be_visible()
                        expect(page.locator('[name=sample]')).to_have_value('仅本地测试草稿')
                        expect(page.locator('#ct-test')).to_have_attribute('aria-selected','true')
                        page.locator('#ct-basic').click()
                        expect(page.locator('[name=name]')).to_have_value(newname)
                        ck(case+' dirty backdrop confirms once and cancel retains full draft')
                    else:page.locator('#ct-basic').click()
                    # Existing Esc/X guard intact, cancel retains edits.
                    page.locator('[name=name]').focus();page.keyboard.press('Escape');discard(page,False)
                    expect(page.locator('#connectionDialog')).to_be_visible()
                    expect(page.locator('[name=name]')).to_have_value(newname)
                    ck(case+' Escape confirm cancel preserves draft')
                    page.locator('#close').click();discard(page,False)
                    expect(page.locator('[name=name]')).to_have_value(newname)
                    ck(case+' X confirm cancel preserves draft')
                    if pos:outside_click(page,pos,touch)
                    else:
                        page.locator('#cancel').click()
                        if kind=='webhook' and manage:
                            page.screenshot(path=str(OUT/f'{label}-dirty-explicit-confirm.png'))
                    discard(page,True)
                    expect(page.locator('#connectionDialog')).not_to_be_visible()
                    ck(case+' deliberate discard closes')
                    open_dialog(page,kind,manage)
                    expect(page.locator('[name=name]')).to_have_value(original)
                    expect(page.locator('#connectionDirty')).to_have_text('')
                    page.locator('#close').focus();page.keyboard.press('Shift+Tab')
                    ck(case+' focus wraps backward',page.evaluate('document.activeElement.id')=='save')
                    page.keyboard.press('Tab');ck(case+' focus wraps forward',page.evaluate('document.activeElement.id')=='close')
                    page.keyboard.press('Escape');expect(page.locator('#connectionDialog')).not_to_be_visible()
                    expect(page.locator('#confirmDialog')).not_to_be_visible()
                    ck(case+' clean Escape closes without extra confirmation')
            final=ctx.request.get(origin+'/web/state').json()
            ck(label+' no connection or history mutation',initial['apps']==final['apps'] and initial['messages']==final['messages'])
            ck(label+' no writes except local preview',all(x=='/web/preview' for x in writes))
            ck(label+' zero outbound notification, external requests, native dialogs and JS errors',not blocked and not external and not errors and not dialogs)
            # Deliberate save still works; outside dismissal is suppressed while
            # the real synthetic API write is in flight, then proceeds normally.
            for kind in ('webhook','mcp'):
                open_dialog(page,kind,True)
                newname='明确保存-'+kind
                page.locator('[name=name]').fill(newname)
                pos=outside_pos(page,view)
                page.evaluate('''() => {
                    const old=window.fetch;
                    window.fetch=function(url,opt){
                      if(url==='/web/apps'&&opt?.method==='POST'){
                        return new Promise(resolve=>{window.drawerFinishSave=()=>{window.fetch=old;resolve(old.call(window,url,opt))}})
                      }
                      return old.call(window,url,opt)
                    }
                  }''')
                page.locator('#save').click()
                expect(page.locator('#save')).to_be_disabled()
                page.wait_for_function('typeof window.drawerFinishSave==="function"')
                if pos:
                    outside_click(page,pos,touch)
                    expect(page.locator('#connectionDialog')).to_be_visible()
                    expect(page.locator('#confirmDialog')).not_to_be_visible()
                    expect(page.locator('[name=name]')).to_have_value(newname)
                    ck(label+' '+kind+' backdrop during saving is ignored')
                page.evaluate('window.drawerFinishSave()')
                expect(page.locator('#connectionDialog')).not_to_be_visible()
                state=ctx.request.get(origin+'/web/state').json()
                ck(label+' '+kind+' explicit management save persists',any(a['kind']==kind and a['name']==newname for a in state['apps']))
                open_dialog(page,kind,False)
                created='明确新建-'+kind
                page.locator('[name=name]').fill(created)
                page.locator('#save').click();expect(page.locator('#address')).to_be_visible()
                expect(page.locator('#connectionDirty')).to_have_text('')
                expect(page.locator('#heading')).to_have_text('管理 '+('Webhook' if kind=='webhook' else 'MCP')+' 连接')
                pos=outside_pos(page,view)
                if pos:outside_click(page,pos,touch)
                else:page.locator('#close').click()
                expect(page.locator('#connectionDialog')).not_to_be_visible()
                state=ctx.request.get(origin+'/web/state').json()
                ck(label+' '+kind+' explicit creation persists and closes cleanly',any(a['kind']==kind and a['name']==created for a in state['apps']))
            ck(label+' all explicit synthetic saves exactly four',writes.count('/web/apps')==4)
            ck(label+' history unchanged after synthetic saves and zero external/notification requests',state['messages']==initial['messages'] and not blocked and not external and not errors and not dialogs)
            print(label,'PASS',flush=True)
        finally:
            if 'ctx' in locals():ctx.close()
            p.terminate();p.wait(timeout=5)
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('NV_CHROMIUM_PATH') or None,headless=True,args=['--disable-background-networking','--no-proxy-server'])
    try:
        for label,w,h in [('desktop',1440,900),('laptop',1280,720),('tablet',820,900),('mobile',390,844),('small',320,568)]:
            run(browser,label,{'width':w,'height':h})
    finally:browser.close()
(OUT/'drawer-results.json').write_text(json.dumps(CHECKS,ensure_ascii=False,indent=2)+'\n')
print('PASS',len(CHECKS),MODE,'checks')
