"""Offline mobile acceptance for community navigation, publishing, interaction and moderation."""
from functools import partial
from io import BytesIO
import re
from PIL import Image
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from ui_glass import luminance, measure_glass_contrast


ROOT = Path(__file__).resolve().parents[1]
P2 = runpy.run_path(str(Path(__file__).with_name('ui-p2.playwright.py')))
SIZE = (390, 844)
CATCH_ID = '91d39097-63b0-4fcd-973b-523ee1bc69cb'
PRIVATE_PLACE = '測試用私人街名'
FIXTURE = r"""({catchId, privatePlace}) => {
  const original = sb.rpc;
  let shared = false;
  let blocked = false;
  let liked = false;
  let deletedOwn = false;
  let deletedElsewhere = false;
  const created = '2026-11-15T00:30:00Z';
  const title = '海邊嘅第一課（測試故事）';
  const safePhoto = '/photos/黃腳鱲.webp';
  const post = {id:'post-fixture', name:'測試釣友', avatar:'🎣', founder_no:7, created_at:created,
    species:'黃腳鱲', weight_kg:0.7257, public_area:'西貢', caption:'收竿前先等到嘅一口。', photo_url:safePhoto};
  const story = {id:'story-fixture', title, category:'新手成長', cover_path:'fixture.jpg', author_nickname:'示範作者（示範內容）',
    published_at:created, is_featured:true, ai_image_notice:'partial', species:'黃腳鱲', weight_kg:0.7257, public_area:'西貢', method:'手竿',
    pull_quote:'最難學嘅，原來係耐心。',
    body:'我第一次揸住支手竿去海邊，等咗成個朝早。直到收竿前，浮波終於沉咗一下。\n[相1]\n[相2]\n[相3]\n[相4]\n[相5]\n[相6]\n[相9]\n內文提到 [相1] 同 <b>魚</b>。',
    photos:[{path:'inside.jpg',caption:'西貢岸邊 · <b>x</b>'}, {path:'../outside.jpg'}, {path:'https://elsewhere.invalid/photo'},
      {path:'unavailable.jpg'}, {path:'insecure.jpg'}, {path:' inside.jpg'}],
    qa:[{question:'第一次落竿，有咩最難？', answer:'要學識等，亦要留意潮水變化。'}]};
  const additionalStories = Array.from({length:99}, (_, index) => {
    const issue = index + 2;
    return {...story, id:'story-' + issue, is_featured:false,
      title: ['等到潮水轉（測試故事）', '收竿之前 ' + 'FishingStory'.repeat(5)][index] || '測試故事 ' + issue,
      category:index === 0 ? '出海經歷' : '釣魚心得',
      published_at:issue <= 3 ? created.replace('Z', `.00000${issue}Z`) :
        new Date(Date.parse(created) + issue * 86400000).toISOString()};
  });
  let comments = ['好收穫！', '示範第二條留言', '示範第三條留言', '示範第四條留言', '示範第一條舊留言'].map((body, index) => ({
    id:'comment-'+index, name:'示範釣友', body, mine:false
  }));
  let storyComments = [];
  window.communityNotificationItems = [
    {id:'demo-like', kind:'like', post_id:'mine', actor_name:'示範釣友', body:null,
      created_at:new Date().toISOString(), read:false},
    {id:'demo-comment', kind:'comment', post_id:'mine', actor_name:'示範釣友',
      body:'好收穫！'.repeat(6), created_at:created, read:false}
  ];
  window.notificationReads = 0;
  window.notificationCountCalls = 0;
  const discussion = (kind, mine = false) => {
    const items = mine ? [] : kind === 'story' ? storyComments : comments;
    return {likes:mine ? 0 : liked ? 4 : 3, liked:!mine && liked, comment_count:items.length, comments:items.slice(0,2)};
  };
  state.catches.push({
    id:catchId, userId:state.user.id, isMine:true, weight:0.7257, species:'黃腳鱲', date:'2026-11-15',
    spot:privatePlace, spotArea:'西貢', latitude:22.2851, longitude:114.2152, photoUrl:safePhoto
  });
  sb.storage = {from: bucket => ({
    createSignedUrls: async paths => {
      if (bucket !== 'community-story-covers' || paths.some(p => !['fixture.jpg','inside.jpg','unavailable.jpg','insecure.jpg'].includes(p)))
        throw Error('Unexpected photo path');
      const urls = {'inside.jpg':'HTTPS://story-fixture.invalid/inside.jpg', 'fixture.jpg':'/assets/lau-fau-shan.webp',
        'insecure.jpg':'http://story-fixture.invalid/insecure.jpg'};
      return {data:paths.map(path => ({path, signedUrl:urls[path] || null}))};
    }
  })};
  let onPostRemoved;
  sb.channel = () => ({
    on(_type, event, callback) { if (event.event === 'post-removed') onPostRemoved = callback; return this; },
    subscribe() { return this; }
  });
  sb.removeChannel = () => { onPostRemoved = undefined; };
  window.communityDeleteElsewhere = () => { deletedElsewhere = true; onPostRemoved(); };
  window.communityWrites = [];
  window.communityShowFixtures = false;
  sb.rpc = async (name, args = {}) => {
    if (name === 'ai_training_consent_get') return {data:[{consent:false, version:'2026-12-12'}]};
    if (name === 'get_leaderboard_contest') return {data:{visible:true,title:'測試釣魚比賽'}};
    if (name === 'get_show_sponsor_recruit') return {data:true};
    if (!name.startsWith('community_')) return original(name, args);
    const items = args.p_kind === 'story' ? storyComments : args.p_id === 'mine' ? [] : comments;
    switch (name) {
      case 'community_feed': {
        const own = shared && !deletedOwn ? [{...post,id:'mine',name:'我',mine:true,
          created_at:new Date().toISOString(),caption:'今日喺西貢釣到黃腳鱲。',discussion:discussion('post', true)}] : [];
        const others = window.communityShowFixtures && !blocked && !deletedElsewhere
          ? [{...post, mine:false, discussion:discussion('post')}] : [];
        if (args.p_mine) return {data:own};
        if (!window.communityPaginated) return {data:[...others, ...own]};
        const page = args.p_before_id ? Number(args.p_before_id.split('-')[1]) + 1 : 0;
        if (page) window.communityOlderCursors.push(args.p_before_id);
        if (page === 1 && window.communityHoldOlderPage) {
          await new Promise(resolve => { window.releaseCommunityOlderPage = resolve; });
        }
        if (page === window.communityPaginated) return {data:own};
        return {data:[...others.map(item => page ? {...item, id:`extra-${page}-0`} : item),
          ...Array.from({length:19}, (_, index) => ({
          ...others[0], id:`extra-${page}-${index + 1}`, can_delete:true
        }))]};
      }
      case 'community_visible_posts': return {data:args.p_ids.filter(id => id !== post.id || (!blocked && !deletedElsewhere))};
      case 'community_story_list':
        if (window.communityStoryListRows) return {data:window.communityStoryListRows};
        if (window.communityStoryWithGap) return {data:[
          {...story, issue_no:1}, {...additionalStories[1], issue_no:3}
        ]};
        // Older story-list RPCs omit issue_no.
        if (window.communityStoryDateCases) return {data:[
          {...additionalStories[0], published_at:null},
          {...additionalStories[1], published_at:'2026-15-99T00:30:00.123Z'},
          {...additionalStories[2], published_at:created},
          {...additionalStories[3], published_at:created},
          {...additionalStories[4], published_at:'2026-11-14T00:30:00Z'}
        ]};
        return {data:window.communityShowFixtures ? [
          story, ...additionalStories.slice(0, (window.communityStoryCount ?? 3) - 1).reverse()
        ] : []};
      case 'community_story': return {data:{...story,...window.storyOverrides,discussion:discussion('story')}};
      case 'community_shared_catches': return {data:shared ? [catchId] : []};
      case 'community_comments_page': return {data:items.slice(args.p_offset || 0, (args.p_offset || 0) + 30)};
      case 'community_discussion': return {data:discussion(args.p_kind, args.p_id === 'mine')};
      case 'community_notification_count':
        notificationCountCalls++;
        return window.communityNotificationsEnabled ? {data:notificationReads ? 0 : 3} : {error:{code:'PGRST202'}};
      case 'community_notifications': return {data:window.communityNotificationItems};
      case 'community_notifications_read':
        notificationReads++;
        return {data:null};
    }
    communityWrites.push([name,args]);
    if (name === 'community_publish') {
      if (args.p_caption === '過濾測試') return {error:{message:'COMMUNITY_BANNED_TEXT'}};
      if (shared) throw Error('Duplicate client publication');
      shared = true;
      deletedOwn = false;
      return {data:!window.communityAlreadyPublished};
    }
    if (name === 'community_set_like') liked = args.p_liked;
    if (name === 'community_add_comment') {
      if (args.p_body === '過濾測試') return {error:{message:'COMMUNITY_BANNED_TEXT'}};
      items.unshift({id:'own-comment',name:'我',body:args.p_body,mine:true});
    }
    if (name === 'community_moderate') {
      if (args.p_action === 'block') blocked = true;
      if (args.p_action === 'delete' && args.p_kind === 'post') {
        deletedOwn = true;
        shared = false;
      }
      if (args.p_action === 'delete' && args.p_kind === 'comment') {
        if (comments.some(item => item.id === args.p_id)) comments = comments.filter(item => item.id !== args.p_id);
        else storyComments = storyComments.filter(item => item.id !== args.p_id);
      }
    }
    return {data:null};
  };
}"""

