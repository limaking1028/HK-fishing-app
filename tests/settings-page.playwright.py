"""Settings UI regression with fake profiles and no external/backend calls."""
import functools,http.server,threading,os,pathlib,json
from playwright.sync_api import expect, sync_playwright
root=pathlib.Path(__file__).resolve().parents[1]
ios=(root/'ios').is_dir()
app_root=pathlib.Path(os.getenv('APPV218_ROOT', str(root)))
test_bundle='id="hkf-test-banner"' in (app_root/'index.html').read_text()
push_ui=ios and (app_root==root or test_bundle)
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*_): pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=app_root))
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
mock = """
(() => {
const config = window.consentFixture || {};
let profile = null;
if (config.signedIn) {
  const id = sessionStorage.getItem('demo-consent-id') || crypto.randomUUID();
  sessionStorage.setItem('demo-consent-id', id);
  profile = {id, display_name: '示範釣友'};
}
let onAuth;
window.consentCalls = [];
window.switchConsentFixture = value => {
  profile = value ? {id: crypto.randomUUID(), display_name: '示範釣友'} : null;
  config.record = value;
  onAuth(profile ? 'SIGNED_IN' : 'SIGNED_OUT', profile ? {user: profile} : null);
};
window.supabase = {createClient: () => ({
  auth: {
    getSession: async () => ({data: {session: profile ? {user: profile} : null}}),
    onAuthStateChange(callback) {
      onAuth = callback;
      return {data: {subscription: {unsubscribe() {}}}};
    }
  },
  async rpc(name, args) {
    if (name === 'ai_training_consent_get') {
      window.consentCalls.push([name]);
      if (config.failGet) return {error: {message: '示範授權讀取失敗'}};
      return {data: [config.record ?? {consent: false, version: null}]};
    }
    if (name === 'ai_training_consent_set') {
      window.consentCalls.push([name, args]);
      if (config.fail) return {error: {message: '示範授權儲存失敗'}};
      config.record = {consent: args.p_consent, version: args.p_version};
    }
    return {data: null};
  },
  from(table) {
    const query = {
      select() { return query; }, eq() { return query; }, is() { return query; },
      or() { return query; }, order() { return query; }, limit() { return query; },
      then(resolve) { return Promise.resolve({data: []}).then(resolve); },
      maybeSingle: async () => ({data: table === 'users' ? profile : null})
    };
    return query;
  }
})};
})();
"""
init_preferences = """
localStorage.setItem('sw-cleared-v106', '1');
localStorage.setItem('hkf-tutorial-seen', '1');
localStorage.setItem('hk-fishing-analytics-consent', 'no');
"""
version = '2026-12-12'


def prepare_consent_page(context, route, **config):
    page = context.new_page()
    page.route('**/*', route)
    preferences = init_preferences
    if config.get('analyticsPending'):
        preferences += "localStorage.removeItem('hk-fishing-analytics-consent');\n"
    page.add_init_script(preferences + 'window.consentFixture = ' + json.dumps(config))
    page.goto(origin + '/index.html')
    return page


def consent_shot(page, name):
    if folder := os.getenv('COMMUNITY_ROUND7_SCREENSHOTS'):
        folder = pathlib.Path(folder)
        folder.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=folder / f'{name}.png', animations='disabled', scale='css')


