"""Actual Web UI against loopback shell, explicit synthetic multi-profile response contract.
No real model or notification, no real credential. Final backend integration requires separate acceptance.
"""
import copy,json,os,socket,subprocess,sys,tempfile
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
here=Path(__file__).resolve().parent
out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
checks=[]
def ck(label,value=True):assert value,label;checks.append(label)
def confirm(page,label,yes=True):
    expect(page.locator('#confirmDialog')).to_be_visible()
    expect(page.locator('#confirmYes')).to_have_text(label)
    (page.locator('#confirmYes') if yes else page.locator('#confirmCancel')).click()
    expect(page.locator('#confirmDialog')).not_to_be_visible()
def profile(p,r,model,rev,status='untested',required=False):
    return dict(provider_id=p,region=r,model=model,revision=rev,configured=not required,requires_key=required,active=False,test_status=status,
                checked_at='2026-12-30T10:00:00Z' if status!='untested' else None,
                test_reason='authentication' if status=='failed' else None,test_http_status=401 if status=='failed' else None,
                test_elapsed_ms=180 if status!='untested' else None)
def ident(p):return (p['provider_id'],p['region'])
def run(browser,label,view):
    with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(dir=out) as d:
        proc=subprocess.Popen(['node',str(here/'ui-combined-fixture.mjs'),str(port),str(Path(d)/'db')],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        assert proc.stdout.readline().strip()=='ready'
        ctx=browser.new_context(viewport=view,service_workers='block')
        try:
            assert ctx.request.post(origin+'/web/login',data={'email':'owner@example.invalid','password':'synthetic-password-fixture-only'},headers={'Origin':origin}).status==200
            original=ctx.request.get(origin+'/web/state').json()
            providers=original['modelSettings']['providers']
            openai='openai';deepseek='deepseek';qwen='qwen'
            profiles=[profile(openai,'default','fixture-openai-model',1,'passed'),profile(deepseek,'default','fixture-deepseek-model',4,'failed'),profile(qwen,'cn','fixture-qwen-cn',2)]
            active=(openai,'default');conflict=False;posts=[];outside=[];errors=[];held=[];defer_probe=False;wrong_probe=False;probe_calls=[];busy_probe=False;maintenance=False
            def saved(target):return next((p for p in profiles if ident(p)==target),None)
            def state():
                a=saved(active) if active else None
                cfg=copy.deepcopy(original)
                cfg['ai']=dict(model=a['model'],host='fixture.invalid') if a and not conflict else None
                cfg['modelSettings']={**original['modelSettings'],'profiles':[dict(p,active=ident(p)==active and not conflict) for p in profiles],
                    'active_profile':dict(provider_id=active[0],region=active[1]) if active and not conflict else None,
                    'profile_conflict':conflict,'profile_management_disabled':maintenance,'editable':not maintenance,'configured':bool(a and not conflict),'provider_id':active[0] if active else None,'region':active[1] if active else None}
                return cfg
            def reply(r,value,status=200):r.fulfill(status=status,content_type='application/json',body=json.dumps(value,ensure_ascii=False))
            def finish_probe(r,b,wrong=False):
                p=saved((b['provider_id'],b['region']))
                assert p and p['configured'] and p['revision']==b['expected_revision']
                probe_calls.append(ident(p))
                p.update(test_status='passed',checked_at='2026-12-31T05:15:00Z',test_reason=None,test_http_status=200,test_elapsed_ms=350)
                data={k:p[k] for k in ['configured','test_status','checked_at','test_reason','test_http_status','test_elapsed_ms','provider_id','region']}
                if wrong:data['provider_id']='wrong-provider'
                reply(r,data)
            def route(r):
                nonlocal active,conflict,defer_probe,wrong_probe,busy_probe
                u=urlsplit(r.request.url);path=u.path
                if u.netloc!=urlsplit(origin).netloc:
                    outside.append(path);return r.abort()
                if path=='/web/state':return reply(r,state())
                if path in ('/web/model','/web/model-test') and r.request.method=='POST':
                    b=r.request.post_data_json;target=(b['provider_id'],b['region']);p=saved(target)
                    posts.append((path,{k:('synthetic-key-present' if k=='key' else v) for k,v in b.items()}))
                    if path=='/web/model-test':
                        assert set(b)=={'provider_id','region','expected_revision'}
                        if not p or p['revision']!=b['expected_revision']:return reply(r,{'error':'model_profile_changed'},409)
                        if busy_probe:busy_probe=False;return reply(r,{'error':'model_not_configured_or_busy'},400)
                        if defer_probe:held.append((r,b,wrong_probe));defer_probe=False;wrong_probe=False;return
                        return finish_probe(r,b,wrong_probe)
                    act=b['action'];base_keys={'action','provider_id','region','expected_revision'}
                    assert b['expected_revision']==(p['revision'] if p else 0)
                    if act in ('save','recover'):
                        assert set(b) in (base_keys|{'model'},base_keys|{'model','key'})
                        assert p and p['configured'] or b.get('key','').startswith('fixture-only-')
                        if 'key' in b:assert b['key'].startswith('fixture-only-')
                        updated=profile(*target,b['model'],(p['revision'] if p else 0)+1)
                        if p:profiles.remove(p)
                        profiles.append(updated)
                        if act=='recover':assert conflict and 'key' in b;active=target;conflict=False
                    elif act=='activate':
                        assert set(b)==base_keys and p and p['configured'] and not conflict;active=target
                    elif act=='remove':
                        assert set(b)==base_keys and p and not conflict;profiles.remove(p)
                        if active==target:active=None
                    else:raise AssertionError(act)
                    return reply(r,{'ok':True})
                if path.startswith('/h/') or path=='/mcp' or path in ('/api/post','/api/notifications'):raise AssertionError('unexpected notification/API')
                return r.continue_()
            ctx.route('**/*',route)
            page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin);expect(page.locator('#workspace')).to_be_visible()
            page.locator('#settings').click();page.locator('.settings-menu-item').filter(has_text='AI 服务').click()
            ai=page.locator('#settings-panel-ai')
            provider=ai.get_by_label('服务商',exact=True);region=ai.get_by_label('服务区域',exact=True)
            model=ai.get_by_label('模型名称');key=ai.get_by_label('新 API Key')
            selected=ai.locator('.selected-model-status');current=ai.locator('.model-status').first
            feedback=ai.locator('.model-feedback')
            save=ai.get_by_role('button',name='保存配置',exact=True)
            activate=ai.get_by_role('button',name='设为当前',exact=True)
            probe=ai.get_by_role('button',name='测试已保存连接')
            remove=ai.get_by_role('button',name='移除密钥')
            def select(p,r=None):
                provider.select_option(p)
                if r:region.select_option(r)
            def waited(text):expect(feedback).to_contain_text(text)
            expect(current).to_contain_text('OpenAI');expect(selected).to_contain_text('连接测试通过')
            expect(key).not_to_be_visible();ck(label+' initial secret blank',key.input_value()=='' and '••••••••' in ai.locator('.model-key-state').inner_text())
            ck(label+' no overflow',page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
            page.screenshot(path=str(out/(label+'-saved.png')),full_page=True)
            select(deepseek);expect(model).to_have_value('fixture-deepseek-model');expect(selected).to_contain_text('拒绝认证');expect(current).to_contain_text('OpenAI')
            ck(label+' selection zero writes',len(posts)==0)
            select(qwen,'cn');expect(model).to_have_value('fixture-qwen-cn');expect(key).not_to_be_visible()
            select(qwen,'intl');expect(key).to_be_visible();expect(selected).to_contain_text('未配置');expect(model).to_have_value('')
            model.fill('fixture-qwen-intl');key.fill('fixture-only-qwen-intl');save.click();waited('已保存此服务商配置')
            ck(label+' independent save no activation',posts[-1][1]=={'action':'save','provider_id':qwen,'region':'intl','model':'fixture-qwen-intl','expected_revision':0,'key':'synthetic-key-present'} and active==(openai,'default'))
            expect(key).not_to_be_visible();ck(label+' saved key no echo',key.input_value()=='' and 'fixture-only-qwen-intl' not in ai.inner_text())
            select(openai);select(qwen);expect(region).to_have_value('intl');expect(model).to_have_value('fixture-qwen-intl')
            model.fill('fixture-qwen-intl-edited');save.click();waited('已保存此服务商配置')
            ck(label+' saved model edit not reenter key','key' not in posts[-1][1] and posts[-1][1]['expected_revision']==1 and active==(openai,'default'))
            ai.get_by_role('button',name='更换密钥').click();expect(key).to_be_visible();key.fill('fixture-only-discarded')
            select(deepseek);expect(key).not_to_be_visible();ck(label+' switch clears unsaved key',key.input_value()=='' and len(posts)==2)
            expect(selected).to_contain_text('拒绝认证');select(qwen,'intl')
            activate.click();confirm(page,'确认切换');waited('已设为当前 AI')
            ck(label+' only explicit activation',posts[-1][1]['action']=='activate' and posts[-1][1]['expected_revision']==2 and active==(qwen,'intl'))
            expect(current).to_contain_text('千问');probe.click();confirm(page,'确认测试',False)
            ck(label+' canceled test zero calls',len(posts)==3)
            probe.click();confirm(page,'确认测试');waited('连接测试通过');expect(selected).to_contain_text('连接测试通过')
            ck(label+' test exact target',posts[-1][1]=={'provider_id':qwen,'region':'intl','expected_revision':2} and active==(qwen,'intl'))
            select(deepseek);defer_probe=True;probe.click();confirm(page,'确认测试')
            expect(feedback).to_contain_text('处理中')
            select(openai);expect(model).to_have_value('fixture-openai-model')
            ck(label+' real pending selected change',len(held)==1)
            finish_probe(*held.pop());expect(feedback).not_to_be_visible()
            expect(model).to_have_value('fixture-openai-model');expect(current).to_contain_text('千问')
            ck(label+' delayed probe no wrong profile overwrite',provider.input_value()==openai and active==(qwen,'intl'))
            select(deepseek);expect(selected).to_contain_text('连接测试通过')
            remove.click();confirm(page,'确认移除');waited('已移除此配置');expect(selected).to_contain_text('未配置')
            ck(label+' remove inactive preserves current',active==(qwen,'intl') and saved((deepseek,'default')) is None)
            select(qwen,'intl');remove.click();confirm(page,'确认移除');waited('已移除此配置')
            expect(current).to_contain_text('未启用')
            ck(label+' active removal no fallback',active is None and saved((openai,'default')) is not None and saved((qwen,'cn')) is not None)
            page.screenshot(path=str(out/(label+'-removed.png')),full_page=True)
            ck(label+' zero outside/page errors',not outside and not errors)
            # Conflict recovery requires explicit fresh key; no accidental save/activation.
            conflict=True
            page.reload();expect(page.locator('#workspace')).to_be_visible()
            page.locator('#settings').click();page.locator('.settings-menu-item').filter(has_text='AI 服务').click()
            expect(ai.locator('.model-status').first).to_contain_text('配置冲突')
            select(openai);expect(key).to_be_visible();expect(probe).to_be_disabled();expect(activate).to_be_disabled();expect(remove).to_be_disabled()
            recover=ai.get_by_role('button',name='恢复并设为当前')
            expect(recover).to_be_disabled();key.fill('fixture-only-recovery');expect(recover).to_be_enabled()
            recover.click();confirm(page,'确认恢复');waited('已重新录入并恢复当前 AI')
            ck(label+' explicit recover exact CAS',posts[-1][1]['action']=='recover' and posts[-1][1]['expected_revision']==1 and active==(openai,'default') and not conflict)
            # Wrong probe receipt must not claim verified success or re-send.
            wrong_probe=True;probe.click();confirm(page,'确认测试');waited('结果未核验')
            expect(probe).to_be_disabled();ck(label+' mismatched receipt fails closed',posts[-1][0]=='/web/model-test')
            # External tab updates a saved profile after this UI confirmed an old revision.
            # No provider call or success feedback may occur for that obsolete button.
            page.reload();expect(page.locator('#workspace')).to_be_visible()
            page.locator('#settings').click();page.locator('.settings-menu-item').filter(has_text='AI 服务').click()
            select(openai);old_revision=saved((openai,'default'))['revision']
            completed_before=len(probe_calls)
            probe.click();expect(page.locator('#confirmDialog')).to_be_visible()
            saved((openai,'default'))['revision']+=1
            confirm(page,'确认测试');waited('所选配置的版本已变化')
            ck(label+' obsolete confirmed button sends frozen version, rejected before calling provider',posts[-1][1]['expected_revision']==old_revision and len(probe_calls)==completed_before)
            expect(probe).to_be_disabled()
            page.reload();expect(page.locator('#workspace')).to_be_visible()
            page.locator('#settings').click();page.locator('.settings-menu-item').filter(has_text='AI 服务').click()
            select(openai);busy_probe=True;probe.click();confirm(page,'确认测试');waited('本次测试未返回有效结果')
            ck(label+' busy test rejected without false pass',len(probe_calls)==completed_before and probe.is_disabled())
            maintenance=True
            page.reload();expect(page.locator('#workspace')).to_be_visible()
            page.locator('#settings').click();page.locator('.settings-menu-item').filter(has_text='AI 服务').click()
            expect(ai).to_contain_text('维护回退模式')
            ck(label+' compatibility read-only rollback has no test, save or key field',ai.get_by_role('button',name='测试已保存连接').count()==0 and ai.get_by_role('button',name='保存配置').count()==0 and ai.locator('input[type=password]').count()==0)
        finally:ctx.close();proc.terminate();proc.wait(timeout=5)
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.getenv('NV_CHROMIUM_PATH') or None,headless=True,args=['--disable-background-networking','--no-proxy-server'])
    for label,view in [('1440',{'width':1440,'height':900}),('390',{'width':390,'height':844}),('320',{'width':320,'height':568})]:run(browser,label,view)
    browser.close()
print(f'{len(checks)}/{len(checks)} PASS, synthetic UI contract only')
