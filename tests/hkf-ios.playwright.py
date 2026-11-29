"""Generated iOS smoke. Offline mocks; every non-local request intercepted."""
import functools, http.server, pathlib, subprocess, threading, os
from playwright.sync_api import sync_playwright
root=pathlib.Path(__file__).resolve().parents[1]
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*_): pass
    def copyfile(self,source,outputfile):
        try: super().copyfile(source,outputfile)
        except (BrokenPipeError,ConnectionResetError): pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(root/'www')))
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
MOCK="""window.clientCalls=[];window.supabase={createClient(url,key,options){clientCalls.push({url,storageKey:options.auth.storageKey});return {auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},from(){const b={select(){return b},eq(){return b},or(){return b},gt(){return b},in(){return b},order(){return b},limit(){return b},maybeSingle:async()=>({data:null}),then(r){r({data:[]})}};return b;},rpc:async()=>({data:null})}}};"""
with sync_playwright() as p:
    browser=p.chromium.launch()
    for env in ['test','prod']:
        subprocess.run(['node','scripts/build-ios-web.js'],cwd=root,env={**os.environ,'APP_ENV':env,'HKF_TEST_SUPABASE_ANON_KEY':'sb_publishable_offline_fixture_only'},check=True)
        context=browser.new_context(service_workers='block',viewport={'width':390,'height':844},device_scale_factor=2,is_mobile=True)
        context.add_init_script("window.Capacitor={isNativePlatform:()=>true,getPlatform:()=> 'ios',Plugins:{App:{addListener(){}}}};localStorage.setItem('hk_fishing_unsynced_v1','legacy-sentinel');")
        page=context.new_page(); errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
        def route(r):
            if r.request.url.startswith(origin): return r.continue_()
            if '@supabase/supabase-js' in r.request.url: return r.fulfill(content_type='text/javascript',body=MOCK)
            return r.abort()
        page.route('**/*',route)
        page.goto(origin+'/index.html')
        assert page.title() == '釣港 v223'
        try: page.wait_for_selector('.login-subtitle',timeout=10000)
        except Exception:
            print('BOOT DIAGNOSTIC', errors, page.locator('body').inner_text()[-1200:]); raise
        ref='qyijyrcbzalvqiautvjf' if env=='test' else 'lucizjohiycxdynrkjus'
        assert all(x['url']==f'https://{ref}.supabase.co' for x in page.evaluate('clientCalls'))
        assert page.evaluate('clientCalls.length')>0
        assert page.evaluate("localStorage.getItem('hk_fishing_unsynced_v1')")=='legacy-sentinel'
        assert page.locator('#hkf-test-banner').count()==(1 if env=='test' else 0)
        if env=='test':
            assert page.locator('#auth-google-btn').is_disabled()
            assert page.locator('#auth-apple-btn').is_disabled()
            assert '測試環境未啟用' in page.locator('#auth-google-btn').inner_text()
        if env=='test':
            cdp=context.new_cdp_session(page)
            def set_safe_top(safe):
                cdp.send('Emulation.setSafeAreaInsetsOverride',{'insets':{'top':safe,'right':0,'bottom':34,'left':0}})
            page.evaluate("showApp();state.user={id:'offline-layout-user',display_name:'測試用戶'};switchView('trips')")
            for safe in [0,59]:
                set_safe_top(safe)
                rects=page.evaluate("""() => Object.fromEntries(['hkf-test-banner','header','main'].map(id=>{const r=document.getElementById(id).getBoundingClientRect();return [id,{top:r.top,bottom:r.bottom,height:r.height}]}))""")
                assert rects['hkf-test-banner']['height']==safe+28,rects
                assert rects['header']['top']>=rects['hkf-test-banner']['bottom'],rects
                assert rects['main']['top']>=rects['header']['bottom'],rects
            shots=pathlib.Path(os.environ.get('HKF_SCREENSHOT_DIR',root.parent/'hkf-screenshots'));shots.mkdir(parents=True,exist_ok=True)
            page.screenshot(path=str(shots/'test-env-top-safe59.png'),animations='disabled')
            page.evaluate('startTutorial()')
            page.wait_for_selector('#view-home .ui-quick-action.tut-target')
            assert page.locator('#tut-count').inner_text() == '1/7'
            for safe in [0,59]:
                set_safe_top(safe)
                page.evaluate('tutorialPaint()')
                page.wait_for_timeout(100)
                banner=page.locator('#hkf-test-banner').bounding_box()
                card=page.locator('#tut-card').bounding_box()
                assert card['y']>=banner['y']+banner['height']
                # Force the current target into the bottom card: fallback must clear the banner/header.
                page.evaluate("""() => {
                    const target=tutorialTarget(), r=target.getBoundingClientRect();
                    const c=document.getElementById('tut-card').getBoundingClientRect();
                    target.style.transition='none';
                    target.style.transform='translateY('+(c.top+10-r.top)+'px)';
                    tutorialPlace(target);
                }""")
                card=page.locator('#tut-card').bounding_box()
                header=page.locator('#header').bounding_box()
                assert card['y']>=header['y']+header['height']>=banner['y']+banner['height']
                assert page.evaluate("document.getElementById('tut-card').getBoundingClientRect().bottom <= tutorialTarget().getBoundingClientRect().top"), page.evaluate("({card:document.getElementById('tut-card').getBoundingClientRect().toJSON(),target:tutorialTarget().getBoundingClientRect().toJSON()})")
                assert page.locator('#tut-bar').count()==0
                page.evaluate("tutorialTarget().style.transform=''; tutorialTarget().style.transition=''; tutorialPaint()")
                page.wait_for_timeout(100)
            page.screenshot(path=str(shots/'test-env-tutorial-safe59.png'),animations='disabled')
            print('PASS 0/59px safe-area banner, sticky header, content and tutorial offsets; screenshots saved')
        assert not errors,errors
        print('PASS generated',env,'native login, selected client, preserved legacy data, banner/provider controls')
        context.close()
    # Missing manifest must stop app before any client can be constructed.
    context=browser.new_context(service_workers='block');page=context.new_page()
    def missing(r):
        if r.request.url.endswith('/hkf-env.js'):return r.fulfill(content_type='text/javascript',body='')
        if '@supabase/supabase-js' in r.request.url:return r.fulfill(content_type='text/javascript',body=MOCK)
        if r.request.url.startswith(origin):return r.continue_()
        return r.abort()
    page.route('**/*',missing);page.goto(origin+'/index.html',wait_until='commit')
    page.get_by_text('環境設定錯誤',exact=True).wait_for()
    assert page.get_by_text('環境設定錯誤',exact=True).is_visible()
    assert page.evaluate('typeof window.HKF')=='undefined'
    assert page.evaluate('!window.clientCalls || clientCalls.length===0')
    print('PASS missing manifest displays error and constructs no Supabase client')
    context.close();browser.close()
server.shutdown()