def consent_flow(context, route):
    def recorded_choice(page, choice):
        assert page.evaluate("consentCalls.filter(call => call[0] === 'ai_training_consent_set').at(-1)") == [
            'ai_training_consent_set', {'p_consent': choice, 'p_version': version}
        ]

    guest = prepare_consent_page(context, route, signedIn=False)
    expect(guest.locator('#auth-google-btn')).to_be_visible()
    expect(guest.locator('#ai-consent-dialog')).to_be_hidden()
    expect(guest.locator('#ai-consent-toggle')).to_be_disabled()
    assert guest.evaluate('consentCalls') == []
    guest.close()

    for record, choice, fail in [
        (None, True, False),
        ({'consent': True, 'version': '2026-12-11'}, False, False),
        (None, False, True),
    ]:
        page = prepare_consent_page(context, route, signedIn=True, record=record, fail=fail,
                                    analyticsPending=choice)
        dialog = page.get_by_role('dialog', name='魚獲相可以用嚟訓練 AI 嗎？')
        if choice:
            analytics = page.locator('#consent-modal')
            expect(analytics).to_be_visible()
            page.wait_for_function("consentCalls.length === 1")
            expect(dialog).to_be_hidden()
            analytics.locator('button').last.click()
            expect(analytics).to_be_hidden()
        expect(dialog).to_be_visible()
        assert page.evaluate('consentCalls') == [['ai_training_consent_get']]
        agree = dialog.get_by_role('button', name='同意', exact=True)
        decline = dialog.get_by_role('button', name='唔同意', exact=True)
        assert agree.get_attribute('class') == decline.get_attribute('class')
        for dimension in ['width', 'height']:
            assert abs(agree.bounding_box()[dimension] - decline.bounding_box()[dimension]) < 1
        page.keyboard.press('Escape')
        page.keyboard.press('Escape')
        page.mouse.click(2, 2)
        expect(dialog).to_be_visible()
        if choice:
            consent_shot(page, '04-consent-modal')
        (agree if choice else decline).click()
        expect(dialog).to_be_hidden()
        recorded_choice(page, choice)
        page.evaluate('loadAiTrainingConsent(true)')
        expect(dialog).to_be_hidden()
        expect(page.locator('#bottom-nav')).to_be_visible()
        page.locator('#bottom-nav').get_by_role('button', name='我的').click()
        expect(page.locator('.my-settings-btn')).to_be_visible()
        if fail:
            user_before = page.evaluate('state.user.id')
            page.reload()
            expect(dialog).to_be_visible()
            assert page.evaluate('state.user.id') == user_before
            assert page.evaluate('consentCalls') == [['ai_training_consent_get']]
        page.close()

    page = prepare_consent_page(context, route, signedIn=True, failGet=True,
                                record={'consent': True, 'version': version})
    status = page.locator('#ai-consent-status')
    dialog = page.locator('#ai-consent-dialog')
    page.wait_for_function("document.querySelector('#ai-consent-status').textContent.includes('暫時未能讀取')")
    expect(dialog).to_be_hidden()
    page.locator('#bottom-nav').get_by_role('button', name='我的').click()
    settings = page.locator('.my-settings-btn')
    settings.click()
    switch = page.get_by_role('switch', name='魚獲相用於 AI 訓練')
    expect(switch).to_be_disabled()
    expect(status).to_be_visible()
    expect(status).to_have_text('暫時未能讀取 AI 訓練授權，請重新開啟設定再試。')
    assert page.evaluate('consentCalls') == [['ai_training_consent_get']] * 2
    page.locator('.settings-back').click()
    expect(page.locator('#name-modal')).to_be_hidden()
    page.wait_for_function('!history.state?.hkfSettings')
    page.evaluate('consentFixture.failGet = false')
    settings.click()
    expect(switch).to_be_enabled()
    expect(switch).to_be_checked()
    expect(status).to_be_hidden()
    expect(dialog).to_be_hidden()
    assert page.evaluate('consentCalls') == [['ai_training_consent_get']] * 3
    page.close()

    page = prepare_consent_page(context, route, signedIn=True, record={'consent': True, 'version': version})
    page.wait_for_function("consentCalls.some(call => call[0] === 'ai_training_consent_get')")
    expect(page.locator('#ai-consent-dialog')).to_be_hidden()
    page.locator('#bottom-nav').get_by_role('button', name='我的').click()
    page.locator('.my-settings-btn').click()
    switch = page.get_by_role('switch', name='魚獲相用於 AI 訓練')
    expect(switch).to_be_enabled()
    expect(switch).to_be_checked()
    switch.scroll_into_view_if_needed()
    consent_shot(page, '05-settings-toggle')
    switch.click()
    expect(switch).to_be_enabled()
    expect(switch).not_to_be_checked()
    recorded_choice(page, False)
    page.evaluate('consentFixture.fail = true')
    switch.click()
    expect(page.locator('#toast')).to_contain_text('暫時未能儲存 AI 訓練授權')
    expect(switch).not_to_be_checked()
    recorded_choice(page, True)

    page.evaluate("switchConsentFixture({consent: true, version: '2026-12-11'})")
    dialog = page.get_by_role('dialog', name='魚獲相可以用嚟訓練 AI 嗎？')
    expect(dialog).to_be_visible()
    page.evaluate('switchConsentFixture(null)')
    expect(dialog).to_be_hidden()
    expect(page.locator('#ai-consent-toggle')).to_be_disabled()
    page.close()