ADMIN_SDK = r"""
let data = {
  reports:[{id:'report', kind:'comment', target_id:'comment', content:'測試檢舉', reason:'offensive', created_at:'2026-11-15T08:00:00Z'}],
  posts:[{id:'post', species:'黃腳鱲', public_area:'西貢', created_at:'2026-11-15T08:00:00Z'}],
  stories:[]
};
window.adminCommunityWrites = [];
window.supabase = {createClient: () => ({
  auth:{getSession:async () => ({data:{session:{user:{id:'admin-fixture'}}}})},
  storage:{from:bucket => ({
    upload:async (path, file) => {adminCommunityWrites.push(['cover',bucket,file.type]);return {data:{path}};},
    createSignedUrls:async paths => ({data:paths.map(path => ({path,signedUrl:'/assets/lau-fau-shan.webp'}))})
  })},
  rpc:async (name,args) => {
    if (name === 'is_admin') return {data:true};
    if (name === 'community_admin_page') return {data:structuredClone(data)};
    if (name === 'community_comments_page') return {data:[{id:'comment',name:'測試回覆者',body:'測試留言'}]};
    if (name.startsWith('community_')) adminCommunityWrites.push([name,args]);
    if (name === 'community_moderate') {
      if (args.p_action === 'dismiss') data.reports = [];
      if (args.p_action === 'delete' && args.p_kind === 'post') data.posts = [];
    }
    if (name === 'community_admin_story_save') data.stories = [{...args.p_story,id:'story'}];
    if (name === 'community_admin_unpublish') data.stories[0].is_published = false;
    return {data:{}};
  }
})};
"""


def screenshot(page, name, target=None):
    if folder := os.getenv('COMMUNITY_SHOTS'):
        path = Path(folder)
        path.mkdir(parents=True, exist_ok=True)
        polish = name.startswith('polish-')
        if not polish:
            expect(page.locator('#toast.show')).to_have_count(0)
        if target:
            target.evaluate("element => element.scrollIntoView({block:'center', behavior:'instant'})")
        else:
            page.evaluate("window.scrollTo(0, 0); document.getElementById('main').scrollTop = 0")
        page.screenshot(path=path / f'{name}-390x844.png', animations='disabled', scale='css',
                        style='#toast { visibility: hidden; }' if polish else None)


def batch4_shot(page, name, target=None):
    if folder := os.getenv('BATCH4_SHOTS'):
        expect(page.locator('#toast.show')).to_have_count(0)
        if target:
            target.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
        else:
            page.evaluate("window.scrollTo(0, 0); document.getElementById('main').scrollTop = 0")
        page.screenshot(path=Path(folder) / f'p4-{name}.png', animations='disabled', scale='css')


def batch5_shot(page, name, target=None):
    if folder := os.getenv('BATCH5_SHOTS'):
        expect(page.locator('#toast.show')).to_have_count(0)
        if target:
            target.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
        else:
            page.evaluate("window.scrollTo(0, 0); document.getElementById('main').scrollTop = 0")
        page.screenshot(path=Path(folder) / f'p5-{name}.png', animations='disabled', scale='css')


def round5_shot(page, name):
    if folder := os.getenv('COMMUNITY_ROUND5_SCREENSHOTS'):
        directory = Path(folder)
        directory.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=directory / f'{name}.png', animations='disabled', scale='css')


def round6_shot(page, name):
    if folder := os.getenv('COMMUNITY_ROUND6_SCREENSHOTS'):
        directory = Path(folder)
        directory.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=directory / f'{name}.png', animations='disabled', scale='css')


def round7_shot(page, name):
    if folder := os.getenv('COMMUNITY_ROUND7_SCREENSHOTS'):
        directory = Path(folder)
        directory.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=directory / f'{name}.png', animations='disabled', scale='css')


BACKGROUND_SCROLL = "[window.scrollY, document.getElementById('main').scrollTop]"


def check_bottom_sheet(page, sheet):
    expect(sheet).to_be_visible()
    sheet.evaluate("el => Promise.all(el.getAnimations().map(animation => animation.finished))")
    box = sheet.bounding_box()
    height = page.viewport_size['height']
    assert abs(box['y'] + box['height'] - height) < 2
    assert abs(box['height'] - height * .75) < 2
    assert sheet.evaluate("""el => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = getComputedStyle(el).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[3] === 255;
    }""")
    expect(sheet.get_by_role('heading')).to_have_css('outline-style', 'none')
    expect(sheet).to_be_focused()
    expect(sheet).to_have_css('outline-style', 'none')
    expect(sheet).to_have_css('box-shadow', 'none')
    expect(sheet.get_by_role('heading')).not_to_be_focused()
    expect(sheet.get_by_role('button', name='關閉')).not_to_be_focused()
    expect(page.locator('body')).to_have_css('position', 'fixed')
    locked_scroll = page.evaluate(BACKGROUND_SCROLL)
    page.mouse.move(20, 50)
    page.mouse.wheel(0, 400)
    page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    assert page.evaluate(BACKGROUND_SCROLL) == locked_scroll
    return box


