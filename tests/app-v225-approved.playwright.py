"""Offline approval RPC acceptance for web, iOS source and iOS www."""
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright


V218 = runpy.run_path(str(Path(__file__).with_name('app-v218-post-trip.playwright.py')))
P2 = V218['P2']
SHOTS = os.getenv('APPV225_SHOTS')
FIXTURE = """() => {
  const userId = state.user.id;
  const started = new Date(Date.now() - 7200000).toISOString();
  const ended = new Date(Date.now() - 3600000).toISOString();
  const trip = {id:'fixture-trip', user_id:userId, spot:'示範釣點', started_at:started, ended_at:ended};
  const base = {trip_id:trip.id, user_id:userId, date:'2026-11-15', time:'09:30',
    spot:trip.spot, created_at:started, leaderboard_eligible:true, weight_kg:0.65, length:22,
    proof_path:userId+'/fixture.jpg'};
  fixtureRows.fishing_trips.push(trip);
  fixtureRows.catches.push(
    {...base,id:'candidate',species:'泥鯭'},
    {...base,id:'rejected',species:'黑鱲',leaderboard_eligible:false,ineligible_reason:'admin_excluded'},
    {...base,id:'unranked',species:'黃腳鱲',leaderboard_eligible:false,ineligible_reason:'outside_hk'},
    {...base,id:'missing',species:'石狗公',weight_kg:null},
    {...base,id:'demo',species:'示範魚獲',user_id:null,trip_id:null},
    {...base,id:'other',species:'另一個示範魚獲',user_id:'other-fixture',trip_id:null}
  );
  const originalRpc = sb.rpc;
  sb.rpc = (...args) => {
    if (args[0] !== 'lb_my_approved_catch_ids') return originalRpc(...args);
    if (args.length !== 1) throw new Error('Approval RPC received parameters');
    window.approvalRequests++;
    switch (window.approvalMode) {
      case 'approved': return {data:['candidate','rejected','demo','other']};
      case 'after-save': return {data:['missing']};
      case 'empty': return {data:[]};
      case 'missing': return {data:null,error:{code:'PGRST202'}};
      case 'denied': return {data:['candidate'],error:{code:'42501'}};
      case 'invalid': return {data:'candidate'};
      case 'network': return Promise.reject(new Error('fixture network failure'));
      case 'timeout': return new Promise(() => {});
    }
  };
  window.approvalRequests = 0;
}"""


def shot(page, name, row, catch_id):
    if not SHOTS:
        return
    output = Path(SHOTS)
    output.mkdir(parents=True, exist_ok=True)
    page.evaluate("""id => {
      window.fixtureScreenshotCatches = state.catches;
      state.catches = state.catches.filter(c => c.id === id);
      renderTripsView();
    }""", catch_id)
    try:
        expect(page.locator('.view.active.fade-in, #toast.show')).to_have_count(0)
        row.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
        page.screenshot(path=output / f'{name}-390x844.png', animations='disabled', scale='css')
    finally:
        page.evaluate('state.catches = fixtureScreenshotCatches; delete window.fixtureScreenshotCatches; renderTripsView()')


def check_approval(page, check):
    P2['active_view'](page, 'home')
    assert 'lb_my_approved_catch_ids' in page.evaluate('rpcCalls')
    page.evaluate(V218['STORE'])
    page.evaluate(FIXTURE)
    page.evaluate('async () => { state.trips = await dbLoadTrips(); openMyTrips(); }')

    trips = page.locator('#view-trips.active')
    rows = trips.locator('.trip-catch-mini')
    candidate = rows.filter(has_text='泥鯭')
    rejected = rows.filter(has_text='黑鱲')
    unranked = rows.filter(has_text='黃腳鱲')
    missing = rows.filter(has_text='石狗公')

    for count, mode in enumerate(('approved', 'missing', 'empty', 'denied', 'invalid', 'network', 'timeout'), 1):
        page.evaluate("""async mode => {
          window.approvalMode = mode;
          state.catches = await dbLoadCatches();
          openTripDetail('fixture-trip');
        }""", mode)
        expect(rows).to_have_count(4)
        expect(candidate.locator('.catch-review-status')).to_have_text('已上榜' if mode == 'approved' else '等待審核')
        expect(rejected.locator('.catch-review-status')).to_have_text('審核未通過')
        assert page.evaluate('approvalRequests') == count
        assert page.evaluate("['demo','other'].every(id => state.catches.some(c => c.id === id && !c.lbApproved))")
        if mode == 'approved':
            expect(candidate.get_by_text('等待審核')).to_have_count(0)
            expect(unranked.locator('.catch-not-ranked')).to_have_text('不計排行榜')
            expect(unranked.locator('.supplement-edit')).to_have_text('修改')
            expect(missing.locator('.supplement-action')).to_have_text('補資料')
            expect(missing.locator('.supplement-missing')).to_have_text('欠重量')
            for name, row, catch_id in (('approved', candidate, 'candidate'), ('rejected', rejected, 'rejected'),
                                        ('unranked-edit', unranked, 'unranked'), ('supplement', missing, 'missing')):
                shot(page, name, row, catch_id)
        if mode == 'missing':
            shot(page, 'pending', candidate, 'candidate')
        print(f'PASS {mode}: fish load and rejected status is preserved')

    page.evaluate("window.approvalMode = 'after-save'")
    missing.click()
    sheet = page.get_by_role('dialog', name='補資料')
    sheet.locator('#supplement-weight').fill('650')
    sheet.locator('#supplement-unit').select_option('g')
    sheet.get_by_role('button', name='儲存').click()
    expect(missing.locator('.catch-review-status')).to_have_text('已上榜')
    assert page.evaluate('approvalRequests') == count + 1
    assert page.evaluate('fixtureWrites.catches.some(c => c.weight_kg === 0.65)')
    assert not check['errors'] and not check['supabase'], check
    print('PASS saving supplemental weight reloads approval with no backend requests')


if __name__ == '__main__':
    handler = partial(P2['QuietHandler'], directory=V218['APP_ROOT'])
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as playwright:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        with playwright.chromium.launch() as browser:
            page, check = P2['make_page'](browser, origin, (390, 844), configure=V218['configure_ios'])
            check_approval(page, check)