with sync_playwright() as p:
 b=p.chromium.launch();ctx=b.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,service_workers='block')
 pg=ctx.new_page();errors=[];pg.on('pageerror',lambda e: errors.append(str(e)))
 def route(r):
  if r.request.url.startswith(origin+'/'):return r.continue_()
  if '@supabase/supabase-js' in r.request.url:return r.fulfill(content_type='application/javascript',body=mock)
  return r.abort()
 pg.route('**/*',route)
 pg.add_init_script(init_preferences)
 pg.goto(origin+'/index.html');pg.wait_for_timeout(150)
 pg.evaluate("""() => {
 state.user={id:'settings-fixture',display_name:'釣友阿明'};state.catches=[];state.trips=[];showApp();
 state.founderNo=1;switchView('my');
 window.setUserName=async value=>{state.user.display_name=value;return true};
 window.renderAll=()=>{};window.renderView=()=>{};
 authLib.updatePassword=async()=>{window.passwordUpdates=(window.passwordUpdates||0)+1};
 if(window.pushLib){pushLib.init({sb,navigate(){}});pushLib.login(state.user.id)}
 }""")
 entry=pg.locator('.my-settings-btn')
 assert entry.inner_text()=='設定'
 assert pg.locator('.my-account-name').inner_text()=='釣友阿明'
 assert pg.locator('.my-account-founder .founder-badge').inner_text()=='創始釣友 #1'
 entry.click();page=pg.locator('#name-modal');assert page.is_visible()
 expect(pg.locator('#ai-consent-toggle')).to_be_enabled()
 expect(pg.locator('#ai-consent-toggle')).not_to_be_checked()
 assert pg.evaluate('consentCalls') == [['ai_training_consent_get']]
 expect(pg.locator('#ai-consent-dialog')).to_be_hidden()
 # This is the first pointer action in a fresh context; do not prime keyboard modality.
 back=page.locator('.settings-back')
 assert not back.evaluate("el=>el.matches(':focus-visible')")
 assert back.evaluate("el=>getComputedStyle(el).outlineStyle")=='none'
 assert back.evaluate("el=>getComputedStyle(el).boxShadow")=='none'
 assert page.locator('.settings-bar h1').evaluate('(el)=>document.activeElement===el')
 assert page.locator('.settings-bar h1').evaluate("el=>getComputedStyle(el).outlineStyle")=='none'
 assert page.locator('.settings-bar h1').evaluate("el=>getComputedStyle(el).boxShadow")=='none'

 assert page.locator('.settings-back').inner_text()=='‹ 返回'
 headings=page.locator('h2').all_text_contents()
 expected=['個人資料','使用偏好']+(['通知'] if push_ui else [])+['私隱','幫助','帳戶','資料管理']
 assert headings==expected,headings
 rect=page.bounding_box();top=28 if test_bundle else 0
 assert rect['x']==0 and rect['y']==top and rect['width']==390 and rect['height']==844-top
 assert pg.locator('#settings-version').inner_text()=='釣港 v226'
 if ios:
  # Real env() emulation plus the transform's matching variables: safe area counted once.
  cdp=ctx.new_cdp_session(pg)
  cdp.send('Emulation.setSafeAreaInsetsOverride',{'insets':{'top':47}})
  pg.evaluate("document.documentElement.style.setProperty('--hkf-safe-top','47px');document.documentElement.style.setProperty('--hkf-banner-height','75px')")
  safe=page.bounding_box();assert safe['y']==75 and safe['height']==769
  back_top=page.locator('.settings-back').bounding_box()['y']
  assert abs(back_top-(75+12))<=2,back_top
  assert pg.evaluate("getComputedStyle(document.querySelector('.settings-bar')).paddingTop")=='12px'
  # Production has no transform variables and retains the native safe-area padding.
  pg.evaluate("document.documentElement.style.removeProperty('--hkf-safe-top');document.documentElement.style.removeProperty('--hkf-banner-height')")
  assert pg.evaluate("getComputedStyle(document.querySelector('.settings-bar')).paddingTop")==('12px' if test_bundle else '59px')
  cdp.send('Emulation.setSafeAreaInsetsOverride',{'insets':{'top':0}})
  assert pg.evaluate("getComputedStyle(document.querySelector('.settings-bar')).paddingTop")=='12px'
  cdp.detach()

 # Reader focus starts on the page heading; keyboard navigation still highlights Back.
 assert page.locator('.settings-bar h1').evaluate('(el)=>document.activeElement===el')
 pg.keyboard.press('Tab');pg.keyboard.press('Shift+Tab')
 assert page.locator('.settings-back').evaluate("el=>el.matches(':focus-visible')")
 assert page.locator('.settings-back').evaluate("el=>getComputedStyle(el).outlineWidth")=='2px'
 assert page.locator('.settings-back').evaluate("el=>getComputedStyle(el).outlineOffset")=='2px'
 assert page.locator('.settings-back').evaluate("el=>getComputedStyle(el).boxShadow")=='none'
 page.locator('.settings-back').click();pg.wait_for_timeout(100);assert page.is_hidden()
 entry.click();pg.evaluate('history.back()');pg.wait_for_timeout(100);assert page.is_hidden()
 entry.click();pg.get_by_role('button',name='釣友名稱').click()
 pg.locator('#name-input').fill('新釣友');pg.locator('#settings-name-dialog').get_by_role('button',name='保存',exact=True).click()
 pg.wait_for_timeout(50);assert page.is_visible() and not pg.locator('#settings-name-dialog').is_visible()
 assert pg.locator('#settings-current-name').inner_text()=='新釣友'
 assert pg.locator('.my-account-name').text_content()=='新釣友'
 pg.locator('#pref-weight-unit').select_option('jin');assert pg.locator('#settings-current-unit').inner_text()=='斤'
 toggle=pg.locator('#analytics-toggle-btn');assert not toggle.is_checked();toggle.check();assert pg.evaluate('getAnalyticsConsent()')
 page.locator('.settings-back').click();pg.wait_for_timeout(100);entry.click();assert toggle.is_checked()
 toggle.uncheck();assert pg.evaluate('getAnalyticsConsent()') is False
 pg.get_by_role('button',name='設定／更改密碼').click()
 for id in ['settings-new-pw','settings-pw-btn','settings-pw-msg']:assert pg.locator('#settings-password-dialog #'+id).count()==1
 pg.locator('#settings-new-pw').fill('fixture-password-not-sent');pg.locator('#settings-pw-btn').click()
 pg.wait_for_timeout(50);assert pg.evaluate('passwordUpdates')==1 and '成功' in pg.locator('#settings-pw-msg').inner_text()
 pg.locator('#settings-password-dialog').get_by_role('button',name='取消').click()
 if push_ui:
  for id in ['push-enabled','push-record_broken','push-overtaken']:
   el=pg.locator('#'+id);assert el.count()==1 and el.get_attribute('type')=='checkbox' and 'pushLib.change(' in el.get_attribute('onchange')
 else:assert page.locator('[id^="push-"]').count()==0
 pg.set_viewport_size({'width':360,'height':780})
 assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth && document.getElementById('settings-content').scrollWidth<=360")
 pg.evaluate("document.getElementById('settings-content').scrollTop=500")
 page.locator('.settings-back').click();pg.wait_for_timeout(100);entry.click();assert pg.evaluate("document.getElementById('settings-content').scrollTop")==0
 privacy_url = 'https://limaking1028.github.io/HK-fishing-app/privacy.html'
 privacy = pg.get_by_role('link', name='私隱政策', exact=True)
 assert privacy.get_attribute('href') == privacy_url
 assert privacy.get_attribute('target') == '_blank'
 pg.evaluate("""ios => {
   window.privacyCalls = [];
   window.open = (...args) => window.privacyCalls.push(args);
   if (ios) window.Capacitor = {
     isNativePlatform: () => true,
     getPlatform: () => 'ios',
     Plugins: {Browser: {open: async ({url}) => window.privacyCalls.push([url])}}
   };
 }""", ios)
 original_url = pg.url
 privacy.click()
 assert pg.evaluate('window.privacyCalls') == ([[privacy_url]] if ios else [[privacy_url, '_blank', 'noopener']])
 assert pg.url == original_url and privacy.is_visible()
 page.locator('.settings-back').click();pg.wait_for_timeout(100)
 pg.evaluate('state.user=null');entry.click();assert page.is_hidden() and pg.locator('#auth-google-btn').is_visible()
 assert not errors,errors
 consent_flow(ctx, route)
 b.close()
server.shutdown()
print('PASS settings: entry/groups/fullscreen/back+history/name/unit/consent/password/version/360px/push IDs/guest')
