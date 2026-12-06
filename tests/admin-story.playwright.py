"""Offline admin TEST navigation, story editing and privacy-preserving uploads."""
import base64
import json
import re
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from PIL import Image
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
REF = 'qyijyrcbzalvqiautvjf'
URL = f'https://{REF}.supabase.co'
ADMIN_HTML = (ROOT / 'admin.html').read_text()
TEST_KEY = re.search(r"const TEST_SB_KEY='([^']+)';", ADMIN_HTML)[1]

def jwt(role, ref):
    payload = json.dumps({'role':role, 'ref':ref}).encode()
    return 'e30.' + base64.urlsafe_b64encode(payload).decode().rstrip('=') + '.fixture'

MOCK = """
window.calls=[]; window.uploads=[]; window.signed=[]; let stories=[];
window.supabase={createClient:(url,key,options)=>{
  window.connection={url,key,auth:{storageKey:options.auth.storageKey}};
  return {
    auth:{getSession:async()=>({data:{session: location.hash==='#login' ? null : {user:{id:'admin-fixture'}}}}),
      signInWithOAuth:async args=>{window.oauth=args;return {}}},
    rpc:async (name,args)=>{
      calls.push([name,args]);
      if(name==='is_admin') return {data:true};
      if(name==='admin_catches_list') return {data:Array.from({length:40},()=>({species:'黃腳鱲'}))};
      if(name==='admin_badges') return {data:{}};
      if(name==='community_admin_story_list'){
        if(location.search.includes('missing')) return {error:{code:'PGRST202',message:'offline missing'}};
        if(location.search.includes('failure')) return {error:{message:'offline network failure'}};
        return {data:stories};
      }
      if(name==='community_admin_story_save'){
        if(window.failSave){window.failSave=false;return {error:{message:'模擬儲存失敗'}}}
        stories=[{...args.p_story,id:'story-1',created_at:'2026-12-05'}];return {data:'story-1'};
      }
      if(name==='community_admin_unpublish'){stories[0].is_published=false;return {data:null}}
      return {error:{message:'Could not find the function '+name}};
    },
    storage:{from:bucket=>({
      upload:async(path,file)=>{
        const image=await createImageBitmap(file);
        const data=new Uint8Array(await file.arrayBuffer());
        uploads.push({bucket,path,type:file.type,w:image.width,h:image.height,
          exif:new TextDecoder().decode(data).includes('Exif')}); image.close();return {};
      },
      createSignedUrls:async paths=>{
        signed.push(paths);
        return {data:paths.map(path=>({path,signedUrl:path==='unsafe.jpg' ? 'http://invalid.test/photo' :
          url+'/storage/v1/object/sign/'+bucket+'/'+path}))};
      }
    })}
  }
}};
"""