def configure_app(page):
    page.route('https://story-fixture.invalid/inside.jpg', lambda route: route.fulfill(
        path=ROOT / 'assets/lau-fau-shan.webp', content_type='image/webp'))
    page.route('https://unpkg.com/**', lambda route: route.abort())
    # The generated bundle uses environment-scoped preferences and native flags.
    if web_dir := os.getenv('COMMUNITY_APP_ROOT'):
        manifest = Path(web_dir) / 'hkf-env.json'
        if manifest.exists():
            previous = os.environ.get('APPV218_ROOT')
            os.environ['APPV218_ROOT'] = web_dir
            try:
                ios = runpy.run_path(str(Path(__file__).with_name('app-v218-post-trip.playwright.py')))
                ios['configure_ios'](page)
            finally:
                if previous is None:
                    os.environ.pop('APPV218_ROOT', None)
                else:
                    os.environ['APPV218_ROOT'] = previous


def compose(field, text):
    field.evaluate("""(el, text) => {
      el.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true}));
      el.value += text;
      el.dispatchEvent(new InputEvent('input', {bubbles: true, isComposing: true, data: text}));
      if (!el.value.endsWith(text)) throw Error('Composition was truncated before it ended');
      el.dispatchEvent(new CompositionEvent('compositionend', {bubbles: true, data: text}));
    }""", text)


