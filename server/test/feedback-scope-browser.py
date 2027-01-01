"""Actual loopback UI/SQLite feedback and credential scope; all identities synthetic."""
import os,socket,subprocess,sys,tempfile
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]);OUT.mkdir(parents=True,exist_ok=True)
checks=[]
def ck(name,condition=True):
    assert condition,name
    checks.append(name)
def run(browser,label,viewport):
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        proc=subprocess.Popen(['node',str(HERE/'ui-combined-fixture.mjs'),str(port),str(Path(tmp)/'fixture.sqlite')],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        assert proc.stdout.readline().strip()=='ready'
        ctx=browser.new_context(viewport=viewport,service_workers='block')
        try:
            H={'Origin':origin}
            assert ctx.request.post(origin+'/web/login',data={'email':'owner@example.invalid','password':'synthetic-password-fixture-only'},headers=H).ok
            def state():return ctx.request.get(origin+'/web/state').json()
            def create(kind,name):
                r=ctx.request.post(origin+'/web/apps',data={'kind':kind,'name':name,'prefix':'合成通知','slot':1,'translate':False,'enabled':True,'muted':False,'use_ai':False,'instruction':'','rule_set_id':''},headers=H)
                assert r.ok;return r.json()
            A=create('mcp','合成 A');B=create('webhook','合成 B');before=state()['messages']
            pending=[];mode=['normal'];requests=[];blocked=[];errors=[];held_sends=[];send_bodies=[]
            def route(r):
                u=urlsplit(r.request.url)
                if u.netloc!=urlsplit(origin).netloc or u.path=='/mcp':
                    blocked.append(u.path);return r.abort()
                if u.path.startswith('/h/'):
                    # Synthetic intercepted notification only: no server /h call.
                    assert u.path=='/h/'+B['secret']
                    send_bodies.append(r.request.post_data);held_sends.append(r);return
                if u.path=='/web/rotate':
                    requests.append(r.request.post_data_json['id'])
                    if mode[0]=='hold':
                        pending.append((r,r.fetch()));return
                    if mode[0]=='fail':
                        pending.append((r,None));return
                    if mode[0]=='wrong':
                        return r.fulfill(status=200,json=B)
                    if mode[0]=='same':
                        return r.fulfill(status=200,json=next(x for x in state()['apps'] if x['id']==A['id']))
                    if mode[0]=='malformed':
                        return r.fulfill(status=200,json={**next(x for x in state()['apps'] if x['id']==A['id']),'secret':'bad fixture token'})
                return r.continue_()
            ctx.route('**/*',route);page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin+'/');expect(page.locator('#workspace')).to_be_visible();page.locator('#connections').click()
            toast=page.locator('[role=status]')
            def select(kind):page.locator('#type-'+kind).click()
            def open_app(name):page.locator('article').filter(has_text=name).get_by_role('button',name='管理').click()
            def close():
                page.locator('#close').click();expect(page.locator('#connectionDialog')).not_to_be_visible()
            def rotate():
                page.locator('#rotate').click();expect(page.locator('#confirmDialog')).to_be_visible();page.locator('#confirmYes').click()
                expect(page.locator('#confirmDialog')).not_to_be_visible()
            def key():return page.locator('#credential input').input_value()
            def actual(a):return next(x for x in state()['apps'] if x['id']==a['id'])['secret']
            select('mcp');open_app('合成 A');expect(page.locator('#connectionDialog')).to_be_visible()
            ck(label+' A initial credential',key()==A['secret'])
            rotate();expect(toast).to_contain_text('请复制新凭证');ck(label+' same A updates only real receipt',key()==actual(A) and key()!=A['secret'])
            close();select('webhook');open_app('合成 B')
            expect(toast).not_to_be_visible();ck(label+' A success not inherited by B',key()=='' and B['secret'] in page.locator('#receiver').input_value())
            close();page.locator('#add').click();expect(toast).not_to_be_visible();ck(label+' new creates blank credential',key()=='' and page.locator('#receiver').input_value()=='');close()
            select('mcp');open_app('合成 A');expect(toast).not_to_be_visible();ck(label+' return A fresh correct token',key()==actual(A))
            mode[0]='hold';rotate();page.wait_for_timeout(120);ck(label+' one actual pending A request',len(pending)==1)
            close();open_app('合成 A');expect(page.locator('#connectionDialog')).not_to_be_visible();expect(toast).to_contain_text('正在更换凭证');ck(label+' in-flight A cannot reopen',len(requests)==2)
            select('webhook');open_app('合成 B');expect(toast).not_to_be_visible()
            route_a,response=pending.pop();route_a.fulfill(response=response);page.wait_for_timeout(120)
            ck(label+' delayed A receipt cannot mutate B',page.locator('[name=name]').input_value()=='合成 B' and key()=='' and B['secret'] in page.locator('#receiver').input_value())
            expect(toast).not_to_be_visible();close();select('mcp');open_app('合成 A')
            # stale list requires a real re-read before an editor may be shown
            expect(page.locator('#connectionDialog')).not_to_be_visible();page.wait_for_timeout(180);open_app('合成 A');expect(page.locator('#connectionDialog')).to_be_visible()
            ck(label+' fresh A re-read after delayed success',key()==actual(A))
            mode[0]='fail';rotate();page.wait_for_timeout(100);ck(label+' one held failure',len(pending)==1);close()
            select('webhook');open_app('合成 B');route_b,_=pending.pop();route_b.fulfill(status=500,json={'error':'synthetic failure'})
            page.wait_for_timeout(120);expect(page.locator('#connectionDialog')).to_be_visible();expect(toast).not_to_be_visible()
            ck(label+' delayed A failure does not close B or mislabel',page.locator('[name=name]').input_value()=='合成 B' and B['secret'] in page.locator('#receiver').input_value())
            close();select('mcp');open_app('合成 A');expect(page.locator('#connectionDialog')).not_to_be_visible();page.wait_for_timeout(180);open_app('合成 A')
            ck(label+' A remains fresh after unknown',key()==actual(A))
            before_invalid=actual(A);mode[0]='wrong';rotate()
            expect(page.locator('#connectionDialog')).not_to_be_visible();expect(toast).to_contain_text('轮换结果未确认')
            ck(label+' wrong identity never displays other token',actual(A)==before_invalid)
            open_app('合成 A');expect(page.locator('#connectionDialog')).to_be_visible();ck(label+' A correct after malformed response',key()==actual(A))
            mode[0]='same';rotate();expect(page.locator('#connectionDialog')).not_to_be_visible();expect(toast).to_contain_text('轮换结果未确认')
            ck(label+' unchanged secret not reported as new',actual(A)==before_invalid)
            open_app('合成 A');expect(page.locator('#connectionDialog')).to_be_visible()
            mode[0]='malformed';rotate();expect(page.locator('#connectionDialog')).not_to_be_visible();expect(toast).to_contain_text('轮换结果未确认')
            ck(label+' malformed secret rejected',actual(A)==before_invalid)
            ck(label+' no actual retry or cross-object write',requests==[A['id']]*6 and actual(B)==B['secret'])
            def open_b_test(text):
                select('webhook');open_app('合成 B');page.locator('#ct-test').click();page.locator('[name=sample]').fill(text)
            def send():
                page.locator('#send').click();expect(page.locator('#confirmDialog')).to_be_visible();page.locator('#confirmYes').click();expect(page.locator('#confirmDialog')).not_to_be_visible()
            text_accepted='synthetic held accepted'
            open_b_test(text_accepted);send();page.wait_for_timeout(100);ck(label+' one held send',len(held_sends)==1)
            close();select('mcp');open_app('合成 A');expect(page.locator('#connectionDialog')).to_be_visible()
            held_sends.pop().fulfill(status=201,json={'ok':True,'id':'synthetic-accepted','seq':101});page.wait_for_timeout(100)
            ck(label+' delayed B success cannot close or mutate A',page.locator('#connectionDialog').is_visible() and page.locator('[name=name]').input_value()=='合成 A' and key()==actual(A) and page.locator('#connections').get_attribute('aria-current')=='true')
            expect(toast).not_to_be_visible();close()
            open_b_test(text_accepted);expect(page.locator('#send')).to_contain_text('已接收');page.locator('#send').click();expect(toast).to_contain_text('不会重复发送');ck(label+' stale B acceptance blocks re-send',len(send_bodies)==1)
            text_unknown='synthetic held unknown'
            page.locator('[name=sample]').fill(text_unknown);send();page.wait_for_timeout(100)
            close();select('mcp');open_app('合成 A');held_sends.pop().fulfill(status=500,json={'error':'synthetic'});page.wait_for_timeout(100)
            expect(toast).not_to_be_visible();ck(label+' delayed unknown keeps A unaffected',page.locator('#connectionDialog').is_visible() and key()==actual(A))
            close();open_b_test(text_unknown);expect(page.locator('#send')).to_contain_text('待核');page.locator('#send').click();expect(toast).to_contain_text('不会重复发送')
            page.locator('[name=sample]').fill(text_accepted);expect(page.locator('#send')).to_contain_text('已接收');ck(label+' unknown does not overwrite previous accepted signature',len(send_bodies)==2)
            # A third in-flight send is blocked even when B editor is closed/reopened.
            text_pending='synthetic held pending'
            page.locator('[name=sample]').fill(text_pending);send();page.wait_for_timeout(100);close()
            open_b_test(text_pending);expect(page.locator('#send')).to_contain_text('正在等待回执');page.locator('#send').click();expect(toast).to_contain_text('不会重复发送');ck(label+' same B reopening blocks pending duplicate',len(send_bodies)==3)
            held_sends.pop().fulfill(status=200,content_type='text/html',body='fixture unknown');page.wait_for_timeout(100)
            # Re-enter the current exact signature to read stored stale outcome.
            page.locator('[name=sample]').fill(text_pending+'x');page.locator('[name=sample]').fill(text_pending);expect(page.locator('#send')).to_contain_text('待核')
            ck(label+' pending malformed reply recorded unknown not sent again',send_bodies==[text_accepted,text_unknown,text_pending])
            ck(label+' no external, no real notification, no runtime error',not errors and not blocked and before==state()['messages'])
            print(label,'PASS',flush=True)
        finally:ctx.close();proc.terminate();proc.wait(timeout=5)
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.getenv('NV_CHROMIUM_PATH') or None,headless=True,args=['--disable-background-networking','--no-proxy-server'])
    try:
        for label,view in [('desktop',{'width':1440,'height':900}),('small',{'width':320,'height':568})]:run(browser,label,view)
    finally:browser.close()
(OUT/'feedback-checks.txt').write_text('\n'.join(checks)+'\n')
print('PASS',len(checks))
