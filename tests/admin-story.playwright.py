"""Offline admin TEST navigation, story editing and privacy-preserving uploads."""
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
TEST_KEY = 'sb_publishable_offline_fixture_only'
MOCK = """
window.calls=[]; window.uploads=[]; let stories=[];
window.supabase={createClient:(url,key,options)=>{
  window.connection={url,key,auth:{storageKey:options.auth.storageKey}};
  return {
    auth:{getSession:async()=>({data:{session: location.hash==='#login' ? null : {user:{id:'admin-fixture'}}}}),
      signInWithOAuth:async args=>{window.oauth=args;return {}}},
    rpc:async (name,args)=>{
      calls.push([name,args]);
      if(name==='is_admin') return {data:true};
      if(name==='admin_badges') return {data:{}};
      if(name==='community_admin_story_list' && !location.search.includes('missing')) return {data:stories};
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
      createSignedUrls:async paths=>({data:paths.map(path=>({path,signedUrl:'/icon-192.png'}))})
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
    errors, remote_db = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    def route(r):
        url = r.request.url
        if '@supabase/supabase-js' in url:
            return r.fulfill(content_type='application/javascript', body=MOCK)
        if url == origin + '/hkf-env.json':
            if 'no-config' in page.url:
                return r.fulfill(status=404, body='')
            return r.fulfill(json={'env':'test','ref':REF,'url':URL,'anonKey':TEST_KEY})
        if url.startswith(origin + '/'):
            return r.continue_()
        if (urlsplit(url).hostname or '').endswith('.supabase.co'):
            remote_db.append(url)
        return r.abort()
    page.route('**/*', route)
    def visit(query):
        page.goto(origin + '/admin.html' + query)
    visit('?env=test#login')
    banner = page.get_by_text('測試模式：連接測試資料庫', exact=True)
    expect(banner).to_be_visible()
    expect(banner).to_have_css('position', 'fixed')
    page.locator('#gbtn').click()
    assert page.evaluate('oauth.options.redirectTo') == origin + '/admin.html?env=test'
    visit('?env=test&session=1#stories')
    main = page.locator('main')
    expect(main.get_by_role('heading', name='釣友故事')).to_be_visible()
    connection = page.evaluate('connection')
    assert connection['url'] == URL and connection['key'] == TEST_KEY and REF in connection['auth']['storageKey']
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
    for _ in range(5): form.get_by_role('button', name='移除相片').last.click()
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
    main.get_by_role('button', name='編輯').click()
    expect(form.get_by_label('圖說')).to_have_value('<b>x</b>')
    expect(form.get_by_label('答案')).to_have_value('<b>睇潮水</b>')
    form.get_by_label('已取得作者同意使用文字同相片').check()
    click('發佈故事')
    expect(main.get_by_text('已發佈', exact=False)).to_be_visible()
    args = page.evaluate("calls.filter(([name])=>name==='community_admin_story_save').at(-1)[1]")
    assert args['p_id'] == 'story-1'
    assert args['p_story'] == dict(title='<b>海邊</b>', category='難忘魚獲', author_nickname='阿文',
        body='朝早出海\n[相1]\n', pull_quote='潮水', species='黃腳鱲', weight_kg=1.5, public_area='西貢',
        method='手竿', qa=[dict(question='點揀釣點？',answer='<b>睇潮水</b>')], cover_path=uploads[0]['path'],
        photos=[dict(path=uploads[1]['path'],caption='<b>x</b>')], is_featured=True, is_published=True)
    main.get_by_role('button', name='下架').click()
    page.get_by_role('dialog').get_by_role('button', name='下架').click()
    expect(main.get_by_text('草稿', exact=False)).to_be_visible()
    visit('?env=test&missing=1#stories')
    expect(banner).to_be_visible()
    expect(main.get_by_role('heading', name='總覽')).to_be_visible()
    expect(page.locator('[data-tab=stories]')).to_have_count(0)
    visit('?env=test&no-config=1#login')
    expect(banner).to_be_visible()
    expect(page.locator('#app')).to_contain_text('未能載入 TEST 公開設定')
    assert page.evaluate("typeof window.connection === 'undefined'")
    visit('#login')
    expect(page.locator('#gbtn')).to_be_visible()
    expect(banner).to_have_count(0)
    assert page.evaluate('connection.auth.storageKey === undefined')
    assert not errors and not remote_db, (errors,remote_db)
    browser.close()
print('PASS admin TEST mode, story editor, publication, resized JPEG uploads and RPC discovery')