def app_flow(browser, origin):
    page, check = P2['make_page'](browser, origin, SIZE, configure=configure_app)
    home = P2['active_view'](page, 'home')
    nav = page.locator('#bottom-nav')
    nav_labels = nav.locator('.nav-label')
    expect(nav_labels).to_have_text(['首頁', '釣點', '記錄', '釣港圈', '我的'])
    expect(nav.locator('button').nth(2)).to_have_class('nav-item ui-nav-primary')
    expect(home.locator('.ui-entry-tile')).to_have_text(['釣港圈', '我的行程', '我的統計', '漁具店・船家'])
    page.evaluate(FIXTURE, {'catchId': CATCH_ID, 'privatePlace': PRIVATE_PLACE})
    home.get_by_role('button', name='釣港圈', exact=True).click()
    community = P2['active_view'](page, 'community')
    tabs = community.get_by_role('group', name='釣港圈分頁')
    expect(tabs.get_by_role('button')).to_have_text(['動態', '釣友故事', '排行榜'])
    expect(tabs.get_by_role('button', name='動態')).to_have_attribute('aria-pressed', 'true')
    expect(community.get_by_text('暫時未有動態')).to_be_visible()
    tabs.get_by_role('button', name='釣友故事').click()
    expect(community.get_by_text('釣友故事即將推出')).to_be_visible()
    bell = page.locator('#header').get_by_role('button', name='通知', exact=True)
    page.wait_for_function('notificationCountCalls === 2')
    expect(bell).to_have_count(0)
    expect(page.locator('#toast.show')).to_have_count(0)
    def header_geometry():
        return (page.locator('#header').bounding_box()['height'], tabs.bounding_box()['y'])
    stories_header = header_geometry()
    nav.get_by_role('button', name='釣港圈').click()
    expect(community.get_by_text('暫時未有動態')).to_be_visible()
    assert header_geometry() == stories_header
    scope = community.get_by_role('group', name='動態篩選')
    all_posts = scope.get_by_role('button', name='全部')
    my_posts = scope.get_by_role('button', name='我的')
    expect(all_posts).to_have_attribute('aria-pressed', 'true')
    all_box, my_box = all_posts.bounding_box(), my_posts.bounding_box()
    assert abs(all_box['width'] - my_box['width']) < 0.02
    expected_width = scope.evaluate('el => (el.clientWidth - 2 * parseFloat(getComputedStyle(el).columnGap)) / 3')
    assert abs(all_box['width'] - expected_width) < 0.35
    assert all_box['height'] >= 44 and my_box['height'] >= 44
    my_posts.click()
    expect(my_posts).to_have_attribute('aria-pressed', 'true')
    expect(community.get_by_text('你仲未發過貼文')).to_be_visible()
    all_posts.click()
    expect(community.get_by_text('暫時未有動態')).to_be_visible()
    screenshot(page, '01-feed-empty')

    page.evaluate('communityShowFixtures = true')
    tabs.get_by_role('button', name='排行榜').click()
    expect(community.locator('.lb-tabs')).to_be_visible()
    expect(community.locator('.lb-period-row')).to_be_visible()
    expect(community.get_by_role('heading', name='測試釣魚比賽')).to_be_visible()
    expect(community.get_by_role('heading', name='招募贊助商')).to_be_visible()
    expect(nav.get_by_role('button', name='釣港圈')).to_have_attribute('aria-current', 'page')
    assert header_geometry() == stories_header
    rules = community.get_by_role('button', name='ⓘ 上榜條件', exact=True)
    segment, target = tabs.bounding_box(), rules.bounding_box()
    assert target['x'] == segment['x'] and target['y'] >= segment['y'] + segment['height']
    assert min(target['width'], target['height']) >= 44
    batch4_shot(page, 'rank')
    page.evaluate("document.documentElement.classList.remove('ui-glass-strong')")
    tabs.get_by_role('button', name='排行榜').focus()
    page.keyboard.press('Tab')
    expect(rules).to_be_focused()
    expect(rules).to_have_css('outline-style','solid')
    outline = rules.evaluate('el=>getComputedStyle(el).outlineColor')
    ring = luminance(tuple(map(int,re.findall(r'\d+', outline))))
    box = rules.bounding_box()
    bg = Image.open(BytesIO(page.screenshot())).convert('RGB')
    next_to_ring = bg.getpixel((round(box['x'] + box['width'] + 5), round(box['y'] + box['height']/2)))
    background = luminance(next_to_ring)
    assert (max(ring, background) + .05) / (min(ring, background) + .05) >= 3
    page.evaluate("document.documentElement.classList.add('ui-glass-strong')")
    rules.click()
    expect(page.locator('#lb-rules-modal')).to_be_visible()
    page.locator('#lb-rules-modal').get_by_role('button', name='關閉').click()
    expect(community.locator('#view-leaderboard')).to_have_css('background-color', 'rgba(0, 0, 0, 0)')
    screenshot(page, '02-leaderboard')
    empty_leaderboard = community.get_by_text('暫無排行榜數據', exact=False).last
    expect(empty_leaderboard).to_be_visible()
    if os.getenv('COMMUNITY_SHOTS'):
        empty_leaderboard.scroll_into_view_if_needed()
    screenshot(page, '11-leaderboard-empty', empty_leaderboard)
    empty_leaderboard.scroll_into_view_if_needed()
    assert measure_glass_contrast(page, '#view-leaderboard .empty-text')[0] >= 4.5
    tabs.get_by_role('button', name='動態').click()
    post = community.locator('.com-post')
    expect(post).to_contain_text('創始釣友 #7')
    expect(post).to_contain_text('3 小時前')
    expect(post.locator('.com-related-catch > div')).to_have_text(['魚種：黃腳鱲', '重量：1.2 斤'])
    expect(post.locator('.com-meta')).to_have_text('3 小時前 · 西貢')
    expect(post.locator('.com-post-copy > strong')).to_have_count(0)
    expect(post.get_by_role('img', name='黃腳鱲')).to_be_visible()
    expect(post.locator('.com-comments li')).to_have_count(2)
    screenshot(page, '03-feed')
    expect(post).to_contain_text('示範釣友：好收穫！')
    expect(post.get_by_role('textbox')).to_have_count(0)
    all_comments = post.get_by_role('button', name='睇全部 5 條留言')
    all_comments.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
    round5_shot(page, '01-comments-limit')
    scroll_before_comments = page.evaluate(BACKGROUND_SCROLL)
    assert any(scroll_before_comments)
    all_comments.click()
    comments_view = page.get_by_role('dialog', name='留言', exact=True)
    expect(comments_view.locator('.com-comments li')).to_have_count(5)
    expect(comments_view.get_by_role('button', name='睇全部 5 條留言')).to_have_count(0)
    expect(comments_view.get_by_role('textbox')).to_be_visible()
    round5_shot(page, '02-comments-view')
    sheet_box = check_bottom_sheet(page, comments_view)
    field_box = comments_view.get_by_role('textbox').bounding_box()
    assert field_box['y'] > sheet_box['y'] + sheet_box['height'] * .75
    assert field_box['y'] + field_box['height'] < sheet_box['y'] + sheet_box['height']
    round6_shot(page, '01-comments-sheet')
    page.mouse.click(20, 50)
    expect(comments_view).to_be_hidden()
    assert page.evaluate(BACKGROUND_SCROLL) == scroll_before_comments
    all_comments.click()
    expect(comments_view).to_be_visible()
    page.keyboard.press('Escape')
    expect(comments_view).to_be_hidden()
    expect(page.locator('body')).not_to_have_css('position', 'fixed')
    assert page.evaluate(BACKGROUND_SCROLL) == scroll_before_comments
    expect(post.locator('.com-comments li')).to_have_count(2)
    post.get_by_role('button', name='讚好 3').click()
    expect(post.get_by_role('button', name='讚好 4')).to_have_attribute('aria-pressed', 'true')
    post.get_by_role('button', name='留言 5').click()
    expect(comments_view.locator('.com-comments li')).to_have_count(5)
    field = comments_view.get_by_role('textbox', name='留言（最多 50 字）')
    expect(field).to_be_visible()
    expect(field).to_have_css('color', 'rgb(16, 47, 64)')
    assert field.evaluate("(el) => getComputedStyle(el, '::placeholder').color") == 'rgb(64, 87, 102)'
    count = comments_view.locator('.com-count')
    expect(count).to_have_text('0/50')
    field.fill('今日喺西貢釣到魚')
    expect(count).to_have_text('8/50')
    screenshot(page, '09-feed-comment-typed', field)
    field.fill('魚' * 49)
    compose(field, '🐟魚')
    expect(field).to_have_value('魚' * 49 + '🐟')
    expect(count).to_have_text('50/50')
    expect(count).to_have_class('com-count com-at-limit')
    toast = page.locator('#toast.show')
    expect(toast).to_have_text('已達 50 字上限')
    toast_timer = toast.evaluate('el => el._timer')
    field.press('Home')
    field.press('X')
    expect(field).to_have_value('魚' * 49 + '🐟')
    assert toast.evaluate('el => el._timer') == toast_timer
    screenshot(page, '10-comment-too-long', field)
    assert page.evaluate("communityWrites.filter(([name]) => name === 'community_add_comment').length") == 0
    field.fill('過濾測試')
    comments_view.get_by_role('button', name='送出').click()
    expect(comments_view.get_by_role('alert')).to_contain_text('唔適合公開')
    field.fill('🐟' * 50)
    comments_view.get_by_role('button', name='送出').click()
    own_comment = comments_view.locator('.com-comments li').filter(has_text='🐟' * 50)
    expect(own_comment).to_be_visible()
    expect(count).to_have_text('0/50')
    comments_view.get_by_role('button', name='關閉').click()
    expect(post.get_by_role('button', name='留言 6')).to_be_visible()
    expect(post.locator('.com-comments li')).to_have_count(2)
    expect(post).to_contain_text('🐟' * 50)
    post.get_by_role('button', name='留言 6').click()
    own_comment.get_by_label('留言選單').click()
    page.once('dialog', lambda confirmation: confirmation.accept())
    own_comment.get_by_role('button', name='刪除').click()
    expect(own_comment).to_have_count(0)
    expect(comments_view.locator('#toast.show')).to_have_text('已刪除')
    page.mouse.click(2, 2)
    expect(comments_view).to_be_hidden()
    expect(post.get_by_role('button', name='留言 5')).to_be_visible()
    post.get_by_label('動態選單').click()
    expect(post.get_by_role('button', name='封鎖此用戶')).to_be_visible()
    post.locator('.com-byline .com-menu > div').evaluate(
        "el => el.scrollIntoView({block:'center', behavior:'instant'})"
    )
    contrast = measure_glass_contrast(page, '.com-post .com-byline .com-menu[open] button')
    assert contrast[0] >= 4.5, contrast
    screenshot(page, '08-post-menu', post.locator('.com-byline .com-menu > div'))
    post.get_by_role('button', name='檢舉').click()
    report = page.get_by_role('dialog', name='檢舉內容')
    report.get_by_label('檢舉原因').select_option('offensive')
    report.get_by_role('button', name='送出檢舉').click()
    expect(report).to_be_hidden()

    tabs.get_by_role('button', name='釣友故事').click()
    heading = community.get_by_role('heading', name='一百個釣友的故事')
    expect(heading).to_be_visible()
    expect(community.get_by_text('100 個故事，已出', exact=False)).to_have_count(0)
    categories = community.get_by_role('group', name='故事分類')
    cards = community.locator('.com-story-card')
    featured = community.locator('.com-featured .com-story-issue')
    expect(cards).to_have_count(3)
    expect(categories).to_have_count(0)
    expect(featured).to_have_text('第一期')
    expect(community.locator('.com-stories .com-story-issue')).to_have_text(['第三期', '第二期'])
    long_card = cards.filter(has_text='FishingStory' * 5)
    issue = long_card.locator('.com-story-issue')
    expect(issue).to_be_visible()
    card_box, issue_box = long_card.bounding_box(), issue.bounding_box()
    for position, size in (('x', 'width'), ('y', 'height')):
        assert card_box[position] <= issue_box[position]
        assert issue_box[position] + issue_box[size] <= card_box[position] + card_box[size]
    for card in cards.all():
        expect(card).not_to_contain_text('本週精選')
        expect(card.locator('.com-story-copy > .com-meta:not(.com-story-issue)')).to_have_text('投稿者：示範作者（示範內容）')
        assert card.locator('.com-story-issue').evaluate('''issue => {
          const tag = document.createElement('li');
          const tags = document.createElement('ul');
          tags.className = 'com-post-tags';
          tags.append(tag);
          issue.parentElement.append(tags);
          const issueStyle = getComputedStyle(issue);
          const authorStyle = getComputedStyle(issue.previousElementSibling);
          const matches = issueStyle.color === getComputedStyle(tag).color &&
            parseFloat(issueStyle.fontSize) > parseFloat(authorStyle.fontSize) && issueStyle.fontWeight === '700';
          tags.remove();
          return matches;
        }''')
    cards.first.scroll_into_view_if_needed()
    round5_shot(page, '03-story-card')
    screenshot(page, '04-stories')
    community.get_by_role('button', name='海邊嘅第一課（測試故事）', exact=False).click()
    story = community.locator('.com-article')
    expect(story.get_by_role('heading', name='這次釣魚資料')).to_be_visible()
    expect(story.locator('.com-article-copy > p.com-meta')).to_contain_text('投稿者：示範作者（示範內容）')
    expect(story.locator('.com-facts dt')).to_have_text(['魚種', '重量', '地區', '釣法'])
    expect(story.locator('.com-facts dd')).to_have_text(['黃腳鱲', '1.2 斤', '西貢', '手竿'])
    expect(story).not_to_contain_text('閱讀')
    expect(story.get_by_text('第一次落竿，有咩最難？')).to_be_visible()
    font = story.get_by_role('button', name='字體 A', exact=False)
    notice = story.locator('.com-ai-notice')
    expect(notice).to_be_visible()
    expect(notice).to_have_text('作者提供照片不足，部分以AI圖片還原場景')
    assert notice.evaluate('el => el.children.length === 0')
    cover_img = story.locator('> img.com-photo')
    story_heading = story.get_by_role('heading', level=1)
    prose = story.locator('.com-story-body')
    quote = story.locator('blockquote')
    category_meta = story.locator('.com-article-row p')
    author_meta = story.locator('.com-article-copy > p.com-meta')
    qa_question = story.locator('.com-qa dt')
    qa_answer = story.locator('.com-qa dd')
    expect(qa_question).to_have_css('color', 'rgb(255, 209, 102)')
    expect(qa_answer).to_have_css('color', 'rgb(255, 255, 255)')
    page.evaluate("document.documentElement.classList.remove('ui-glass-strong')")
    expect(qa_question).to_have_css('color', 'rgb(163, 63, 25)')
    page.evaluate("document.documentElement.classList.add('ui-glass-strong')")
    announcement = story.locator('.hkf-text-size-status[aria-live="polite"]')
    def font_px(element):
        return element.evaluate('element => parseFloat(getComputedStyle(element).fontSize)')
    cover_box = cover_img.bounding_box()
    notice_box = notice.bounding_box()
    category = category_meta.bounding_box()
    control = font.bounding_box()
    heading_box = story_heading.bounding_box()
    row_box = story.locator('.com-article-row').bounding_box()
    assert cover_box['y'] + cover_box['height'] <= notice_box['y']
    assert notice_box['y'] + notice_box['height'] <= row_box['y']
    assert abs(category['y'] + category['height']/2 - control['y'] - control['height']/2) < 1
    assert control['x'] > category['x'] + category['width']
    assert abs((row_box['x'] + row_box['width']) - (control['x'] + control['width'])) < 1
    assert min(control['width'], control['height']) >= 44
    assert control['y'] + control['height'] <= heading_box['y']
    for label in story.locator('.com-demo, .com-facts-title, .com-facts dt').all():
        expect(label).to_have_css('color', qa_question.evaluate('el => getComputedStyle(el).color'))
    expect(story.locator('.com-demo')).to_have_text('（示範內容）')
    photo = prose.locator('figure img')
    expect(photo).to_have_count(1)
    expect(photo).to_have_attribute('loading', 'lazy')
    expect(prose.locator('figcaption')).to_have_text('西貢岸邊 · <b>x</b>')
    expect(prose.locator('b')).to_have_count(0)
    expect(prose).to_contain_text('內文提到 [相1] 同 <b>魚</b>。')
    for n in (2, 3, 4, 5, 6, 9):
        expect(prose).not_to_contain_text(f'[相{n}]')
    assert photo.bounding_box()['width'] == prose.bounding_box()['width']
    assert photo.evaluate("el => parseFloat(getComputedStyle(el).borderRadius)") > 0
    batch4_shot(page, 'story-top')
    batch5_shot(page, 'story-top')
    photo.scroll_into_view_if_needed()
    photo.evaluate('el => el.decode()')
    batch4_shot(page, 'story-photo', prose.locator('figure'))
    photo.click()
    viewer = page.get_by_role('dialog', name='故事相片')
    expect(viewer.locator('img')).to_have_attribute('src', re.compile('https://story-fixture.invalid/inside.jpg', re.I))
    viewer.get_by_role('button', name='關閉').click()
    expect(prose.locator('figure button')).to_be_focused()
    normal_notice = font_px(notice)
    normal_category = font_px(category_meta)
    normal_author = font_px(author_meta)
    normal_quote = font_px(quote)
    normal_prose = font_px(prose)
    normal_caption = font_px(prose.locator('figcaption'))
    normal_qa = font_px(qa_answer)
    heading_size = font_px(story_heading)
    expect(font).to_contain_text('標準')
    for level, scale in [('大', 1.15), ('特大', 1.30)]:
        font.click()
        expect(font).to_contain_text(level)
        expect(announcement).to_have_text('目前字體：' + level)
        assert abs(font_px(notice) - normal_notice * scale) < 0.05
        assert abs(font_px(category_meta) - normal_category * scale) < 0.05
        assert abs(font_px(author_meta) - normal_author * scale) < 0.05
        assert abs(font_px(quote) - normal_quote * scale) < 0.05
        assert abs(font_px(prose) - normal_prose * scale) < 0.05
        assert abs(font_px(qa_answer) - normal_qa * scale) < 0.05
        assert abs(font_px(prose.locator('figcaption')) - normal_caption * scale) < 0.05
        assert font_px(story_heading) == heading_size
        btn_box = font.bounding_box()
        assert min(btn_box['width'], btn_box['height']) >= 44
    batch5_shot(page, 'story-large', quote)
    page.set_viewport_size({'width':360,'height':740})
    row = story.locator('.com-article-row')
    expect(row).to_have_css('flex-wrap','wrap')
    left, right = row.locator('p').bounding_box(), font.bounding_box()
    assert left['x'] >= 0 and right['x'] + right['width'] <= 360
    assert left['x'] + left['width'] <= right['x'] or left['y'] + left['height'] <= right['y']
    assert row.evaluate('el=>el.scrollWidth <= el.clientWidth')
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate("(window.HKF?.local || localStorage).getItem('hkf-text-size')") == '130%'
    screenshot(page, 'polish-font-story', font)
    screenshot(page, '05-story')
    screenshot(page, '07-story-details', story.locator('.com-facts'))
    expect(story.get_by_role('textbox')).to_have_css('color', 'rgb(16, 47, 64)')
    story.get_by_role('textbox').fill('期待下一篇')
    expect(story.locator('.com-count')).to_have_text('5/50')
    screenshot(page, '12-story-comment-typed', story.get_by_role('textbox'))
    story.get_by_role('button', name='送出').click()
    expect(story.get_by_text('期待下一篇')).to_be_visible()
    page.get_by_role('button', name='返回釣友故事').click()
    cards.first.click()
    expect(font).to_contain_text('特大')
    page.get_by_role('button', name='返回釣友故事').click()
    page.evaluate("(window.HKF?.local || localStorage).removeItem('hkf-text-size')")
    cards.first.click()
    expect(font).to_contain_text('標準')
    assert font_px(prose) == normal_prose
    page.get_by_role('button', name='返回釣友故事').click()
    expect(featured).to_have_text('第一期')
    page.evaluate(r"window.storyOverrides={ai_image_notice:'full', title:'好長好長嘅海邊故事標題測試唔好同字體按鈕重疊嘅換行排版'}")
    cards.first.click()
    expect(notice).to_be_visible()
    expect(notice).to_have_text('作者沒有提供照片，以AI圖片還原場景')
    assert font.bounding_box()['y'] + font.bounding_box()['height'] <= story_heading.bounding_box()['y']
    page.get_by_role('button', name='返回釣友故事').click()
    page.evaluate("window.storyOverrides={ai_image_notice:null}")
    cards.first.click()
    expect(notice).to_have_count(0)
    page.get_by_role('button', name='返回釣友故事').click()
    page.evaluate("window.storyOverrides={ai_image_notice:'<img src=x>'}")
    cards.first.click()
    expect(notice).to_have_count(0)
    page.get_by_role('button', name='返回釣友故事').click()
    page.evaluate(r"window.storyOverrides={cover_path:'bad\x7f.jpg',title:null,body:null,ai_image_notice:null}")
    cards.first.click()
    expect(story).to_be_visible()
    expect(story_heading).to_be_empty()
    expect(prose).to_have_text('')
    expect(story.locator('img.com-photo')).to_have_count(0)
    page.evaluate('delete window.storyOverrides')
    page.get_by_role('button', name='返回釣友故事').click()

    def load_stories(count):
        page.evaluate('count => window.communityStoryCount = count', count)
        tabs.get_by_role('button', name='動態', exact=True).click()
        tabs.get_by_role('button', name='釣友故事').click()
        expect(cards).to_have_count(count)

    page.evaluate('''() => {
      window.communityStoryListRows = [true, false].map((featured, index) => ({
        id: 'demo-story-' + index,
        title: featured ? '示範故事：海邊嘅一日' : '示範故事：第一次出海',
        category: '難忘魚獲', cover_path: 'fixture.jpg', author_nickname: '示範作者',
        published_at: featured ? '2026-12-06 01:48:38.42+00' : '2026-12-05 01:48:38.42+00',
        is_featured: featured, issue_no: 2 - index
      }));
    }''')
    load_stories(2)
    for strong in (False, True):
        page.evaluate("(strong) => document.documentElement.classList.toggle('ui-glass-strong', strong)", strong)
        for card, issue in [(community.locator('.com-featured'), '第二期'),
                            (community.locator('.com-stories .com-story-card'), '第一期')]:
            expect(card.locator('img.com-story-cover')).to_be_visible()
            expect(card).not_to_contain_text(re.compile('本週精選|難忘魚獲'))
            expect(card.locator('.com-story-copy > .com-meta:not(.com-story-issue)')).to_have_text('投稿者：示範作者')
            label = card.locator('.com-story-issue')
            expect(label).to_have_text(issue)
            assert label.evaluate('''label => {
              const tag = document.createElement('ul');
              tag.className = 'com-post-tags';
              const hashtag = tag.appendChild(document.createElement('li'));
              label.parentElement.append(tag);
              const style = getComputedStyle(label);
              const matches = style.color === getComputedStyle(hashtag).color &&
                parseFloat(style.fontSize) > parseFloat(getComputedStyle(label.previousElementSibling).fontSize);
              tag.remove();
              return matches;
            }''')
    round6_shot(page, '09-story-cards')
    page.evaluate('delete window.communityStoryListRows')

    page.evaluate('window.communityStoryWithGap = true')
    load_stories(2)
    expect(featured).to_have_text('第一期')
    expect(cards.locator('.com-story-issue')).to_have_text(['第一期', '第三期'])

    page.evaluate('window.communityStoryWithGap = false')
    load_stories(9)
    expect(categories).to_have_count(0)
    title_box = heading.bounding_box()
    title_gap = cards.first.bounding_box()['y'] - title_box['y'] - title_box['height']
    load_stories(10)
    chips = categories.get_by_role('button')
    expect(chips).to_have_text(['難忘魚獲', '出海經歷', '新手成長', '釣魚心得'])
    title_box = heading.bounding_box()
    assert title_gap > 0
    assert abs(categories.bounding_box()['y'] - title_box['y'] - title_box['height'] - title_gap) <= 1
    assert len(set(chips.evaluate_all('nodes => nodes.map(node => node.getBoundingClientRect().top)'))) == 1
    chips.first.click()
    expect(community.get_by_text('呢個分類暫時未有故事')).to_be_visible()
    expect(chips).to_have_count(4)
    chips.nth(1).click()
    expect(cards).to_have_count(1)
    expect(cards.locator('.com-story-issue')).to_have_text('第二期')
    chips.nth(2).click()
    expect(featured).to_have_text('第一期')

    load_stories(100)
    for issue, numeral in [(10, '十'), (11, '十一'), (20, '二十'), (21, '二十一'), (100, '一百')]:
        expect(community.locator(f'.com-story-card[data-id="story-{issue}"] .com-story-issue')).to_have_text(f'第{numeral}期')

    page.evaluate('window.communityStoryDateCases = true')
    load_stories(5)
    expect(community.locator('.com-story-issue')).to_have_text(['第五期', '第四期', '第三期', '第二期', '第一期'])

    nav.get_by_role('button', name='我的', exact=True).click()
    my = P2['active_view'](page, 'my')
    my.get_by_role('button', name='魚種圖鑑', exact=True).click()
    expect(my.locator('.my-sub-tab.active')).to_have_text('魚種圖鑑')
    my.get_by_role('button', name='魚獲記錄', exact=True).click()
    my.locator('#my-all-records .collapsible-header').click()
    share = my.locator(f'#my-all-records [data-com-share="{CATCH_ID}"]')
    expect(share.locator('..').get_by_role('button', name='分享', exact=True)).to_be_visible()
    page.evaluate("""() => {
      const viewport = Object.assign(new EventTarget(), {height: innerHeight, offsetTop: 0});
      Object.defineProperty(window, 'visualViewport', {configurable: true, value: viewport});
    }""")
    share.click()
    preview = page.get_by_role('dialog', name='分享到釣港圈')
    expect(preview.get_by_text('黃腳鱲 · 1.2 斤 · 西貢')).to_be_visible()
    for private in [PRIVATE_PLACE, '22.2851', '114.2152']:
        expect(preview).not_to_contain_text(private)
    photo = preview.get_by_role('img', name='黃腳鱲')
    expect(photo).to_be_visible()
    caption = preview.get_by_role('textbox')
    publish = preview.get_by_role('button', name='發佈')
    count = preview.locator('.com-count')
    expect(count).to_have_text('0/50')
    assert photo.bounding_box()['height'] > 96
    screenshot(page, '06-share-preview')
    caption.focus()
    expect(photo).to_have_css('height', '80px')
    expect(photo).to_have_css('object-fit', 'cover')
    page.evaluate("""() => {
      visualViewport.height = 300;
      visualViewport.offsetTop = 100;
      visualViewport.dispatchEvent(new Event('resize'));
      visualViewport.offsetTop = 140;
      visualViewport.dispatchEvent(new Event('scroll'));
    }""")
    for element in (preview, photo, caption, publish):
        box = element.bounding_box()
        assert box and 140 <= box['y'] < box['y'] + box['height'] <= 440, box
    assert photo.bounding_box()['y'] < caption.bounding_box()['y']
    page.context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=origin)
    page.evaluate('text => navigator.clipboard.writeText(text)', '魚' * 49 + '🐟魚')
    caption.press('Control+v')
    expect(caption).to_have_value('魚' * 49 + '🐟')
    expect(count).to_have_text('50/50')
    expect(count).to_have_class('com-count com-at-limit')
    expect(preview.locator('#toast.show')).to_have_text('已達 50 字上限')
    caption.blur()
    expect(photo).to_have_css('height', '80px')
    page.evaluate("""() => {
      visualViewport.height = 190;
      visualViewport.dispatchEvent(new Event('resize'));
    }""")
    assert preview.locator('.com-dialog-body').evaluate('el => el.scrollHeight > el.clientHeight')
    assert publish.bounding_box()['y'] + publish.bounding_box()['height'] <= 330
    page.evaluate("""() => {
      visualViewport.height = innerHeight;
      visualViewport.offsetTop = 0;
      visualViewport.dispatchEvent(new Event('resize'));
    }""")
    assert photo.bounding_box()['height'] > 96
    assert page.evaluate("communityWrites.filter(([name]) => name === 'community_publish').length") == 0
    caption.fill('過濾測試')
    publish.click()
    expect(preview.get_by_role('alert')).to_contain_text('唔適合公開')
    caption.fill('魚' * 49)
    compose(caption, '🐟魚')
    expect(caption).to_have_value('魚' * 49 + '🐟')
    publish.click()
    expect(share).to_have_text('✓ 已發佈')
    expect(share).to_be_enabled()
    expect(share.locator('..').get_by_role('button', name='分享', exact=True)).to_be_visible()
    screenshot(page, 'polish-catch', share)
    assert page.evaluate("communityWrites.filter(([name]) => name === 'community_publish')") == [
        ['community_publish', {'p_catch': CATCH_ID, 'p_caption': '過濾測試'}],
        ['community_publish', {'p_catch': CATCH_ID, 'p_caption': '魚' * 49 + '🐟'}]
    ]

    share.click()
    expect(nav.get_by_role('button', name='釣港圈')).to_have_attribute('aria-current', 'page')
    expect(tabs.get_by_role('button', name='動態')).to_have_attribute('aria-pressed', 'true')
    own_post = community.locator('[data-post-id="mine"]')
    expect(own_post).to_have_class('com-post ui-glass-card com-post-highlight')
    assert 'rgb(99, 232, 219) 0px 0px 0px 3px inset' in own_post.evaluate(
        'el => getComputedStyle(el).boxShadow')
    expect(own_post.locator('time')).to_have_text('剛剛')
    expect(own_post.locator('header')).to_be_in_viewport()
    expect(own_post.locator('.com-photos-1 button')).to_be_visible()
    round7_shot(page, '01-catch-share-card')
    expect(all_posts).to_have_attribute('aria-pressed', 'true')
    expect(community.locator('.com-post:visible')).to_have_count(2)
    my_posts.click()
    expect(community.locator('.com-post:visible')).to_have_count(1)
    expect(own_post.get_by_role('button', name='讚好 0')).to_be_visible()
    expect(own_post.get_by_role('button', name='留言 0')).to_be_visible()
    page.evaluate('window.communityNotificationsEnabled = true')
    tabs.get_by_role('button', name='排行榜').click()
    expect(bell).to_be_visible()
    assert page.locator('#header-title').evaluate('''title => {
      const range = document.createRange();
      range.selectNodeContents(title.firstChild);
      const text = range.getBoundingClientRect();
      const header = title.closest('#header').getBoundingClientRect();
      return title.firstChild.textContent === '釣港圈' &&
        Math.abs((text.left + text.right - header.left - header.right) / 2) < 2;
    }''')
    tabs.get_by_role('button', name='釣友故事').click()
    badge = bell.locator('.com-notification-badge')
    expect(badge).to_have_text('3')
    cards.first.click()
    expect(story).to_be_visible()
    expect(bell).to_have_count(0)
    page.get_by_role('button', name='返回釣友故事').click()
    expect(badge).to_have_text('3')
    round5_shot(page, '04-bell-badge')
    scroll_before_notifications = page.evaluate(BACKGROUND_SCROLL)
    bell.click()
    notifications = page.get_by_role('dialog', name='通知', exact=True)
    expect(notifications.get_by_text('示範釣友 讚好咗你嘅動態')).to_be_visible()
    check_bottom_sheet(page, notifications)
    round6_shot(page, '02-notification-sheet')
    page.mouse.click(20, 50)
    expect(notifications).to_be_hidden()
    expect(page.locator('body')).not_to_have_css('position', 'fixed')
    assert page.evaluate(BACKGROUND_SCROLL) == scroll_before_notifications
    bell.click()
    comment_notice = notifications.get_by_role('button', name=re.compile('示範釣友 留言：'))
    expect(comment_notice).to_contain_text('示範釣友 留言：' + '好收穫！' * 5 + '…')
    assert page.evaluate('notificationReads') == 2
    expect(page.locator('#header .com-notification-badge')).to_have_count(0)
    round5_shot(page, '05-notification-list')
    comment_notice.click()
    expect(notifications).to_be_hidden()
    expect(comments_view.get_by_role('textbox')).to_be_visible()
    expect(comments_view.locator('.com-discussion')).to_have_attribute('data-id', 'mine')
    comments_view.get_by_role('button', name='關閉').click()
    expect(my_posts).to_have_attribute('aria-pressed', 'true')
    expect(own_post.locator('header')).to_be_in_viewport()
    expect(bell).to_be_visible()
    expect(badge).to_have_count(0)
    tabs.get_by_role('button', name='排行榜').click()
    bell.click()
    page.evaluate('''() => {
      const scrollIntoView = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function(options) {
        if (this.matches('.com-post[data-post-id="mine"]')) {
          window.communityNotificationScrolled = true;
          Element.prototype.scrollIntoView = scrollIntoView;
        }
        return scrollIntoView.call(this, options);
      };
    }''')
    like_notice = notifications.get_by_role('button', name=re.compile('示範釣友 讚好咗你嘅動態'))
    like_notice.click()
    page.wait_for_function('window.communityNotificationScrolled === true')
    expect(notifications).to_be_hidden()
    expect(comments_view).to_be_hidden()
    expect(my_posts).to_have_attribute('aria-pressed', 'true')
    expect(own_post.locator('header')).to_be_in_viewport()
    page.evaluate("window.communityNotificationItems[0].post_id = 'missing-post'")
    bell.click()
    like_notice.click()
    expect(page.locator('#toast.show')).to_have_text('呢篇動態暫時睇唔到')
    expect(comments_view).to_be_hidden()
    page.evaluate('window.communityNotificationItems = []')
    bell.click()
    expect(notifications.get_by_text('暫時未有通知')).to_be_visible()
    notifications.get_by_role('button', name='關閉').click()
    expect(notifications).to_be_hidden()
    expect(page.locator('body')).not_to_have_css('position', 'fixed')
    all_posts.click()
    expect(community.locator('.com-post:visible')).to_have_count(2)
    nav.get_by_role('button', name='我的', exact=True).click()
    expect(bell).to_have_count(0)
    page.evaluate('''() => {
      window.communityPaginated = 1;
      window.communityOlderCursors = [];
    }''')
    share.click()
    expect(my_posts).to_have_attribute('aria-pressed', 'true')
    expect(own_post).to_be_visible()
    assert page.evaluate('communityOlderCursors') == []
    expect(own_post).to_have_class('com-post ui-glass-card com-post-highlight')
    all_posts.click()
    page.evaluate('window.communityHoldOlderPage = true')
    more = community.get_by_role('button', name='睇更多動態')
    more.click()
    expect(more).to_be_disabled()
    page.wait_for_function('typeof window.releaseCommunityOlderPage === "function"')
    my_posts.click()
    expect(own_post).to_be_visible()
    page.evaluate('releaseCommunityOlderPage()')
    expect(community.locator('.com-post')).to_have_count(1)
    assert page.evaluate('communityOlderCursors') == ['extra-0-19']
    screenshot(page, 'polish-mine')
    own_post.get_by_label('動態選單').click()
    expect(own_post.get_by_role('button', name='檢舉')).to_have_count(0)
    page.once('dialog', lambda confirmation: confirmation.accept())
    own_post.get_by_role('button', name='刪除').click()
    expect(own_post).to_have_count(0)
    expect(community.get_by_text('你仲未發過貼文')).to_be_visible()
    page.evaluate('window.communityPaginated = false')
    nav.get_by_role('button', name='我的', exact=True).click()
    expect(share).to_have_text('分享到釣港圈')
    expect(share).to_be_enabled()
    share.click()
    page.evaluate('window.communityAlreadyPublished = true')
    preview.get_by_role('button', name='發佈').click()
    expect(share).to_have_text('✓ 已發佈')
    expect(page.locator('#toast')).to_have_text('呢條魚獲已發佈到釣港圈')
    nav.get_by_role('button', name='釣港圈').click()
    expect(own_post).to_be_visible()
    own_post.get_by_label('動態選單').click()
    page.once('dialog', lambda confirmation: confirmation.accept())
    own_post.get_by_role('button', name='刪除').click()
    expect(own_post).to_have_count(0)
    post.get_by_label('動態選單').click()
    page.once('dialog', lambda confirmation: confirmation.accept())
    post.get_by_role('button', name='封鎖此用戶').click()
    expect(community.get_by_text('暫時未有動態')).to_be_visible()
    page.evaluate("switchView('leaderboard')")
    expect(tabs.get_by_role('button', name='排行榜')).to_have_attribute('aria-pressed', 'true')
    assert not check['errors'] and not check['supabase'], check
    page.close()

    viewer, check = P2['make_page'](browser, origin, SIZE, configure=configure_app)
    P2['active_view'](viewer, 'home')
    viewer.evaluate(FIXTURE, {'catchId': CATCH_ID, 'privatePlace': PRIVATE_PLACE})
    viewer.evaluate('communityShowFixtures = true')
    viewer.locator('#bottom-nav').get_by_role('button', name='釣港圈').click()
    expect(viewer.locator('.com-post')).to_be_visible()
    viewer.evaluate('communityDeleteElsewhere()')
    expect(viewer.get_by_text('暫時未有動態')).to_be_visible()
    viewer.evaluate('state.user = null; renderLoginScreen()')
    expect(viewer.locator('#view-community')).to_be_empty()
    assert not check['errors'] and not check['supabase'], check
    viewer.close()


