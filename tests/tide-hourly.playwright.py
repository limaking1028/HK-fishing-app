"""Offline tide UI regression. python3 tests/tide-hourly.playwright.py"""
import functools,http.server,threading,json,os,datetime,re,random
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
class Quiet(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(root)))
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
def wait_tide_motion(pg):
 pg.wait_for_function("Array.from(document.querySelectorAll('.tide-explorer')).every(e=>e.dataset.motion==='idle')")

LABEL_LAYOUT = """(charts,day)=>charts.flatMap(e=>{
   if(day!=null)e.closest('.tide-explorer').querySelector('[data-day="'+day+'"]').click();
   const clip=e.getBoundingClientRect();return [...e.querySelectorAll('.tide-event-label')].map(label=>{
   const symbol=e.querySelector('.tide-event-symbol[data-event="'+label.dataset.event+'"]');
   const marker=symbol.getBoundingClientRect(), x=(marker.left+marker.right)/2;
   const visible=x>=clip.left && x<=clip.right, visibility=getComputedStyle(label).visibility;
   const r=label.getBoundingClientRect(), t=label.nextElementSibling.getBoundingClientRect();
   const valid=visible ? visibility==='visible' && r.left>=clip.left && r.right<=clip.right && t.left>=clip.left && t.right<=clip.right : visibility==='hidden';
   return valid?null:{code:e.closest('.tide-card').dataset.station,clip:clip.toJSON(),marker:marker.toJSON(),label:r.toJSON(),text:t.toJSON(),visibility,scroll:e.scrollLeft};
 }).filter(Boolean)})"""

def visible_event_labels_fit(chart, change_day=None):
 # The reduced-motion branch still checks geometry in the very same tick.
 if change_day is None:
  wait_tide_motion(chart.page)
 failures=chart.evaluate(f"(chart, day) => ({LABEL_LAYOUT})([chart], day)",change_day)
 assert not failures,failures
 return True