def jpeg():
    stream = BytesIO()
    im = Image.new('RGB', (2400, 1200), '#366885')
    exif = Image.Exif()
    exif[270] = 'fixture metadata'
    im.save(stream, 'JPEG', exif=exif)
    return {'name':'source.jpg', 'mimeType':'image/jpeg', 'buffer':stream.getvalue()}

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=ROOT)) as server, sync_playwright() as pw:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{server.server_port}'
    browser = pw.chromium.launch()
    page = browser.new_page(service_workers='block')
    errors, remote_db, manifests, warnings = [], [], [], []
    overrides = {}
    page.on('console', lambda msg: warnings.append(msg.text) if msg.type == 'warning' else None)
    page.on('pageerror', lambda error: errors.append(str(error)))
    def route(r):
        url = r.request.url
        if '@supabase/supabase-js' in url:
            return r.fulfill(content_type='application/javascript', body=MOCK)
        if url == origin + '/hkf-env.json':
            manifests.append(url)
            return r.fulfill(status=404, body='')
        if url.startswith(origin + '/admin.html') and overrides:
            html = ADMIN_HTML
            for constant, value in overrides.items():
                html, count = re.subn(rf"const {constant}='[^']*';", f'const {constant}={json.dumps(value)};', html)
                assert count == 1
            return r.fulfill(body=html, content_type='text/html; charset=utf-8')
        if url.startswith(URL + '/storage/v1/object/sign/community-story-covers/'):
            return r.fulfill(path=ROOT / 'icon-192.png')
        if url.startswith(origin + '/'):
            return r.continue_()
        if (urlsplit(url).hostname or '').endswith('.supabase.co'):
            remote_db.append(url)
        return r.abort()
    page.route('**/*', route)
    def visit(query):
        page.goto(origin + '/admin.html' + query)
    page.set_viewport_size({'width':390, 'height':844})
    visit('?env=test#login')
    banner = page.get_by_text('測試模式：連接測試資料庫', exact=True)
    expect(banner).to_be_visible()
    expect(banner).to_have_css('position', 'fixed')
    assert banner.bounding_box() == {'x':0,'y':0,'width':390,'height':44}
    assert page.evaluate('document.documentElement.scrollHeight === innerHeight')
    page.locator('#gbtn').click()
    assert page.evaluate('oauth.options.redirectTo') == origin + '/admin.html?env=test'
    visit('?env=test&session=1#stories')
    main = page.locator('main')
    expect(main.get_by_role('heading', name='釣友故事')).to_be_visible()
    connection = page.evaluate('connection')
    assert connection['url'] == URL and connection['key'] == TEST_KEY and REF in connection['auth']['storageKey']
    expect(page.locator('html')).to_have_css('scroll-padding-top','108px')
    assert page.locator('#mbar').bounding_box()['y'] == 44
    page.locator('#tnav .more').click()
    side = page.locator('#side')
    expect(side).to_be_visible()
    assert side.bounding_box()['y'] == 44 and side.bounding_box()['height'] == 800
    side.get_by_role('button', name='關閉選單').click()
    main.get_by_role('button', name='新增故事').click()
    mobile_form = main.locator('form')
    expect(mobile_form.locator('.row')).to_have_css('display','flex')
    for check in mobile_form.locator('.check').all():
        assert check.bounding_box()['height'] >= 44
    notice_group = mobile_form.get_by_role('group', name='AI 圖片聲明')
    expect(notice_group).to_be_visible()
    radios = notice_group.get_by_role('radio')
    expect(radios).to_have_count(3)
    expect(notice_group.get_by_label('沒有（預設）')).to_be_checked()
    expect(notice_group.get_by_label('作者提供照片不足，部分以AI圖片還原場景')).not_to_be_checked()
    expect(notice_group.get_by_label('作者沒有提供照片，以AI圖片還原場景')).not_to_be_checked()
    assert notice_group.bounding_box()['y'] + notice_group.bounding_box()['height'] <= mobile_form.locator('.row').last.bounding_box()['y']
    assert mobile_form.evaluate('el=>el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth === innerWidth')
    expect(page.locator('#mbar')).to_have_css('top','44px')
    if folder := os.getenv('BATCH4_SHOTS'):
        page.evaluate("scrollTo({top:0,behavior:'instant'})")
        page.screenshot(path=Path(folder) / 'p4-admin-story.png', animations='disabled', scale='css')
    if folder := os.getenv('BATCH5_SHOTS'):
        mobile_form.locator('.row').last.evaluate("el => el.scrollIntoView({block:'end', behavior:'instant'})")
        page.screenshot(path=Path(folder) / 'p5-admin-notice.png', animations='disabled', scale='css')
    page.set_viewport_size({'width':1280, 'height':720})
    page.locator('.skip').focus()
    expect(page.locator('.skip')).to_have_css('top','52px')
    assert page.locator('.skip').evaluate('el=>document.elementFromPoint(el.offsetLeft+5,el.offsetTop+5)===el')
    page.locator('#snav [data-tab=catches]').click()
    th = main.locator('table.t th').first
    expect(th).to_be_visible()
    expect(main).not_to_have_class(re.compile(r'\benter\b'))
    page.evaluate("scrollTo({top:450,behavior:'instant'})")
    expect(th).to_have_css('position','sticky')
    assert abs(th.bounding_box()['y'] - banner.bounding_box()['height']) < 1, th.bounding_box()
    page.set_viewport_size({'width':820, 'height':740})
    assert th.bounding_box()['y'] >= page.locator('#mbar').bounding_box()['y'] + page.locator('#mbar').bounding_box()['height']
    page.set_viewport_size({'width':1280, 'height':720})
    page.locator('#snav [data-tab=review]').click()
    page.locator('#snav [data-tab=stories]').click()
    assert 'env=test' in urlsplit(page.url).query and urlsplit(page.url).fragment == 'stories'
    main.get_by_role('button', name='新增故事').click()
    form = main.locator('form')
    def click(name): form.get_by_role('button', name=name, exact=True).click()
    expect(form.get_by_label('分類').locator('option')).to_have_text(['難忘魚獲','出海經歷','新手成長','釣魚心得'])
    for field, val in {'標題':'<b>海邊</b>', '作者暱稱':'阿文', '引言':'潮水', '內文':'朝早出海',
                       '魚種':'黃腳鱲', '重量（kg）':'1.5', '釣法':'手竿'}.items():
        form.get_by_label(field, exact=True).fill(val)
    form.get_by_label('地區').select_option('西貢')
    click('新增問答')
    form.get_by_label('問題').fill('點揀釣點？')
    form.get_by_label('答案').fill('<b>睇潮水</b>')
    form.get_by_label('本週精選').check()
    click('發佈故事')
    expect(form.get_by_role('alert')).to_contain_text('同意')
    assert not page.evaluate('uploads.length')
    click('新增相片')
    for _ in range(5): click('新增相片')
    expect(form.get_by_role('button', name='新增相片')).to_be_disabled()
    body = form.get_by_label('內文', exact=True)
    body.fill('開首\r\n[相1]\r\n[相2]\r\n[相3]\r尾段 [相2]')
    form.get_by_role('button', name='移除相片').nth(1).click()
    expect(body).to_have_value('開首\n[相1]\n[相2]\n尾段 [相2]')
    for _ in range(4): form.get_by_role('button', name='移除相片').last.click()
    body.fill('朝早出海')
    form.get_by_label('圖說').fill('<b>x</b>')
    click('插入 [相1]')
    assert form.get_by_label('內文', exact=True).input_value().splitlines() == ['朝早出海','[相1]']
    form.get_by_label('內文相片').set_input_files(jpeg())
    cover = form.get_by_label('封面相片')
    cover.set_input_files({'name':'wrong.txt','mimeType':'text/plain','buffer':b'plain'})
    click('儲存草稿')
    expect(form.get_by_role('alert')).to_contain_text('選擇相片')
    cover.evaluate("""el=>{const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(10485761)],'large.jpg',
        {type:'image/jpeg'}));el.files=dt.files}""")
    click('儲存草稿')
    expect(form.get_by_role('alert')).to_contain_text('10 MB')
    cover.set_input_files(jpeg())
    for name in ('title','author_nickname','body','question','answer'):
        field = form.locator(f'[name={name}]')
        previous = field.input_value()
        field.fill('   ')
        click('儲存草稿')
        expect(field).to_be_focused()
        expect(form.get_by_role('alert')).to_contain_text('請填寫')
        assert page.evaluate('uploads.length') == 0
        field.fill(previous)
    cover.set_input_files({'name':'corrupt.jpg','mimeType':'image/jpeg','buffer':b'corrupt'})
    click('儲存草稿')
    expect(form.get_by_role('alert')).to_contain_text('無法讀取相片')
    assert page.evaluate('uploads.length') == 0
    cover.set_input_files(jpeg())
    page.evaluate('window.failSave=true')
    click('儲存草稿')
    expect(form.get_by_role('alert')).to_have_text('模擬儲存失敗')
    click('儲存草稿')
    expect(main.get_by_text('<b>海邊</b>', exact=True)).to_be_visible()
    expect(main.locator('strong b')).to_have_count(0)
    uploads = page.evaluate('uploads')
    assert len(uploads) == 2
    for u in uploads:
        assert (u['bucket'],u['type'],u['w'],u['h'],u['exif']) == ('community-story-covers','image/jpeg',1600,800,False)
    assert page.evaluate("calls.filter(([name])=>name==='community_admin_story_save').at(-1)[1].p_story.ai_image_notice") is None
    main.get_by_role('button', name='編輯').click()
    expect(form.get_by_label('圖說')).to_have_value('<b>x</b>')
    expect(form.get_by_label('答案')).to_have_value('<b>睇潮水</b>')
    expect(form.get_by_label('沒有（預設）')).to_be_checked()
    form.get_by_label('作者提供照片不足，部分以AI圖片還原場景').check()
    form.get_by_label('已取得作者同意使用文字同相片').check()
    click('發佈故事')
    expect(main.get_by_text('已發佈', exact=False)).to_be_visible()
    args = page.evaluate("calls.filter(([name])=>name==='community_admin_story_save').at(-1)[1]")
    assert args['p_id'] == 'story-1'
    assert args['p_story'] == dict(title='<b>海邊</b>', category='難忘魚獲', author_nickname='阿文',
        body='朝早出海\n[相1]\n', pull_quote='潮水', species='黃腳鱲', weight_kg=1.5, public_area='西貢',
        method='手竿', qa=[dict(question='點揀釣點？',answer='<b>睇潮水</b>')], cover_path=uploads[0]['path'],
        photos=[dict(path=uploads[1]['path'],caption='<b>x</b>')], ai_image_notice='partial', is_featured=True, is_published=True)
    # The published editor must ask for consent again and reuse existing uploads.
    page.evaluate("stories[0].photos.push({path:stories[0].cover_path},{path:'unsafe.jpg'})")
    main.get_by_role('button', name='編輯').click()
    expect(form.get_by_role('button', name='儲存草稿')).to_have_count(0)
    expect(form.get_by_role('img', name='目前相片')).to_have_count(3)
    assert page.evaluate('signed.at(-1).length') == 3
    expect(form.locator('img[src^="http:"]')).to_have_count(0)
    expect(form.get_by_label('作者提供照片不足，部分以AI圖片還原場景')).to_be_checked()
    form.get_by_label('作者沒有提供照片，以AI圖片還原場景').check()
    click('更新已發佈故事')
    expect(form.get_by_role('alert')).to_contain_text('同意')
    form.get_by_label('標題', exact=True).fill('更新故事')
    form.get_by_label('已取得作者同意使用文字同相片').check()
    click('更新已發佈故事')
    expect(main.get_by_text('更新故事', exact=True)).to_be_visible()
    assert page.evaluate("calls.filter(([name])=>name==='community_admin_story_save').at(-1)[1].p_story.ai_image_notice") == 'full'
    main.get_by_role('button', name='編輯').click()
    expect(form.get_by_label('作者沒有提供照片，以AI圖片還原場景')).to_be_checked()
    form.get_by_label('沒有（預設）').check()
    form.get_by_label('已取得作者同意使用文字同相片').check()
    click('更新已發佈故事')
    expect(main.get_by_text('更新故事', exact=True)).to_be_visible()
    assert page.evaluate("calls.filter(([name])=>name==='community_admin_story_save').at(-1)[1].p_story.ai_image_notice") is None
    expect(main.locator('.story-list-row')).to_have_css('display','flex')
    assert page.evaluate('uploads.length') == 2
    main.get_by_role('button', name='下架').click()
    page.get_by_role('dialog').get_by_role('button', name='下架').click()
    expect(main.get_by_text('草稿', exact=False)).to_be_visible()
    visit('?env=test&missing=1#stories')
    expect(banner).to_be_visible()
    expect(main.get_by_role('heading', name='總覽')).to_be_visible()
    expect(page.locator('[data-tab=stories]')).to_have_count(0)
    assert not any('未能載入釣友故事分頁' in w for w in warnings)
    visit('?env=test&failure=1#stories')
    expect(main.get_by_role('heading', name='總覽')).to_be_visible()
    assert any('未能載入釣友故事分頁' in w and 'offline network failure' in w for w in warnings)
    # Serve altered constants only inside this offline page to exercise the real boot guards.
    for case, overrides in enumerate(({'TEST_SB_KEY':jwt('service_role', REF)}, {'TEST_SB_KEY':jwt('anon','lucizjohiycxdynrkjus')},
                      {'TEST_SB_KEY':'sb_secret_offline'}, {'TEST_SB_KEY':None},
                      {'TEST_SB_URL':'https://other-project.invalid'})):
        visit(f'?env=test&case={case}#login')
        expect(banner).to_be_visible()
        expect(page.locator('#app')).to_contain_text('TEST 公開設定無效')
        assert page.evaluate("typeof window.connection === 'undefined'")
    overrides = {'TEST_SB_KEY':jwt('anon', REF)}
    visit('?env=test#login')
    expect(page.locator('#gbtn')).to_be_visible()
    assert page.evaluate('connection.url') == URL
    overrides.clear()
    visit('#stories')
    expect(main.get_by_role('heading', name='釣友故事')).to_be_visible()
    expect(banner).to_have_count(0)
    assert page.evaluate('connection.auth.storageKey === undefined')
    visit('?missing=1#stories')
    expect(main.get_by_role('heading', name='總覽')).to_be_visible()
    expect(page.locator('[data-tab=stories]')).to_have_count(0)
    assert not errors and not remote_db and not manifests, (errors,remote_db,manifests)
    browser.close()
print('PASS admin TEST mode, story editor, publication, resized JPEG uploads and RPC discovery')