def guest_flow(browser, origin):
    page, check = P2['make_page'](browser, origin, SIZE, logged_in=False, configure=configure_app)
    page.get_by_role('button', name='唔登入，先睇潮汐同天氣 →').click()
    page.locator('#bottom-nav').get_by_role('button', name='釣港圈').click()
    community = P2['active_view'](page, 'community')
    for label in ('動態', '釣友故事', '排行榜'):
        community.get_by_role('button', name=label, exact=True).click()
        expect(community.locator('.guest-login-prompt')).to_be_visible()
    assert not check['errors'] and not check['supabase'], check
    assert page.evaluate("rpcCalls.every(name => !name.startsWith('community_'))")
    page.close()


def admin_flow(browser, origin):
    page = browser.new_page(viewport={'width': 390, 'height': 844}, service_workers='block')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/')
               else route.fulfill(body=ADMIN_SDK, content_type='application/javascript')
               if '@supabase/supabase-js' in route.request.url else route.abort())
    page.goto(origin + '/admin.html#community')
    main = page.locator('main')
    expect(main.get_by_role('heading', name='社群管理')).to_be_visible()
    expect(main.get_by_text('測試檢舉', exact=True)).to_be_visible()
    main.get_by_role('button', name='駁回檢舉').click()
    page.get_by_role('button', name='確認', exact=True).click()
    expect(main.get_by_text('暫時未有待處理檢舉')).to_be_visible()
    main.get_by_role('button', name='新增故事').click()
    form = main.locator('[data-admin-story]')
    form.get_by_label('標題').fill('後台測試故事')
    form.get_by_label('作者暱稱').fill('測試作者')
    form.get_by_label('正文').fill('後台離線測試。')
    form.get_by_label('重量（斤）').fill('1.2')
    form.get_by_label('大概地區').select_option('西貢')
    form.get_by_label('封面相片', exact=False).set_input_files(ROOT / 'photos/黃腳鱲.webp')
    form.get_by_role('button', name='新增問答').click()
    form.get_by_label('問題').fill('怎樣開始？')
    form.get_by_label('答案').fill('由岸釣開始。')
    form.get_by_role('button', name='發佈故事').click()
    expect(main.get_by_text('後台測試故事', exact=True)).to_be_visible()
    main.get_by_role('button', name='下架故事').click()
    page.get_by_role('button', name='確認', exact=True).click()
    expect(main.get_by_text('草稿／已下架', exact=False)).to_be_visible()
    main.get_by_role('button', name='刪除動態').click()
    page.get_by_role('button', name='確認', exact=True).click()
    expect(main.get_by_text('暫時未有動態')).to_be_visible()
    assert page.evaluate("adminCommunityWrites.find(write => write[0] === 'cover')") == ['cover', 'community-story-covers', 'image/jpeg']
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    app_root = Path(os.getenv('COMMUNITY_APP_ROOT', ROOT))
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(P2['QuietHandler'], directory=app_root)) as app, \
         ThreadingHTTPServer(('127.0.0.1', 0), partial(P2['QuietHandler'], directory=ROOT)) as admin, sync_playwright() as p:
        for server in (app, admin):
            Thread(target=server.serve_forever, daemon=True).start()
        browser = p.chromium.launch()
        app_flow(browser, f'http://127.0.0.1:{app.server_port}')
        guest_flow(browser, f'http://127.0.0.1:{app.server_port}')
        admin_flow(browser, f'http://127.0.0.1:{admin.server_port}')
        browser.close()
    print('PASS community v1 (390×844): app, guest, moderation and story publishing')