with sync_playwright() as p:
 browser=p.chromium.launch()
 for width,height in [(375,667),(390,844)]:
  c=browser.new_context(viewport={'width':width,'height':height},is_mobile=True,has_touch=True,timezone_id='Asia/Hong_Kong',service_workers='block')
  pg=c.new_page();errors=[];requests=[]
  pg.on('pageerror',lambda e:errors.append(str(e)))
  def route(r):
   if r.request.url.startswith(origin+'/'):r.continue_()
   else:requests.append(r.request.url);r.abort()
  pg.route('**/*',route)
  pg.add_init_script("localStorage.setItem('sw-cleared-v106','1');")
  pg.goto(origin+'/index.html')
  pg.evaluate("async()=>{await tidesLib.ready; tidesLib.setNowForTest(new Date(2026,10,15,11,30).getTime());showApp();enterGuestMode();switchWeatherTab('tide');}")
  pg.wait_for_timeout(300)
  assert pg.locator('.tide-card').count()==12
  assert pg.get_by_text('潮汐預測（天文潮）由香港天文台提供。', exact=False).count()==1
  assert pg.evaluate('state.user===null')
  for code in ['QUB','TPK','CCH','TAO','SPW','TBT','CHK','KCQ']:
   assert pg.locator(f'.tide-card[data-station="{code}"] .tide-card-est').count()==0
  for code in ['SAI','LAM','TCT','PEN']:
   assert pg.locator(f'.tide-card[data-station="{code}"] .tide-card-est').inner_text()=='估算'
  card=pg.locator('.tide-card[data-station="QUB"]');ex=card.locator('.tide-explorer');chart=card.locator('.tide-chart')
  assert ex.get_attribute('data-source')=='hourly'
  expected=pg.evaluate("tidesLib.getTideHeight('QUB',tidesLib.now()).toFixed(2)")
  assert expected+' 米' in card.locator('.tide-explorer-readout').inner_text()
  row=json.loads((root/'lib/tide-hourly-2026.json').read_text())['stations']['QUB'][(datetime.date(2026,11,15)-datetime.date(2026,1,1)).days]
  official=(row[10]+row[11])/200
  assert abs(float(expected)-official)<=0.01000001
  assert pg.evaluate('document.documentElement.scrollWidth<=innerWidth'), 'page must not overflow sideways'
  # Fixed Y-axis is outside the scroller and stays visible when the rail moves.
  axis=card.locator('.tide-y-axis')
  assert axis.locator('span').count()==3
  assert all(re.search(r'-?\d+\.\d 米',t) for t in axis.locator('span').all_text_contents())
  left=axis.bounding_box()['x']; chart.evaluate('e=>e.scrollLeft+=100')
  assert axis.bounding_box()['x']==left
  assert chart.locator('text').filter(has_text='現在').count()==0
  visible_ticks=chart.evaluate("""e=>{const r=e.getBoundingClientRect();return [...e.querySelectorAll('.tide-time-tick')].filter(t=>{const b=t.getBoundingClientRect();return b.left>=r.left && b.right<=r.right}).length}""")
  assert visible_ticks>=4,visible_ticks
  assert chart.locator('.tide-date-tick').count()==3
  assert chart.locator('.tide-date-tick').first.text_content()=='11/15（日）'
  card.locator('[data-now]').click()
  wait_tide_motion(pg)
  assert pg.evaluate("ms=>new Date(Number(ms)).getMinutes()",card.locator('.tide-hours [aria-pressed="true"]').get_attribute('data-ms'))==0
  assert card.locator('.tide-forecast-row').count()==5
  assert chart.evaluate("e=>getComputedStyle(e).touchAction")=='pan-x pan-y'
  assert card.locator('.tide-hours').evaluate('e=>e.scrollWidth>e.clientWidth')
  chart.scroll_into_view_if_needed()
  box=chart.bounding_box()
  initial=ex.get_attribute('data-selected')
  line=chart.locator('.tide-read-line')
  initial_line=line.evaluate('el=>el.style.left')
  scroll=chart.evaluate('el=>el.scrollLeft')
  cdp=c.new_cdp_session(pg)
  y=round(box['y']+65)
  for step in range(9):
   x=round(box['x']+box['width']*(.85-.075*step))
   cdp.send('Input.dispatchTouchEvent',{'type':'touchStart' if step==0 else 'touchMove','touchPoints':[{'x':x,'y':y}]})
  cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
  pg.wait_for_function("(scroll) => document.querySelector('.tide-card[data-station=QUB] .tide-chart').scrollLeft > scroll",arg=scroll)
  assert ex.get_attribute('data-selected')==initial
  assert line.evaluate('el=>el.style.left')==initial_line
  assert card.locator('.tide-hours [aria-pressed="true"]').count()==1
  before=ex.get_attribute('data-selected')
  for step,count in [(30,144),(120,36),(60,72)]:
   card.locator(f'[data-step="{step}"]').click()
   assert card.locator('.tide-hours button').count()==count
   assert ex.get_attribute('data-selected')==before
  tile=card.locator('.tide-hours button').nth(40);tile.click()
  assert ex.get_attribute('data-selected')==tile.get_attribute('data-ms')
  assert line.evaluate('el=>el.style.left')!=initial_line
  wait_tide_motion(pg)
  card.locator('.tide-hours').evaluate('e=>e.scrollLeft=0');pg.wait_for_timeout(250)
  card.locator('.tide-hours').evaluate('e=>e.scrollLeft=900');pg.wait_for_timeout(200)
  assert card.locator('.tide-hours [aria-pressed="true"]').count()==1
  for day in [1,2]:
   previous_line=line.evaluate('el=>el.style.left')
   card.locator(f'[data-day="{day}"]').click()
   assert pg.evaluate("ms=>new Date(Number(ms)).getDate()",ex.get_attribute('data-selected'))==15+day
   assert line.evaluate('el=>el.style.left')!=previous_line
   wait_tide_motion(pg)
   tick=chart.locator('.tide-date-tick').nth(day)
   assert tick.is_visible()
   assert tick.text_content()==f'11/{15+day}（{"日一二三四五六"[(day)%7]}）'
   r=tick.bounding_box();clip=chart.bounding_box()
   assert r['x']>=clip['x'] and r['x']+r['width']<=clip['x']+clip['width'],(r,clip)
   assert visible_event_labels_fit(chart), 'visible labels must fit the day viewport'

  card.locator('[data-now]').click()
  assert ex.get_attribute('data-selected')==initial
  assert line.evaluate('el=>el.style.left')==initial_line

  assert card.locator('.tide-hours .rising').count()>0 and card.locator('.tide-hours .falling').count()>0
  assert '漲' in card.locator('.tide-hours .rising').first.inner_text()
  assert '退' in card.locator('.tide-hours .falling').first.inner_text()
  assert card.locator('.tide-hours .rising').first.evaluate('e=>getComputedStyle(e).borderTopColor')=='rgb(249, 115, 22)'
  assert card.locator('.tide-hours .falling').first.evaluate('e=>getComputedStyle(e).borderTopColor')=='rgb(13, 148, 136)'
  chart.focus();pg.keyboard.press('Home');assert ex.get_attribute('data-selected')==initial
  pg.keyboard.press('ArrowRight');assert int(ex.get_attribute('data-selected'))==int(initial)+3600000
  cpage=pg.locator('#view-weather');assert all(t in cpage.inner_text() for t in ['香港天文台','香港特別行政區政府','DATA.GOV.HK','Chart Datum','知識產權擁有人'])
  for date in [30,31]:
   pg.evaluate(f"tidesLib.setNowForTest(new Date(2026,11,{date},23,30).getTime());renderMapTideList(document.getElementById('weather-panel'))")
   card=pg.locator('.tide-card[data-station="QUB"]');ex=card.locator('.tide-explorer');card.locator('[data-day="2"]').click()
   assert ex.get_attribute('data-source')=='hourly'
   assert pg.evaluate('ms=>new Date(Number(ms)).getFullYear()',ex.get_attribute('data-selected'))==2027
   assert pg.evaluate('ms=>new Date(Number(ms)).getDate()',ex.get_attribute('data-selected'))==date-29
  pg.emulate_media(reduced_motion='reduce');card.locator('[data-now]').click()
  assert ex.get_attribute('data-selected')==str(pg.evaluate('tidesLib.now()'))
  assert not any('data.weather.gov.hk' in u or 'data.gov.hk' in u for u in requests)
  # Deterministic random dates exercise all 12 stations at the rail boundaries.
  for day_index in random.Random(8081).sample(range(1,363),10):
   pg.evaluate("i=>{tidesLib.setNowForTest(new Date(2026,0,1+i,11,30).getTime());renderMapTideList(document.getElementById('weather-panel'))}",day_index)
   geometry=pg.evaluate("""()=>[...document.querySelectorAll('.tide-card')].map(card=>({code:card.dataset.station,valid:[...card.querySelectorAll('.tide-event-label')].every(label=>{
     const svg=label.ownerSVGElement,width=svg.viewBox.baseVal.width;
     const x=Number(label.getAttribute('x')),w=Number(label.getAttribute('width'));
     const symbol=[...svg.querySelectorAll('.tide-event-symbol')].find(s=>s.dataset.event===label.dataset.event);
     const a=label.getBBox(),b=symbol.getBBox();
     return x>=0 && x+w<=width && (a.x+a.width<=b.x || a.x>=b.x+b.width || a.y+a.height<=b.y || a.y>=b.y+b.height);
   })}))""")
   assert len(geometry)==12 and all(item['valid'] for item in geometry),(day_index,geometry)
   for day in [0,1,2]:
    pg.evaluate("day=>document.querySelectorAll('.tide-explorer').forEach(e=>e.querySelector('[data-day=\"'+day+'\"]').click())",day)
    wait_tide_motion(pg)
    failures=pg.locator('.tide-chart').evaluate_all(LABEL_LAYOUT)
    assert not failures,(day_index,day,failures)

  if width==390:
   pg.evaluate("tidesLib.setNowForTest(new Date(2026,10,16,11,30).getTime());renderMapTideList(document.getElementById('weather-panel'));openThreeDayTide('TBT')")
   tomorrow=pg.locator('.tide-card[data-station="TBT"]')
   tomorrow.locator('[data-day="1"]').click()
   assert visible_event_labels_fit(tomorrow.locator('.tide-chart'))
   for text in ['01:32 2.40','21:55 1.76']:
    label=tomorrow.locator('.tide-chart text').filter(has_text=text).first
    r=label.bounding_box();clip=tomorrow.locator('.tide-chart').bounding_box()
    assert label.is_visible() and r['x']>=clip['x'] and r['x']+r['width']<=clip['x']+clip['width'],text

   if os.environ.get('SHOT_DIR'):
    tomorrow.evaluate("e=>e.scrollIntoView({block:'start'})")
    pg.evaluate("()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))")
    Path(os.environ['SHOT_DIR']).mkdir(parents=True,exist_ok=True)
    pg.screenshot(path=f'{os.environ["SHOT_DIR"]}/tomorrow-390.png')
  # Stress the event-label geometry on the specified >3m / negative-height dates.
  for code,month,day in [('TBT',10,25),('SPW',5,16)]:
   pg.evaluate(f"tidesLib.setNowForTest(new Date(2026,{month},{day},23,30).getTime());renderMapTideList(document.getElementById('weather-panel'))")
   stressed=pg.locator(f'.tide-card[data-station="{code}"]')
   assert stressed.locator('.tide-chart').evaluate("""e=>[...e.querySelectorAll('.tide-event-label')].every(label=>{
     const symbol=[...e.querySelectorAll('.tide-event-symbol')].find(s=>s.dataset.event===label.dataset.event);
     const a=label.getBoundingClientRect(), b=symbol.getBoundingClientRect();
     return a.right<=b.left || a.left>=b.right || a.bottom<=b.top || a.top>=b.bottom;
   })"""), (code,'event label intersects its symbol')
   values=[float(t.split()[0]) for t in stressed.locator('.tide-y-axis span').all_text_contents()]
   assert max(values)>3 if code=='TBT' else min(values)<0
   # Render and click the actual popup button, even in the guest offline fixture.
   pg.evaluate("""code=>{const popup=document.createElement('div');popup.id='test-tide-popup';popup.style.cssText='position:fixed;top:70px;left:20px;width:260px;z-index:1000;background:white';popup.innerHTML=buildTideStationPopup(code);document.body.appendChild(popup)}""",code)
   pg.locator('#test-tide-popup .tide-popup-action').click()
   pg.evaluate("document.getElementById('test-tide-popup').remove()")
   stressed=pg.locator(f'.tide-card[data-station="{code}"]')
   assert stressed.bounding_box()['y']>=pg.locator('#header').bounding_box()['y']+pg.locator('#header').bounding_box()['height']-1
   assert stressed.locator('.tide-explorer').get_attribute('data-selected')==str(pg.evaluate('tidesLib.now()'))
   if os.environ.get('SHOT_DIR') and width==390:
    Path(os.environ['SHOT_DIR']).mkdir(parents=True,exist_ok=True)
    pg.screenshot(path=f'{os.environ["SHOT_DIR"]}/{"tsim-bei-tsui" if code=="TBT" else "popup-destination"}-390.png')
  # No frame/timer wait: reduced-motion must not leave x/visibility in a CSS transition.
  pg.evaluate("tidesLib.setNowForTest(new Date(2026,10,16,11,30).getTime());renderMapTideList(document.getElementById('weather-panel'))")
  instant_chart=pg.locator('.tide-card[data-station="QUB"] .tide-chart')
  assert visible_event_labels_fit(instant_chart)
  for instant_day in [2,0,1,2]:
   assert visible_event_labels_fit(instant_chart,instant_day)

  assert not errors,errors
  print(f'PASS {width}x{height}: 12 guest cards, hourly height, native chart swipe, reset, strip, intervals, day chips, cross-year, gestures CSS, reduced-motion, attribution')
  c.close()
 # A failed local hourly fetch must retain a usable, visibly labelled estimate.
 c=browser.new_context(service_workers='block');pg=c.new_page()
 pg.route('**/*',lambda r:r.abort() if not r.request.url.startswith(origin+'/') or 'tide-hourly-' in r.request.url else r.continue_())
 pg.goto(origin+'/index.html');pg.evaluate("async()=>{await tidesLib.ready;tidesLib.setNowForTest(new Date(2026,10,15,12).getTime());showApp();enterGuestMode();switchWeatherTab('tide');}")
 assert pg.locator('.tide-card-est').count()==12
 assert pg.locator('.tide-explorer').first.get_attribute('data-source')=='cosine'
 assert '估算' in pg.locator('.tide-explorer-readout').first.inner_text()
 print('PASS failed local files: cosine fallback explicitly labelled on all cards')
 c.close()
 # Cold start: fetch is deliberately pending, not failed; coverage must stay 2027.
 c=browser.new_context(service_workers='block');pg=c.new_page()
 pg.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') else r.abort())
 pg.add_init_script("""const tideFetch=window.fetch;window.fetch=(...args)=>String(args[0]).includes('tide-hourly-')?new Promise(resolve=>setTimeout(resolve,2000)).then(()=>tideFetch(...args)):tideFetch(...args);""")
 pg.goto(origin+'/index.html')
 pg.evaluate("tidesLib.setNowForTest(new Date(2026,10,25,11,30).getTime());showApp();enterGuestMode();switchWeatherTab('tide')")
 assert pg.evaluate('tidesLib.isHourlyLoading()')
 assert pg.evaluate('tidesLib.getDataYear()')==2027
 assert '未能載入' not in pg.locator('#view-weather').inner_text()
 assert pg.locator('.tide-card-est').count()==4
 pg.evaluate('async()=>await tidesLib.ready')
 assert not pg.evaluate('tidesLib.isHourlyLoading()')
 assert pg.locator('.tide-card-est').count()==4
 print('PASS delayed JSON: loading state, no failure/extra estimate badges, coverage stays 2027')
 c.close()
 if os.environ.get('HKF_TIDE_GENERATED_TEST'):
  # Run against the generated test bundle to include the real yellow banner/safe-area CSS.
  c=browser.new_context(viewport={'width':390,'height':844},timezone_id='Asia/Hong_Kong',service_workers='block');pg=c.new_page()
  pg.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') else r.abort())
  pg.goto(origin+'/www/index.html')
  pg.evaluate("async()=>{await tidesLib.ready;tidesLib.setNowForTest(new Date(2026,10,25,23,30).getTime());showApp();enterGuestMode();switchWeatherTab('tide')}")
  assert pg.locator('#hkf-test-banner').count()==1
  for safe in [0,59]:
   pg.evaluate("safe=>document.documentElement.style.setProperty('--hkf-safe-top',safe+'px')",safe)
   pg.evaluate("openThreeDayTide('TBT')")
   rects=pg.evaluate("""()=>({card:document.querySelector('.tide-card[data-station="TBT"]').getBoundingClientRect().top,header:document.getElementById('header').getBoundingClientRect().bottom,banner:document.getElementById('hkf-test-banner').getBoundingClientRect().bottom})""")
   # Scroll alignment may quantize by one 1/64 CSS-pixel layout unit.
   assert rects['card']+1/64>=rects['header']>=rects['banner'],rects
  print('PASS generated iOS test bundle: popup destination clears header/banner at 0/59px safe area')
  c.close()
 browser.close()
server.shutdown()
