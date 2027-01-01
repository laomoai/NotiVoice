"""Measured browser stability, exact local preview and one synthetic provider call."""
import os,sys,socket,subprocess,tempfile,json
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True);here=Path(__file__).resolve().parent;checks=[];metrics={}
def ck(name,value=True):assert value,name;checks.append(name)
def run(browser,label,view):
 with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
 origin=f'http://127.0.0.1:{port}'
 with tempfile.TemporaryDirectory(dir=out) as d:
  evidence=Path(d)/'calls.jsonl';proc=subprocess.Popen(['node',str(here/'manual-brief-browser-fixture.mjs'),str(port),str(Path(d)/'db'),str(evidence)],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True);assert proc.stdout.readline().strip()=='ready'
  ctx=browser.new_context(viewport=view,service_workers='block',timezone_id='Asia/Shanghai');outside=[];errors=[];posts=[];held=[];hold=[False]
  def route(r):
   u=urlsplit(r.request.url)
   if u.netloc!=urlsplit(origin).netloc:outside.append(u.path);return r.abort()
   if u.path=='/web/brief' and r.request.method=='POST':
    body=r.request.post_data_json;posts.append(body)
    if hold[0] and body.get('mode')=='preview':
     hold[0]=False;held.append((r,r.fetch()));return
   if u.path.startswith('/h/') or u.path=='/mcp':raise AssertionError('unexpected real notification')
   r.continue_()
  try:
   assert ctx.request.post(origin+'/web/login',data={'email':'owner@example.invalid','password':'synthetic-password-fixture-only'},headers={'Origin':origin}).status==200;ctx.route('**/*',route);page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.goto(origin);expect(page.locator('#workspace')).to_be_visible();page.locator('#brief').click();brief=page.locator('.brief');expect(brief).to_be_visible()
   ai=brief.get_by_role('button',name='开始 AI 分析');local=brief.get_by_role('button',name='仅本地摘要');source=brief.get_by_label('交易观察',exact=True);task=brief.get_by_label('任务提醒',exact=True);span=brief.get_by_label('时间范围');question=brief.get_by_label('向通知助手提问')
   summary=brief.locator('.brief-plan-summary');plan=brief.locator('.brief-plan-status');details=brief.locator('.brief-input');user=details.locator('pre').nth(1);result=brief.locator('.brief-result-body');result_status=brief.locator('.brief-result-status')
   source.check();question.fill('归纳提醒');expect(ai).to_be_enabled();local.click();expect(result).to_contain_text('合成重复通知甲');details.locator('summary').click();expect(details).to_have_attribute('open','');question.focus()
   before=user.text_content();old_result=result.text_content();n=len(posts)
   def geom():return page.evaluate("""()=>['.brief-plan','.brief-plan-summary','.brief-input','.brief-actions','.brief .preview'].flatMap(sel=>{const r=document.querySelector(sel).getBoundingClientRect();return [r.top+scrollY,r.height]})""")
   baseline=geom();worst=0;start_scroll=page.evaluate('scrollY')
   for key in 'abcdefghij':
    page.keyboard.insert_text(key);page.wait_for_timeout(75)
    worst=max(worst,max(abs(a-b) for a,b in zip(baseline,geom())))
    assert ai.is_disabled() and user.text_content()==before and result.text_content()==old_result and details.get_attribute('open') is not None
    assert question.evaluate('(el)=>document.activeElement===el') and abs(page.evaluate('scrollY')-start_scroll)<=1
   ck(label+' no per-keystroke requests or moving layout',len(posts)==n and worst<=1)
   expect(plan).to_contain_text('上次资料仅供查看');expect(result_status).to_contain_text('上次结果');page.screenshot(path=str(out/(label+'-typing.png')),full_page=True)
   expect(ai).to_be_enabled();ck(label+' settled one preview',len(posts)==n+1 and posts[-1]['question'].endswith('abcdefghij'));expect(details).to_have_attribute('open','');assert question.evaluate('(el)=>document.activeElement===el');ck(label+' settled geometry',max(abs(a-b) for a,b in zip(baseline,geom()))<=1)
   n=len(posts);question.evaluate("el=>{el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));el.value='正在中文输入';el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}))}");page.wait_for_timeout(1100);assert ai.is_disabled() and len(posts)==n;question.evaluate("el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))");expect(ai).to_be_enabled();ck(label+' IME composition no premature preview',len(posts)==n+1 and posts[-1]['question']=='正在中文输入')
   # A deliberately held real preview may return after a different source/time selection.
   hold[0]=True;question.fill('延迟旧问题');page.wait_for_timeout(1100);assert len(held)==1
   existing=user.text_content();task.check();span.select_option('week');page.wait_for_timeout(150);expect(ai).to_be_disabled();assert user.text_content()==existing and result.text_content()==old_result and details.get_attribute('open') is not None
   r,res=held.pop();r.fulfill(response=res);expect(ai).to_be_enabled();expect(details).to_have_attribute('open','');payload=json.loads(user.text_content());ck(label+' late response ignored; current scope wins',len(payload['notices'])==4 and payload['question']=='延迟旧问题' and len(posts[-1]['source_ids'])==2 and posts[-1]['mode']=='preview')
   # Fixed custom historical time means advancing the browser's timer cannot create future data.
   span.select_option('custom');past=page.evaluate("""()=>{const n=x=>String(x).padStart(2,'0'),fmt=d=>d.getFullYear()+'-'+n(d.getMonth()+1)+'-'+n(d.getDate())+'T'+n(d.getHours())+':'+n(d.getMinutes());return [fmt(new Date(Date.now()-7*86400000)),fmt(new Date())]}""")
   brief.get_by_label('开始时间').fill(past[0]);brief.get_by_label('结束时间').fill(past[1]);expect(ai).to_be_enabled()
   # The test clock is installed before a new preview so its real timer is controlled.
   page.clock.install();question.fill('最后的问题');expect(ai).to_be_enabled();old=user.text_content();hold[0]=True;page.clock.fast_forward(105001);expect(ai).to_be_disabled();expect(plan).to_contain_text('上次资料仅供查看');assert user.text_content()==old and result.text_content()==old_result
   page.clock.run_for(1000);expect(plan).to_contain_text('正在核验');
   for _ in range(20):
    if held:break
    page.wait_for_timeout(100)
   assert len(held)==1; ck(label+' expiry disables old ticket, keeps view',not evidence.exists());r,res=held.pop();r.fulfill(response=res);expect(ai).to_be_enabled();sys_text=details.locator('pre').nth(0).text_content();user_text=user.text_content();ai.click();expect(result).to_contain_text('合成 AI 简报');expect(ai).to_be_disabled();calls=[json.loads(x) for x in evidence.read_text().splitlines()];ck(label+' only fresh exact ticket reaches model',len(calls)==1 and calls[0][0]['content']==sys_text and calls[0][1]['content']==user_text and json.loads(user_text)['question']=='最后的问题')
   ck(label+' no external/page errors',not outside and not errors);ck(label+' no horizontal overflow',page.evaluate('document.documentElement.scrollWidth <= innerWidth'));metrics[label]={'max_typing_layout_delta_css_px':worst,'requests_during_typing':0,'fresh_requests_after_pause':1};page.screenshot(path=str(out/(label+'-result.png')),full_page=True)
  finally:ctx.close();proc.terminate();proc.wait(timeout=5)
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.getenv('NV_CHROMIUM_PATH') or None,headless=True,args=['--disable-background-networking','--no-proxy-server'])
 for label,v in [('1440',{'width':1440,'height':900}),('390',{'width':390,'height':844})]:run(b,label,v)
 b.close()
print(json.dumps(metrics,ensure_ascii=False));print(f'{len(checks)}/{len(checks)} PASS measured typing/late response/expiry, actual loopback, synthetic model')
