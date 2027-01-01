"""Actual desktop/mobile loopback UI; only synthetic credentials and inputs."""
import json, os, socket, subprocess, sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
here=Path(__file__).resolve().parent
out=Path(sys.argv[1]);out.mkdir(exist_ok=True,parents=True)
results=[]
def ck(name,value=True): assert value,name;results.append(name)
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,executable_path=os.getenv("NV_CHROMIUM_PATH") or None,args=["--disable-background-networking","--no-proxy-server"])
    for label,size in [('desktop',{'width':1440,'height':900}),('mobile',{'width':390,'height':844}),('small',{'width':320,'height':700})]:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0)); port=sock.getsockname()[1]
        origin=f'http://127.0.0.1:{port}'
        proc=subprocess.Popen(['/opt/homebrew/bin/node24',str(here/'web-ui-fixture.mjs'),str(port)],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        assert proc.stdout.readline().strip()=='ready'
        ctx=browser.new_context(viewport=size,service_workers='block')
        try:
            assert ctx.request.post(origin+'/web/login',data={'email':'owner@example.invalid','password':'synthetic-password-fixture-only'},headers={'Origin':origin}).status==200
            old=ctx.request.post(origin+'/web/apps',data={'kind':'webhook','name':'旧夹具','prefix':'','slot':2,'translate':False,'enabled':True,'rule_set_id':''},headers={'Origin':origin})
            assert old.status==200
            errors=[];outside=[]
            def route(r):
                p=urlsplit(r.request.url).path
                if urlsplit(r.request.url).netloc!=urlsplit(origin).netloc:
                    outside.append(p);return r.abort()
                assert not p.startswith('/h/') and p!='/mcp','no actual notification send'
                return r.continue_()
            ctx.route('**/*',route)
            page=ctx.new_page();page.on('pageerror',lambda x:errors.append(str(x)))
            page.goto(origin);expect(page.locator('#workspace')).to_be_visible()
            running=ctx.request.get(origin+'/web/state').json()['runtimeVersion']['version']
            expected=(here.parent/'VERSION').read_text().strip()
            ck(label+' runtime version from artifact',running==expected)
            ck(label+' desktop version visible when space permits',page.locator('#webVersion').is_visible()==(size['width']>=1000))
            expect(page.locator('#webVersion')).to_have_text('Web V'+expected)
            page.locator('#connections').click();page.get_by_role('button',name='管理',exact=True).click()
            ck(label+' connection selector removed',page.locator('[name=slot]').count()==0)
            page.screenshot(path=str(out/(label+'-connection.png')))
            page.locator('#close').click()
            page.locator('#add').click();page.locator('[name=name]').fill('新夹具');page.locator('#save').click()
            expect(page.locator('#address')).to_be_visible();page.locator('#close').click()
            state=ctx.request.get(origin+'/web/state').json()
            ck(label+' old slot preserved new slot default',next(x for x in state['apps']if x['name']=='旧夹具')['slot']==2 and next(x for x in state['apps']if x['name']=='新夹具')['slot']==1)
            page.locator('#settings').click()
            expect(page.get_by_text('Web 运行版本：V'+expected,exact=True)).to_be_visible()
            page.screenshot(path=str(out/(label+'-web-version.png')))
            page.locator('.settings-menu-item').filter(has_text='播报与数据').click()
            expect(page.get_by_text('统一音色目录',exact=True)).to_be_visible()
            ck(label+' old mode clear',page.locator('.voice-catalog-settings').get_by_text('兼容模式：',exact=False).count()==1)
            page.get_by_role('textbox',name='音色 2 名称').fill('风险警告')
            page.locator('.voice-catalog-row').filter(has_text='#2').get_by_role('button',name='保存名称').click()
            expect(page.get_by_role('textbox',name='音色 2 名称')).to_have_value('风险警告')
            expect(page.get_by_role('textbox',name='新增音色名称')).to_be_enabled()
            page.get_by_role('textbox',name='新增音色名称').fill('第四音色')
            page.get_by_role('button',name='新增音色',exact=True).click()
            expect(page.get_by_role('textbox',name='音色 4 名称')).to_have_value('第四音色')
            expect(page.get_by_label('全局默认音色')).to_be_enabled()
            ck(label+' readiness visible',page.get_by_text('#4 · 待正式启用',exact=True).count()==1)
            from urllib.parse import parse_qs
            invite=ctx.request.post(origin+'/web/connect',data={},headers={'Origin':origin}).json()
            ticket=parse_qs(urlsplit(invite['url']).query)['ticket'][0]
            dev=ctx.request.post(origin+'/device/claim',data={'ticket':ticket,'name':'fixture-v2'}).json()
            ack=ctx.request.post(origin+'/device/voice-catalog',data={'version':1,'slots':[4]},headers={'Authorization':'Bearer '+dev['token']})
            assert ack.status==200
            previous=page.locator('.voice-catalog-settings').element_handle()
            with page.expect_response(lambda r:r.url.endswith('/web/state') and r.ok):
                page.get_by_role('button',name='刷新音色目录').click()
            page.wait_for_function('(e)=>!e.isConnected',arg=previous)
            expect(page.get_by_text('#4 · 待正式启用',exact=True)).to_be_visible()
            ck(label+' explicit extended not selectable as default',page.get_by_label('全局默认音色').locator('option[value="4"]').count()==0)

            page.get_by_label('全局默认音色').select_option('2')
            page.get_by_role('button',name='保存统一默认').click()
            expect(page.get_by_text('统一默认：#2',exact=True)).to_be_visible()
            cat=ctx.request.get(origin+'/web/state').json()['voiceCatalog']
            ck(label+' durable catalog',cat['mode']=='catalog' and cat['default_slot']==2 and cat['entries'][3]=={'slot':4,'name':'第四音色','available':False})
            ck(label+' full-page width',page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
            ck(label+' no external or js errors',not outside and not errors)
            page.screenshot(path=str(out/(label+'-voice-catalog.png')),full_page=True)
            page.locator('#usage').click();page.get_by_role('button',name='多音色',exact=True).click()
            expect(page.locator('.usage-voices')).to_contain_text('4 · 第四音色')
            expect(page.locator('.usage-content')).to_contain_text('统一默认目前为兼容编号 1–3')
            expect(page.locator('.usage-content')).to_contain_text('当前版本禁止新通知调用')
            expect(page.locator('.usage-content')).to_contain_text('音色 2/3 未配置时')
            ck(label+' actual documentation uses live versioned catalog',page.locator('.usage-voices').get_by_text('4 · 第四音色').count()==1)

        finally:
            ctx.close();proc.terminate();proc.wait(timeout=10)
    browser.close()
(out/'result.json').write_text(json.dumps(results,ensure_ascii=False,indent=2))
print('PASS',len(results),results)
