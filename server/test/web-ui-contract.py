"""Chromium UI contract: real existing preview endpoint, in-memory local service; all
destructive operations intercepted and mocked before network. No real endpoints/data."""
import json, os, socket, subprocess, sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

here = Path(__file__).resolve().parent
out = Path(sys.argv[1]).resolve()
out.mkdir(parents=True, exist_ok=True)
with socket.socket() as listener:
    listener.bind(('127.0.0.1', 0))
    port = listener.getsockname()[1]
origin = f'http://127.0.0.1:{port}'
server = subprocess.Popen(['node', str(here/'web-ui-fixture.mjs'),str(port)],
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
assert server.stdout.readline().strip() == 'ready'
results = []
def check(name, condition=True):
    assert condition, name
    results.append(name)

app = dict(id='fixture-app',kind='webhook',name='日程提醒',prefix='提醒',
           enabled=1,muted=0,mail_hint=0,translate=1,slot=1,use_ai=0,instruction='',
           secret='fixture-webhook-only-not-real')
fixture = dict(apps=[app],messages=[],devices=[{'id':'fixture-device','name':'测试 Mac','created_at':'2026-01-01T00:00:00Z'}],
               mail=[dict(event='mail-review',name='测试邮件',status='review',sender='示例',body='会议更新',created=0),
                     dict(event='mail-failed',name='失败邮件',status='failed',sender='',body='',created=0)],
               email='owner@example.invalid',domain='mail.example.invalid',
               ai=dict(model='fixture-model',host='example.invalid'),
               modelSettings=dict(editable=True,host='example.invalid'),retention=0)
try:
  with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv('NV_CHROMIUM_PATH') or None,headless=True,args=['--disable-background-networking','--no-proxy-server'])
    for label, dimensions in [('desktop', {'width':1440,'height':900}),('narrow',{'width':390,'height':844})]:
      ctx = browser.new_context(viewport=dimensions, service_workers='block')
      login=ctx.request.post(origin+'/web/login',data={'email':'owner@example.invalid','password':'synthetic-password-fixture-only'},headers={'Origin':origin})
      assert login.status == 200
      calls=[]; previews=[]; remote_calls=[]; native=[]; external=[]; errors=[]; expired=[False]
      state=json.loads(json.dumps(fixture))
      def handler(route):
        url=urlsplit(route.request.url)
        path=url.path
        if url.netloc != urlsplit(origin).netloc:
          external.append(url.scheme); return route.abort()
        if path == '/web/state':
          return route.fulfill(json=state)
        if path == '/web/preview':
          body=route.request.post_data_json
          previews.append(body)
          if expired[0]: return route.fulfill(status=401,json={'error':'login_required'})
          if body.get('remote'): remote_calls.append(body)
          return route.continue_()
        if route.request.method=='POST':
          body=route.request.post_data
          calls.append((path,body))
          if path=='/web/rotate':
            result=dict(state['apps'][0],secret='fixture-rotated-only-not-real')
            state['apps'][0]=result
            return route.fulfill(json=result)
          if path.startswith('/h/'):
            return route.fulfill(status=201,json={'ok':True,'id':'fixture-notification'})
          if path=='/web/model':
            state['ai']=None
          if path=='/web/revoke':
            state['devices']=[]
          if path=='/web/mail':
            pass
          return route.fulfill(json={'ok':True})
        return route.continue_()
      ctx.route('**/*',handler)
      page=ctx.new_page()
      page.on('dialog',lambda d: (native.append(d.type),d.dismiss()))
      page.on('pageerror',lambda error: errors.append(str(error)))
      page.goto(origin+'/')
      expect(page.locator('#workspace')).to_be_visible()
      def ck(name,cond=True):check(label+'/'+name,cond)
      def confirm(label_text, method='click'):
        d=page.locator('#confirmDialog')
        expect(d).to_be_visible()
        expect(page.locator('#confirmYes')).to_have_text(label_text)
        ck('cancel auto focus '+label_text,page.evaluate("document.activeElement.id")=='confirmCancel')
        if method=='escape':page.keyboard.press('Escape')
        elif method=='enter-cancel':page.keyboard.press('Enter')
        elif method=='tab-enter':
          page.keyboard.press('Shift+Tab'); ck('reverse focus wraps',page.evaluate("document.activeElement.id")=='confirmYes')
          page.keyboard.press('Tab'); ck('forward focus wraps',page.evaluate("document.activeElement.id")=='confirmCancel')
          page.keyboard.press('Tab'); page.keyboard.press('Enter')
        elif method=='cancel':page.locator('#confirmCancel').click()
        elif method=='double':
          page.evaluate("document.querySelector('#confirmYes').click();document.querySelector('#confirmYes').click()")
        else:page.locator('#confirmYes').click()
        expect(d).not_to_be_visible()
      def output(text):
        expect(page.locator('output')).to_contain_text(text)
      def no_write(count=0):ck('zero unapproved writes',len(calls)==count)
      page.locator('#connections').click(); expect(page.get_by_role('button',name='管理',exact=True)).to_be_visible()
      page.locator('#add').click()
      expect(page.locator('[name=sample]')).to_have_value('')
      expect(page.locator('[name=name]')).to_have_value('')
      output('粘贴原始通知')
      ck('no default sample no preview',not previews)
      sample=page.locator('[name=sample]')
      sample.fill('日程已更新')
      output('日程已更新')
      page.locator('[name=prefix]').fill('办公室')
      output('办公室，日程已更新')
      sample.fill('{"data":{"message":"维护完成"}}')
      output('办公室，维护完成')
      page.locator('output').scroll_into_view_if_needed()
      ck('preview visible and no horizontal overflow',page.locator('output').is_visible() and page.evaluate('document.querySelector("#connectionDialog").scrollWidth <= document.querySelector("#connectionDialog").clientWidth'))
      page.screenshot(path=str(out/f'{label}-raw-preview.png'))
      # Delay an old response after the actual localhost fetch; latest input must win.
      page.evaluate("""() => {const original=window.fetch;window.fetch=async (...args)=>{
          const response=await original(...args);
          if(String(args[0]).includes('/web/preview') && String(args[1]?.body).includes('OLDER_FIXTURE'))
            await new Promise(resolve=>setTimeout(resolve,650));
          return response
      }}""")
      sample.fill('OLDER_FIXTURE')
      page.wait_for_timeout(250)
      sample.fill('更新的输入')
      output('办公室，更新的输入')
      page.wait_for_timeout(750)
      output('办公室，更新的输入')
      ck('stale preview cannot overwrite')
      sample.fill('Price crossed above 2 (at 3)')
      output('价格向上突破2，当前3。')
      page.locator('[name=translate]').uncheck()
      output('Price crossed above 2 (at 3)')
      sample.fill('{"missing":"no text"}')
      output('请检查')
      sample.fill('{bad json}')
      output('请检查')
      sample.fill('验证码 123456')
      output('敏感通知，请查看原文')
      expect(page.locator('#deliveryHint')).to_contain_text('仅供查看')
      channel=page.locator('[name=kind]')
      channel.select_option('email')
      expect(sample).to_have_value('验证码 123456')
      sample.fill(json.dumps({'subject':'会议安排','text':'明天开会\n>旧信内容'},ensure_ascii=False))
      output('办公室，会议安排 · 明天开会')
      ck('email normalized',json.loads(previews[-1]['sample'])=={'text':'会议安排 · 明天开会'})
      expect(page.locator('#deliveryHint')).to_contain_text('须在通知中心确认')
      page.locator('[name=mail_hint]').check()
      expect(page.locator('#deliveryHint')).to_contain_text('先提醒查看')
      sample.fill('{"subject":"会议","html":"<p>示例</p>"}')
      output('仅支持纯文本')
      channel.select_option('mcp')
      sample.fill('{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"notify","arguments":{"text":"任务完成","event_id":"fixture-id"}}}')
      output('办公室，任务完成')
      ck('MCP exact text',json.loads(previews[-1]['sample'])=={'text':'任务完成'})
      sample.fill('{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"other","arguments":{"text":"不能发送"}}}')
      output('MCP 需包含有效')
      sample.fill('{"jsonrpc":"2.0","method":"tools/call","params":{"name":"notify","arguments":{"text":"缺少ID"}}}')
      output('MCP 需包含有效')
      ck('MCP missing RPC id rejected')
      sample.fill('任务完成')
      output('办公室，任务完成')
      page.locator('[name=muted]').check()
      expect(page.locator('#deliveryHint')).to_contain_text('仅记录')
      page.locator('[name=enabled]').uncheck()
      expect(page.locator('#deliveryHint')).to_contain_text('暂停接收')
      page.locator('[name=enabled]').check()
      page.locator('[name=use_ai]').check()
      output('办公室，任务完成')
      ck('typing never remote',not remote_calls)
      page.locator('#remote').click(); confirm('用 AI 预览','escape')
      ck('AI cancellation no remote',not remote_calls)
      page.locator('#remote').click(); confirm('用 AI 预览','tab-enter')
      output('AI 改写')
      ck('AI explicit only',len(remote_calls)==1)
      no_write()
      page.locator('#close').click()
      expect(page.locator('#connectionDialog')).not_to_be_visible()
      page.get_by_role('button',name='管理',exact=True).click()
      expect(sample).to_have_value('')
      sample.fill('真实发送测试的合成夹具')
      output('提醒，真实发送测试的合成夹具')
      page.locator('#send').click()
      page.screenshot(path=str(out/f'{label}-send-confirm.png'))
      confirm('确认发送','enter-cancel')
      no_write()
      expect(page.locator('#connectionDialog')).to_be_visible()
      ck('focus restored',page.evaluate("document.activeElement.id")=='send')
      page.locator('#send').click();confirm('确认发送','escape');no_write()
      page.locator('#send').click()
      page.evaluate("document.querySelector('#rotate').click()")
      expect(page.locator('#confirmYes')).to_have_text('确认发送')
      page.evaluate("document.querySelector('[name=sample]').value='changed-other-fixture'")
      confirm('确认发送');no_write()
      sample.fill('真实发送测试的合成夹具')
      output('提醒，真实发送测试的合成夹具')
      ck('concurrent different action and changed sample rejected')
      page.locator('#send').click();confirm('确认发送','double')
      expect(page.locator('#connectionDialog')).not_to_be_visible()
      ck('single confirmed send',len(calls)==1 and calls[0]==('/h/'+app['secret'],'真实发送测试的合成夹具'))
      expect(page.locator('[role=status]')).to_contain_text('已发送')
      page.locator('#connections').click();page.get_by_role('button',name='管理',exact=True).click()
      page.locator('#rotate').click();confirm('确认更换','cancel');no_write(1)
      page.locator('#rotate').click();confirm('确认更换')
      expect(page.locator('[role=status]')).to_contain_text('请复制新凭证')
      ck('single exact rotate',len(calls)==2 and json.loads(calls[-1][1])=={'id':'fixture-app'})
      ck('rotate new address',page.locator('#receiver').input_value().endswith('fixture-rotated-only-not-real'))
      page.locator('#close').click()
      page.locator('#inbox').click()
      page.get_by_text('测试邮件 · 待确认',exact=False).click()
      review=page.locator('.mail-area details').first
      review.get_by_role('button',name='忽略',exact=True).click();confirm('确认忽略','escape');no_write(2)
      review.get_by_role('button',name='忽略',exact=True).click();confirm('确认忽略')
      ck('exact dismiss',len(calls)==3 and json.loads(calls[-1][1])=={'event':'mail-review','action':'dismiss'})
      page.get_by_text('测试邮件 · 待确认',exact=False).click()
      review.get_by_role('button',name='确认并播报',exact=True).click();confirm('确认并播报','cancel');no_write(3)
      review.get_by_role('button',name='确认并播报',exact=True).click();confirm('确认并播报')
      ck('exact accept',len(calls)==4 and json.loads(calls[-1][1])=={'event':'mail-review','action':'accept'})
      page.get_by_text('失败邮件 · 获取失败',exact=False).click()
      failed=page.locator('.mail-area details').nth(1)
      failed.get_by_role('button',name='重新获取',exact=True).click();confirm('确认重新获取','escape');no_write(4)
      failed.get_by_role('button',name='重新获取',exact=True).click();confirm('确认重新获取')
      ck('exact retry',len(calls)==5 and json.loads(calls[-1][1])=={'event':'mail-failed','action':'retry'})
      page.locator('#devices').click()
      page.get_by_role('button',name='撤销授权',exact=True).click();confirm('确认撤销','escape');no_write(5)
      page.get_by_role('button',name='撤销授权',exact=True).click();confirm('确认撤销')
      expect(page.get_by_text('暂无已连接的 Mac')).to_be_visible()
      ck('exact revoke',len(calls)==6 and json.loads(calls[-1][1])=={'id':'fixture-device'})
      page.locator('#settings').click()
      page.get_by_text('更换或移除模型',exact=True).click()
      page.get_by_role('button',name='移除密钥',exact=True).click();confirm('确认移除','cancel');no_write(6)
      page.get_by_role('button',name='移除密钥',exact=True).click();confirm('确认移除')
      expect(page.locator('[role=status]')).to_contain_text('已移除密钥')
      ck('exact remove',len(calls)==7 and json.loads(calls[-1][1])=={'remove':True})
      ck('no native dialogs',not native)
      ck('no external requests',not external)
      ck('no page JS errors',not errors)
      ck('fits viewport',page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
      page.screenshot(path=str(out/f'{label}-settings.png'))
      page.locator('#connections').click();page.get_by_role('button',name='管理',exact=True).click()
      sample.fill('会话取消测试')
      output('会话取消测试')
      page.locator('#send').click()
      expect(page.locator('#confirmDialog')).to_be_visible()
      expired[0]=True
      page.evaluate("const sample=document.querySelector('[name=sample]');sample.value='expired-fixture';sample.dispatchEvent(new Event('input',{bubbles:true}))")
      expect(page.locator('#login')).to_be_visible()
      expect(page.locator('#confirmDialog')).not_to_be_visible()
      expect(page.locator('#connectionDialog')).not_to_be_visible()
      ck('expired session closes confirmation without sending',len(calls)==7)
      ctx.close()
      print(label,'PASS',len(previews),'browser preview calls;',len(previews)-1,'real localhost service; 1 injected 401; mocked writes',len(calls))
    browser.close()
  print('PASS',len(results),'checks')
  (out/'browser-results.json').write_text(json.dumps(results,ensure_ascii=False,indent=2)+'\n')
finally:
  server.terminate()
  server.wait(timeout=5)
