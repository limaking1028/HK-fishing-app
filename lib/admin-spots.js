/* ============================================================
 * lib/admin-spots.js — V1.9 後台「公開釣點管理」模組
 * 支援：釣點列表＋實釣 Top 3 解鎖進度、地區篩選、一鍵上下架、新增／編輯／刪除
 * ============================================================ */
(function () {
  'use strict';

  const REGIONS = [
    ['all', '全部地區'],
    ['hk_island', '港島'],
    ['kowloon', '九龍'],
    ['nt_east', '新界東'],
    ['nt_west', '新界西'],
    ['islands', '離島']
  ];

  const TYPES = [
    ['official_zone', '康文署官方釣魚區'],
    ['pier', '公眾碼頭'],
    ['promenade', '海濱長廊'],
    ['breakwater', '防波堤'],
    ['shore', '岸邊／礁岸']
  ];

  const TIDE_STATIONS = ['QUB','TPK','CCH','TAO','SPW','TBT','SAI','KCQ','LAM','CHK','TCT','PEN'];

  let rowsCache = [];
  let regionFilter = 'all';
  let searchTerm = '';

  function regionLabel(k) {
    return (REGIONS.find(x => x[0] === k) || [k, k])[1];
  }
  function typeLabel(k) {
    return (TYPES.find(x => x[0] === k) || [k, k])[1];
  }

  async function renderAdminSpots(host, deps) {
    const { sb, esc, toast, ask, headerHtml, subTabsHtml } = deps;
    host.innerHTML = headerHtml + subTabsHtml + '<section class="card"><p class="hint">載入公開釣點資料中…</p></section>';

    let rows = [];
    try {
      const { data, error } = await sb.rpc('admin_public_spot_list');
      if (error) throw error;
      rows = Array.isArray(data) ? data : [];
      rowsCache = rows;
    } catch (e) {
      const missing = /admin_public_spot_list|schema cache|Could not find/i.test(String(e?.message || ''));
      host.innerHTML = headerHtml + subTabsHtml
        + '<section class="card"><h2>公開釣點管理</h2>'
        + '<p class="alert info">' + esc(missing ? '尚未執行 supabase/migrations/migration-v238-public-spots.sql，請先於 Supabase SQL Editor 執行以啟用公開釣點管理。' : (e?.message || '載入失敗')) + '</p></section>';
      return;
    }

    function paint() {
      const filtered = rowsCache.filter(r => {
        if (regionFilter !== 'all' && r.region !== regionFilter) return false;
        if (searchTerm) {
          const hay = `${r.name_zh} ${r.district} ${r.slug} ${r.transport_zh}`.toLowerCase();
          if (!hay.includes(searchTerm)) return false;
        }
        return true;
      });
      const activeCount = rowsCache.filter(r => r.is_active).length;
      const unlockedCount = rowsCache.filter(r => r.stats_unlocked).length;

      host.innerHTML = headerHtml + subTabsHtml
        + `<section class="card">
            <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-bottom:12px">
              <div>
                <h2 style="margin:0">全港公開釣點管理</h2>
                <p class="hint" style="margin:4px 0 0">共 <b>${rowsCache.length}</b> 個釣點（上架 <b>${activeCount}</b> 個 · 已解鎖實釣 Top 3：<b>${unlockedCount}</b> 個）。遇到海濱圍封／禁釣可隨時一鍵下架，免發版生效。</p>
              </div>
              <button type="button" class="btn primary" id="aspot-add-btn">＋ 新增公開釣點</button>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px">
              ${REGIONS.map(([k, lbl]) => `<button type="button" class="btn sm${regionFilter === k ? ' primary' : ''}" data-aspot-region="${k}">${lbl}</button>`).join('')}
              <input type="search" id="aspot-search" value="${esc(searchTerm)}" placeholder="搜尋名稱／地區…" style="margin-inline-start:auto;min-width:180px;padding:7px 10px;border-radius:8px;border:1px solid var(--line,#cbd5e1)">
            </div>
            <div style="overflow-x:auto">
              <table class="tbl" style="width:100%;border-collapse:collapse;font-size:13.5px">
                <thead>
                  <tr>
                    <th style="text-align:left;padding:8px">釣點名稱</th>
                    <th style="text-align:left;padding:8px">區域／類型</th>
                    <th style="text-align:left;padding:8px">設施</th>
                    <th style="text-align:left;padding:8px">實釣進度 (門檻 10條/3人)</th>
                    <th style="text-align:left;padding:8px">狀態</th>
                    <th style="text-align:right;padding:8px">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered.length ? filtered.map(r => `
                    <tr style="border-top:1px solid var(--line,#e2e8f0);${r.is_active ? '' : 'opacity:.58'}">
                      <td style="padding:8px">
                        <b>${esc(r.name_zh)}</b><br>
                        <small class="hint">${Number(r.lat).toFixed(4)}, ${Number(r.lng).toFixed(4)} · 半徑 ${r.radius_m}m · 核實 ${esc(r.verified_at)}</small>
                      </td>
                      <td style="padding:8px">${esc(regionLabel(r.region))}·${esc(r.district)}<br><small class="hint">${esc(typeLabel(r.spot_type))}</small></td>
                      <td style="padding:8px">${[r.beginner_friendly ? '新手' : '', r.has_toilet ? '廁所' : '', r.has_lighting ? '夜燈' : '', r.has_parking ? '泊車' : ''].filter(Boolean).join(' · ') || '—'}</td>
                      <td style="padding:8px">${r.total_catches} 條 / ${r.distinct_anglers} 人 ${r.stats_unlocked ? '<span class="sem-pill ok">已解鎖 Top 3</span>' : '<span class="sem-pill neutral">累積中</span>'}</td>
                      <td style="padding:8px"><span class="sem-pill ${r.is_active ? 'ok' : 'warn'}">${r.is_active ? '上架中' : '已下架'}</span></td>
                      <td style="padding:8px;text-align:right;white-space:nowrap">
                        <button type="button" class="btn sm" data-aspot-edit="${esc(r.id)}">編輯</button>
                        <button type="button" class="btn sm" data-aspot-toggle="${esc(r.id)}" data-next="${r.is_active ? '0' : '1'}">${r.is_active ? '下架' : '重新上架'}</button>
                      </td>
                    </tr>`).join('') : '<tr><td colspan="6" style="padding:18px;text-align:center" class="hint">無符合釣點</td></tr>'}
                </tbody>
              </table>
            </div>
          </section>`;

      host.querySelectorAll('[data-aspot-region]').forEach(btn => {
        btn.onclick = () => { regionFilter = btn.dataset.aspotRegion; paint(); };
      });
      const sInp = host.querySelector('#aspot-search');
      if (sInp) {
        sInp.oninput = () => { searchTerm = sInp.value.trim().toLowerCase(); paint(); };
      }
      host.querySelector('#aspot-add-btn').onclick = () => openEditor(null);
      host.querySelectorAll('[data-aspot-edit]').forEach(btn => {
        btn.onclick = () => {
          const row = rowsCache.find(x => x.id === btn.dataset.aspotEdit);
          if (row) openEditor(row);
        };
      });
      host.querySelectorAll('[data-aspot-toggle]').forEach(btn => {
        btn.onclick = async () => {
          const id = btn.dataset.aspotToggle;
          const next = btn.dataset.next === '1';
          try {
            const { error } = await sb.rpc('admin_public_spot_toggle', { p_id: id, p_is_active: next });
            if (error) throw error;
            const row = rowsCache.find(x => x.id === id);
            if (row) row.is_active = next;
            toast(next ? '已重新上架' : '已下架（地圖即時隱藏）');
            paint();
          } catch (err) {
            toast('切換失敗：' + (err?.message || err));
          }
        };
      });
    }

    function openEditor(row) {
      const isEdit = !!row;
      const d = row || {
        slug: '', name_zh: '', district: '', region: 'hk_island', spot_type: 'pier',
        lat: 22.2869, lng: 114.1616, radius_m: 400, beginner_friendly: true,
        has_toilet: true, toilet_note: '', has_lighting: true, lighting_note: '',
        has_parking: false, parking_note: '', transport_zh: '', supplies_zh: '',
        safety_note_zh: '', typical_species: [], toxic_species: [],
        nearest_tide_station: 'QUB', verified_at: new Date().toISOString().slice(0, 10),
        is_active: true, sort_order: 100
      };

      const dlg = document.createElement('dialog');
      dlg.style.cssText = 'width:min(94vw,560px);max-height:90vh;padding:18px;border-radius:16px;border:1px solid var(--line,#cbd5e1);background:var(--surface,#fff);color:var(--ink,#0f172a)';
      dlg.innerHTML = `<form id="aspot-form" style="display:flex;flex-direction:column;gap:10px">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <h3 style="margin:0">${isEdit ? '編輯公開釣點' : '新增公開釣點'}</h3>
          <button type="button" class="btn sm" data-close>關閉</button>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <label>釣點名稱 *<input name="name_zh" required value="${esc(d.name_zh)}" style="width:100%"></label>
          <label>分區（如：西貢區）*<input name="district" required value="${esc(d.district)}" style="width:100%"></label>
          <label>大區<select name="region" style="width:100%">${REGIONS.filter(x => x[0] !== 'all').map(([k, l]) => `<option value="${k}"${d.region === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
          <label>類型<select name="spot_type" style="width:100%">${TYPES.map(([k, l]) => `<option value="${k}"${d.spot_type === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
          <label>緯度 lat *<input name="lat" type="number" step="0.0001" required value="${esc(d.lat)}" style="width:100%"></label>
          <label>經度 lng *<input name="lng" type="number" step="0.0001" required value="${esc(d.lng)}" style="width:100%"></label>
          <label>聚合半徑（米）<input name="radius_m" type="number" min="100" max="1500" value="${esc(d.radius_m)}" style="width:100%"></label>
          <label>最近潮汐站<select name="nearest_tide_station" style="width:100%">${TIDE_STATIONS.map(c => `<option value="${c}"${d.nearest_tide_station === c ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:14px">
          <label><input type="checkbox" name="beginner_friendly"${d.beginner_friendly ? ' checked' : ''}> 新手友善</label>
          <label><input type="checkbox" name="has_toilet"${d.has_toilet ? ' checked' : ''}> 有廁所</label>
          <label><input type="checkbox" name="has_lighting"${d.has_lighting ? ' checked' : ''}> 有夜燈</label>
          <label><input type="checkbox" name="has_parking"${d.has_parking ? ' checked' : ''}> 有泊車</label>
          <label><input type="checkbox" name="is_active"${d.is_active ? ' checked' : ''}> 上架顯示</label>
        </div>
        <label>交通方式<input name="transport_zh" value="${esc(d.transport_zh)}" style="width:100%"></label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <label>廁所說明<input name="toilet_note" value="${esc(d.toilet_note)}" style="width:100%"></label>
          <label>照明說明<input name="lighting_note" value="${esc(d.lighting_note)}" style="width:100%"></label>
          <label>泊車說明<input name="parking_note" value="${esc(d.parking_note)}" style="width:100%"></label>
          <label>補給說明<input name="supplies_zh" value="${esc(d.supplies_zh)}" style="width:100%"></label>
        </div>
        <label>安全／禁釣提醒<textarea name="safety_note_zh" rows="2" style="width:100%">${esc(d.safety_note_zh)}</textarea></label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <label>常見參考魚種（逗號分隔）<input name="typical_species" value="${esc((d.typical_species || []).join('、'))}" style="width:100%"></label>
          <label>注意毒魚（逗號分隔）<input name="toxic_species" value="${esc((d.toxic_species || []).join('、'))}" style="width:100%"></label>
          <label>最後核實日期<input name="verified_at" type="date" value="${esc(d.verified_at)}" style="width:100%"></label>
          <label>排序（細數排前）<input name="sort_order" type="number" value="${esc(d.sort_order)}" style="width:100%"></label>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:6px">
          ${isEdit ? '<button type="button" class="btn danger" data-del style="margin-inline-end:auto">刪除釣點</button>' : ''}
          <button type="button" class="btn" data-close>取消</button>
          <button type="submit" class="btn primary">儲存</button>
        </div>
      </form>`;

      dlg.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => dlg.close(); });
      dlg.onclose = () => dlg.remove();
      const delBtn = dlg.querySelector('[data-del]');
      if (delBtn && isEdit) {
        delBtn.onclick = async () => {
          if (!await ask('刪除公開釣點？', `確定永久刪除「${row.name_zh}」？（一般建議用「下架」即可）`, '確認刪除')) return;
          const { error } = await sb.rpc('admin_public_spot_delete', { p_id: row.id });
          if (error) { toast('刪除失敗：' + error.message); return; }
          rowsCache = rowsCache.filter(x => x.id !== row.id);
          dlg.close();
          toast('已刪除釣點');
          paint();
        };
      }
      dlg.querySelector('#aspot-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const splitList = s => String(s || '').split(/[、,，\s]+/).map(x => x.trim()).filter(Boolean);
        const payload = {
          id: isEdit ? row.id : null,
          slug: isEdit ? row.slug : '',
          name_zh: fd.get('name_zh'),
          district: fd.get('district'),
          region: fd.get('region'),
          spot_type: fd.get('spot_type'),
          lat: Number(fd.get('lat')),
          lng: Number(fd.get('lng')),
          radius_m: Number(fd.get('radius_m')) || 400,
          nearest_tide_station: fd.get('nearest_tide_station') || 'QUB',
          beginner_friendly: fd.get('beginner_friendly') === 'on',
          has_toilet: fd.get('has_toilet') === 'on',
          has_lighting: fd.get('has_lighting') === 'on',
          has_parking: fd.get('has_parking') === 'on',
          is_active: fd.get('is_active') === 'on',
          transport_zh: fd.get('transport_zh') || '',
          toilet_note: fd.get('toilet_note') || '',
          lighting_note: fd.get('lighting_note') || '',
          parking_note: fd.get('parking_note') || '',
          supplies_zh: fd.get('supplies_zh') || '',
          safety_note_zh: fd.get('safety_note_zh') || '',
          typical_species: splitList(fd.get('typical_species')),
          toxic_species: splitList(fd.get('toxic_species')),
          verified_at: fd.get('verified_at') || new Date().toISOString().slice(0, 10),
          sort_order: Number(fd.get('sort_order')) || 100
        };
        const { error } = await sb.rpc('admin_public_spot_save', { p_spot: payload });
        if (error) { toast('儲存失敗：' + error.message); return; }
        dlg.close();
        toast(isEdit ? '已更新公開釣點' : '已新增公開釣點');
        renderAdminSpots(host, deps);
      };

      document.body.appendChild(dlg);
      dlg.showModal();
    }

    paint();
  }

  window.adminSpotsLib = { render: renderAdminSpots };
})();
