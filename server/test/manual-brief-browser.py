"""Actual UI+HTTP in loopback; user data and model network are never used."""
import os,sys,socket,subprocess,tempfile,json
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True);here=Path(__file__).resolve().parent;checks=[]
def ck(name,value=True):assert value,name;checks.append(name)
def run(browser,label,view):
 with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
 origin=f'http://127.0.0.1:{port}'
 with tempfile.TemporaryDirectory(dir=out) as d:
  evidence=Path(d)/'calls.jsonl';proc=subprocess.Popen(['node',str(here/'manual-brief-browser-fixture.mjs'),str(port),str(Path(d)/'db'),str(evidence)],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True);assert proc.stdout.readline().strip()=='ready'
  ctx=browser.new_context(viewport=view,service_workers='block',timezone_id='Asia/Shanghai');outside=[];errors=[];posts=[]
  def route(r):
   u=urlsplit(r.request.url)
   if u.netloc!=urlsplit(origin).netloc:outside.append(u.path);return r.abort()
   if u.path=='/web/brief' and r.request.method=='POST':posts.append(r.request.post_data_json)
   if u.path.startswith('/h/') or u.path=='/mcp':raise AssertionError('unexpected real notification')
   r.continue_()
  try:
   assert ctx.request.post(origin+'/web/login',data={'email':'owner@example.invalid','password':'synthetic-password-fixture-only'},headers={'Origin':origin}).status==200;ctx.route('**/*',route);page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.goto(origin);expect(page.locator('#workspace')).to_be_visible();page.locator('#brief').click();brief=page.locator('.brief');expect(brief).to_be_visible()
   ai=brief.get_by_role('button',name='开始 AI 分析');local=brief.get_by_role('button',name='仅本地摘要');source=brief.get_by_label('交易观察',exact=True);task=brief.get_by_label('任务提醒',exact=True);span=brief.get_by_label('时间范围');question=brief.get_by_label('向通知助手提问');result=brief.locator('.preview')
   expect(ai).to_be_disabled();ck(label+' default no source or call',not source.is_checked() and not task.is_checked() and not evidence.exists());expect(span).to_have_value('hour');expect(brief).to_contain_text('Asia/Shanghai');expect(brief).to_contain_text('deepseek-flash')
   source.check();expect(ai).to_be_enabled();span.select_option('custom');expect(brief.get_by_label('开始时间')).to_be_visible();brief.get_by_label('结束时间').fill('2099-01-01T00:00');expect(ai).to_be_disabled();expect(local).to_be_disabled();span.select_option('hour');expect(ai).to_be_enabled()
   local.click();expect(result).to_contain_text('本地摘要 · 未向模型发送');expect(result).to_contain_text('合成重复通知甲');expect(result).not_to_contain_text('其他来源');ck(label+' local filtered and no call',not evidence.exists() and posts[-1]['mode']=='local' and 'question' not in posts[-1]);expect(result).to_contain_text('匹配 3 条')
   question.fill('提取重复提醒');expect(ai).to_be_enabled();expect(brief.locator('.brief-plan')).to_contain_text('匹配 3 条 · 本次发送 2 条');expect(brief.locator('.brief-plan')).to_contain_text('api.deepseek.com');expect(brief.locator('.brief-plan')).to_contain_text('Asia/Shanghai');ck(label+' auto preview no call',not evidence.exists() and posts[-1]['mode']=='preview' and not page.locator('#confirmDialog').is_visible());expect(brief.locator('.brief-input')).not_to_have_attribute('open','');brief.locator('.brief-input summary').click();expect(brief.locator('.brief-input pre').nth(1)).not_to_contain_text('密码');expect(brief.locator('.brief-input pre').nth(1)).not_to_contain_text('其他来源');page.screenshot(path=str(out/(label+'-scope.png')),full_page=True)
   span.select_option('week');task.check();expect(ai).to_be_enabled();expect(brief.locator('.brief-plan')).to_contain_text('匹配 5 条 · 本次发送 4 条');expect(brief.locator('.brief-plan')).to_contain_text('任务提醒');brief.locator('.brief-input summary').click();sys_text=brief.locator('.brief-input pre').nth(0).text_content();user_text=brief.locator('.brief-input pre').nth(1).text_content();assert not evidence.exists();ai.click();expect(result).to_contain_text('AI 简报 · 4 条');expect(result).to_contain_text('合成 AI 简报');expect(ai).to_be_disabled();ck(label+' one click no second dialog',not page.locator('#confirmDialog').is_visible())
   calls=[json.loads(x) for x in evidence.read_text().splitlines()];assert len(calls)==1;sent=json.loads(calls[0][1]['content']);ck(label+' exact input displayed and sent',calls[0][0]['content']==sys_text and calls[0][1]['content']==user_text and len(sent['notices'])==4 and sent['question']=='提取重复提醒' and all('其他来源' not in x['text'] and '密码' not in x['text'] for x in sent['notices']));ck(label+' utc exact wire and ticket only',posts[-2]['mode']=='preview' and posts[-2]['from'].endswith('Z') and posts[-2]['to'].endswith('Z') and set(posts[-1])=={'mode','ticket'})
   state=ctx.request.get(origin+'/web/state').json();ck(label+' auto ai untouched',all(not x['use_ai'] for x in state['apps']));ck(label+' no horizontal overflow',page.evaluate('document.documentElement.scrollWidth <= innerWidth'));ck(label+' no external/page errors',not outside and not errors);page.screenshot(path=str(out/(label+'-result.png')),full_page=True)
   page.locator('#rules').click();name=page.locator('.rule-set-button').filter(has_text='行情结构').locator('b').text_content();order=page.locator('.rule-set-button').filter(has_text='订单状态').locator('b').text_content();page.locator('#connections').click();expect(page.locator('.connection-rule-summary').filter(has_text=name)).to_have_count(2);page.get_by_text('不选择的来源',exact=True).locator('..').locator('..').get_by_role('button',name='管理').click();expect(page.locator('select[name=rule_set_id] option:checked')).to_contain_text(name);ck(label+' legacy canonical name',True);page.locator('#cancel').click();page.locator('#type-mcp').click();expect(page.locator('.connection-rule-summary')).to_contain_text(order);page.get_by_role('button',name='管理').click();expect(page.locator('select[name=rule_set_id] option:checked')).to_have_text(order);ck(label+' explicit canonical order name',True)
  finally:ctx.close();proc.terminate();proc.wait(timeout=5)
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.getenv('NV_CHROMIUM_PATH') or None,headless=True,args=['--disable-background-networking','--no-proxy-server'])
 for label,v in [('1440',{'width':1440,'height':900}),('390',{'width':390,'height':844})]:run(b,label,v)
 b.close()
print(f'{len(checks)}/{len(checks)} PASS actual loopback UI + synthetic model, two viewports')
