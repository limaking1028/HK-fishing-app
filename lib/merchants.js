(() => {
  'use strict';

  const TYPES = {shop: '漁具店', boat: '船家'};
  const REGIONS = ['香港島', '九龍', '新界', '西貢', '屯門'];
  const RECRUIT_URL = 'https://m.me/61595029872121';
  const PLACEHOLDER = './assets/merchant-placeholder.webp';
  const BUCKET = 'merchant-photos';
  const PHOTO_TYPES = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp'};
  const PHOTO_LIMIT = 5 * 1024 * 1024;
  const COLUMNS = 'id,type,name,region,address,hours,whatsapp,tags,photo_url,offer_text,departure,methods,is_active,updated_at';
  const DETAIL_COLUMNS = 'facebook_url,instagram_url,price_from,departure_pier,trip_types,capacity,specialties';
  const PAGE_SIZE = 200;
  const HIDDEN_TAGS = new Set(['優惠', '尊享商戶', '推薦商戶']);
  const HK_DATE = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Hong_Kong', dateStyle: 'short'});
  const HK_NUMBER = new Intl.NumberFormat('en-HK');
  const BOAT_NOTE_HEADING = /^(?:🚤?船隻|💰?收費(?:（參考價錢）|\(參考價錢\))?|📍?上落船地點|🕘?上落船時間|🗺?釣點|✅?已包|🧳?自備|其他船家資料)$/u;

  async function readRows(client, type, hasDetails = true) {
    const rows = [];
    if (!client && type) return {rows, hasDetails};
    const columns = hasDetails ? COLUMNS + ',' + DETAIL_COLUMNS : COLUMNS;
    for (let offset = 0; ; offset += PAGE_SIZE) {
      let query = client.from('merchants').select(columns);
      if (type) query = query.eq('type', type).eq('is_active', true);
      const {data, error} = await query.order('region').order('created_at', {ascending: false})
        .order('id').range(offset, offset + PAGE_SIZE - 1);
      if (error) {
        // The directory can ship before the migration has been applied.
        if (type && ['42P01', 'PGRST205'].includes(error.code)) return {rows: [], hasDetails};
        if (hasDetails && ['42703', 'PGRST204'].includes(error.code)) return readRows(client, type, false);
        throw error;
      }
      rows.push(...data);
      if (data.length < PAGE_SIZE) break;
    }
    return {rows: type ? rows.filter(row => row.type === type && row.is_active === true) : rows, hasDetails};
  }

  const unique = values => [...new Set(values.filter(Boolean))];
  const tagsFor = row => (row.tags || []).filter(tag => tag && !HIDDEN_TAGS.has(tag.trim()));
  const departureFor = row => row.departure_pier?.trim() || row.departure;
  const photoPrefix = serviceUrl => serviceUrl + '/storage/v1/object/public/' + BUCKET + '/';
  const photoFor = (row, serviceUrl) => row.photo_url?.startsWith(photoPrefix(serviceUrl)) ? row.photo_url : '';
  const dateFor = value => value && Number.isFinite(Date.parse(value)) ? HK_DATE.format(new Date(value)) : '';

  function httpsUrl(value) {
    if (!/^https:\/\/[^/\s?#]+[^\s]*$/.test(value || '')) return '';
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname ? url.href : '';
    } catch {
      return '';
    }
  }

  let pendingBoatId = null;
  let activeOpenBoat = null;

  function renderDirectory(view, title, {client, serviceUrl, escape, backButton}) {
    let list = null;
    const external = (href, label) =>
      `<a class="btn btn-primary mer-action" href="${escape(href)}" target="_blank" rel="noopener">${label}</a>`;

    function showPage(name, html, back) {
      window.closePhotoZoom?.();
      title.textContent = name;
      view.innerHTML = backButton + html;
      const button = view.querySelector('.ui-view-back');
      if (back) button.onclick = back;
      const main = view.closest('main');
      if (main) main.scrollTop = 0;
    }

    function showEntry() {
      list = null;
      showPage('漁具店・船家', `
        <div class="ad-slot" data-ad-slot="merchants" hidden></div>
        <div class="mer-categories">
          ${Object.entries(TYPES).map(([type, label]) => `
            <button class="ui-glass-card mer-category" type="button" data-mer-type="${type}">
              <img class="mer-category-photo" src="./assets/merchant-entry-${type}.webp" alt="">
              <span>${label}</span>
            </button>`).join('')}
        </div>`);
      if (window.adsLib) window.adsLib.renderSlot(view.querySelector('[data-ad-slot="merchants"]'), ['shops', 'boats', 'merchants'], client);
      view.querySelectorAll('[data-mer-type]').forEach(button => {
        button.onclick = () => openList(button.dataset.merType);
      });
    }

    async function openList(type, targetId = null) {
      showPage(TYPES[type], '<p class="mer-status" role="status">載入中…</p>', showEntry);
      const status = view.querySelector('.mer-status');
      try {
        const [{rows}, verifiedMap] = await Promise.all([
          readRows(client, type),
          type === 'boat' && client?.rpc
            ? client.rpc('carpool_verified_boats', {p_region: null})
              .then(({data, error}) => {
                const map = new Map();
                if (!error && Array.isArray(data)) {
                  data.forEach(item => { if (item?.id) map.set(item.id, item); });
                }
                return map;
              })
              .catch(() => new Map())
            : Promise.resolve(new Map())
        ]);
        if (!status.isConnected || !view.classList.contains('active')) return;
        list = {type, rows, verifiedMap, region: '', departure: '', method: '', search: ''};
        if (targetId) {
          const hit = rows.find(r => r.id === targetId);
          if (hit) { showDetail(hit); return; }
        }
        showList();
      } catch {
        if (!status.isConnected || !view.classList.contains('active')) return;
        showPage(TYPES[type], `<section class="ui-glass-card mer-recruit">
          <p role="status">暫時未能載入商戶</p><button class="btn btn-primary mer-retry" type="button">再試一次</button>
        </section>`, showEntry);
        view.querySelector('.mer-retry').onclick = () => openList(type, targetId);
      }
    }

    function photo(row, className, lazy = false) {
      const src = photoFor(row, serviceUrl);
      const image = `<img class="${className}" src="${escape(src || PLACEHOLDER)}" alt="${src ? escape(row.name) : ''}"${lazy ? ' loading="lazy"' : ''}>`;
      return src ? `<button type="button" class="mer-photo-button" aria-label="放大相片：${escape(row.name)}"
        aria-haspopup="dialog">${image}</button>` : image;
    }

    function bindPhotos() {
      view.querySelectorAll('.mer-card-photo, .mer-detail-photo').forEach(img => {
        const button = img.closest('.mer-photo-button');
        if (!button) return;
        function usePlaceholder() {
          img.alt = '';
          img.src = PLACEHOLDER;
          button.replaceWith(img);
        }
        if (img.complete && !img.naturalWidth) {
          usePlaceholder();
          return;
        }
        img.addEventListener('error', usePlaceholder, {once: true});
        button.onclick = event => {
          event.stopPropagation();
          if (img.naturalWidth) window.openPhotoZoom(img.src, img.alt, button, event.detail === 0);
        };
      });
    }

    function selectFilter(key, label, values) {
      if (!values.length) return '';
      return `<label class="mer-field">${label}<select data-mer-filter="${key}">
        <option value="">全部</option>
        ${values.map(value => `<option value="${escape(value)}"${list[key] === value ? ' selected' : ''}>${escape(value)}</option>`).join('')}
      </select></label>`;
    }

    function showList(restoreId) {
      const {type, rows, region, search} = list;
      const regions = unique([...REGIONS, ...rows.map(row => row.region)]);
      const departures = unique(rows.map(departureFor));
      const methods = unique(rows.flatMap(row => row.methods || []));
      const filters = type === 'shop'
        ? `<div class="mer-chips" role="group" aria-label="地區">
            ${['', ...regions].map(value => `<button type="button" class="mer-chip" data-mer-region="${escape(value)}"
              aria-pressed="${value === region}">${escape(value || '全部')}</button>`).join('')}
          </div>`
        : selectFilter('departure', '出發地點', departures) + selectFilter('method', '釣魚方式', methods);

      showPage(TYPES[type], `
        <div class="ad-slot" data-ad-slot="merchants" hidden></div>
        <div class="mer-filters">${filters}
          ${rows.length >= 20 ? `<label class="mer-field">搜尋商戶<input type="search" value="${escape(search)}"></label>` : ''}
        </div>
        <div class="mer-results"></div>`, showEntry);
      if (window.adsLib) window.adsLib.renderSlot(view.querySelector('[data-ad-slot="merchants"]'), type === 'shop' ? ['shops', 'merchants'] : ['boats', 'merchants'], client);

      const chips = view.querySelectorAll('[data-mer-region]');
      chips.forEach(button => {
        button.onclick = () => {
          list.region = button.dataset.merRegion;
          chips.forEach(chip => chip.setAttribute('aria-pressed', String(chip === button)));
          showResults();
        };
      });
      view.querySelectorAll('[data-mer-filter]').forEach(select => {
        select.onchange = () => {
          list[select.dataset.merFilter] = select.value;
          showResults();
        };
      });
      const searchInput = view.querySelector('input[type="search"]');
      if (searchInput) searchInput.oninput = () => {
        list.search = searchInput.value;
        showResults();
      };
      showResults();
      if (restoreId) {
        [...view.querySelectorAll('[data-mer-id]')].find(button => button.dataset.merId === restoreId)?.focus();
      }
    }

    function showResults() {
      const {type, rows, verifiedMap, region, departure, method, search} = list;
      const term = search.trim().toLocaleLowerCase();
      const shown = rows.filter(row => (!region || row.region === region)
        && (!departure || departureFor(row) === departure)
        && (!method || row.methods?.includes(method))
        && (!term || [row.name, row.region, row.address, departureFor(row), ...tagsFor(row), ...(row.methods || [])]
          .some(value => value?.toLocaleLowerCase().includes(term))));
      const topRanks = (() => {
        const ranks = new Map();
        if (type !== 'boat' || !verifiedMap?.size) return ranks;
        const eligible = [...verifiedMap.values()].filter(v => (Number(v?.monthly_completed_trips) || 0) >= 1);
        eligible.sort((a, b) => {
          const mTrips = (Number(b.monthly_completed_trips) || 0) - (Number(a.monthly_completed_trips) || 0);
          if (mTrips !== 0) return mTrips;
          const mAnglers = (Number(b.monthly_served_anglers) || 0) - (Number(a.monthly_served_anglers) || 0);
          if (mAnglers !== 0) return mAnglers;
          const totTrips = (Number(b.completed_trips) || 0) - (Number(a.completed_trips) || 0);
          if (totTrips !== 0) return totTrips;
          return (Number(b.served_anglers) || 0) - (Number(a.served_anglers) || 0);
        });
        eligible.slice(0, 3).forEach((v, idx) => {
          if (v?.id) ranks.set(v.id, idx + 1);
        });
        return ranks;
      })();

      if (type === 'boat' && verifiedMap?.size) {
        shown.sort((a, b) => {
          const va = verifiedMap.get(a.id);
          const vb = verifiedMap.get(b.id);
          const verifiedDiff = Number(Boolean(vb)) - Number(Boolean(va));
          if (verifiedDiff) return verifiedDiff;
          const ra = topRanks.get(a.id) || 99;
          const rb = topRanks.get(b.id) || 99;
          if (ra !== rb) return ra - rb;
          return Number(vb?.open_trips || 0) - Number(va?.open_trips || 0);
        });
      }

      const results = view.querySelector('.mer-results');
      if (!rows.length) {
        results.innerHTML = `<section class="ui-glass-card mer-recruit">
          <h2>招募中</h2>${external(RECRUIT_URL, '免費登記做商戶')}
        </section>`;
        return;
      }
      if (!shown.length) {
        results.innerHTML = '<p class="mer-status" role="status">冇符合篩選嘅商戶</p>';
        return;
      }
      const crownPalettes = {
        1: { back: '#92400E', light: '#FFFBEB', mid: '#FACC15', dark: '#CA8A04', bandTop: '#FEF08A', bandBot: '#A16207', gem: '#E0F2FE', stroke: '#713F12' },
        2: { back: '#475569', light: '#FFFFFF', mid: '#CBD5E1', dark: '#8A9BB0', bandTop: '#F8FAFC', bandBot: '#64748B', gem: '#BAE6FD', stroke: '#334155' },
        3: { back: '#7F1D2C', light: '#FFE4DC', mid: '#F4846E', dark: '#C2414B', bandTop: '#FFD6CC', bandBot: '#991B2E', gem: '#FFF1F2', stroke: '#4C0D18' }
      };
      const crownSvg = rank => {
        const p = crownPalettes[rank] || crownPalettes[1];
        return `<svg class="cp-crown-icon is-rank-${rank}" viewBox="0 0 28 24" width="18" height="15" aria-hidden="true">`
          + `<path d="M5.2 16.5L8.3 8.2L11.6 13.4L14 7.8L16.4 13.4L19.7 8.2L22.8 16.5Z" fill="${p.back}"/>`
          + `<path d="M4.2 17.5L2.4 7.6L8.9 12.2L14 4.2V17.5Z" fill="${p.light}" stroke="${p.stroke}" stroke-width="0.65" stroke-linejoin="round"/>`
          + `<path d="M14 4.2L19.1 12.2L25.6 7.6L23.8 17.5H14Z" fill="${p.mid}" stroke="${p.stroke}" stroke-width="0.65" stroke-linejoin="round"/>`
          + `<path d="M14 4.2L16.4 17.5H11.6Z" fill="${p.light}" opacity="0.65"/>`
          + `<path d="M19.1 12.2L25.6 7.6L23.8 17.5H17.8Z" fill="${p.dark}" opacity="0.48"/>`
          + `<circle cx="14" cy="3.2" r="1.85" fill="${p.light}" stroke="${p.stroke}" stroke-width="0.6"/>`
          + `<circle cx="13.5" cy="2.7" r="0.55" fill="#FFFFFF"/>`
          + `<circle cx="2.5" cy="6.6" r="1.45" fill="${p.light}" stroke="${p.stroke}" stroke-width="0.55"/>`
          + `<circle cx="25.5" cy="6.6" r="1.45" fill="${p.mid}" stroke="${p.stroke}" stroke-width="0.55"/>`
          + `<polygon points="14,9.6 16.2,12.6 14,15.5 11.8,12.6" fill="${p.gem}" stroke="${p.stroke}" stroke-width="0.55"/>`
          + `<polygon points="14,10.2 15.1,12.2 14,12.6 12.9,12.2" fill="#FFFFFF" opacity="0.88"/>`
          + `<rect x="4.2" y="17.3" width="19.6" height="2.2" rx="1.1" fill="${p.bandTop}" stroke="${p.stroke}" stroke-width="0.55"/>`
          + `<rect x="4.6" y="19.4" width="18.8" height="2.1" rx="1.05" fill="${p.bandBot}" stroke="${p.stroke}" stroke-width="0.55"/>`
          + `<circle cx="9" cy="18.4" r="0.7" fill="#FFFFFF" opacity="0.9"/>`
          + `<circle cx="14" cy="18.4" r="0.85" fill="${p.gem}"/>`
          + `<circle cx="19" cy="18.4" r="0.7" fill="#FFFFFF" opacity="0.9"/>`
          + '</svg>';
      };

      results.innerHTML = shown.map(row => {
        const tags = tagsFor(row);
        const verifiedInfo = type === 'boat' ? verifiedMap?.get(row.id) : null;
        const openTrips = Number(verifiedInfo?.open_trips || 0);
        const rank = verifiedInfo ? (topRanks.get(row.id) || 0) : 0;
        const badgeHtml = rank >= 1 && rank <= 3
          ? `<span class="cp-badge cp-badge-boat is-crown is-crown-${rank}" title="本月成團排名第 ${rank} 名">${crownSvg(rank)}<span>認證船家</span><span class="cp-rank-num">第${rank}名</span></span>`
          : '<span class="cp-badge cp-badge-boat"><span class="cp-check-mark" aria-hidden="true">✓</span> 認證船家</span>';
        return `<article class="ui-glass-card mer-card${verifiedInfo ? ' is-verified-boat' : ''}">
          ${photo(row, 'mer-card-photo', true)}
          <div class="mer-card-info">
            ${verifiedInfo ? `<div class="mer-verified-row">
              ${badgeHtml}
              ${openTrips > 0 ? `<span class="cp-cap-live">招募中 ${openTrips} 團</span>` : ''}
            </div>` : ''}
            <h2>${escape(row.name)}</h2>
            <p>${escape(row.region)}</p>
            ${tags.length ? `<ul class="mer-tags">${tags.map(tag => `<li>${escape(tag)}</li>`).join('')}</ul>` : ''}
            <button class="btn btn-primary mer-action" type="button" data-mer-id="${escape(row.id)}">查看詳情</button>
          </div>
        </article>`;
      }).join('');
      bindPhotos();
      results.querySelectorAll('[data-mer-id]').forEach((button, index) => {
        button.onclick = () => showDetail(shown[index]);
      });
    }

    function showDetail(row) {
      const boat = row.type === 'boat';
      const number = (row.whatsapp || '').replace(/\D/g, '');
      const address = row.address?.trim();
      const mapUrl = address ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address) : '';
      const updated = dateFor(row.updated_at);
      const field = (label, value) => value ? `<div><dt>${label}</dt><dd>${value}</dd></div>` : '';
      const chips = (label, values) => {
        const items = unique((values || []).map(value => value?.trim())).filter(value => !HIDDEN_TAGS.has(value));
        return field(label, items.length ? `<ul class="mer-tags">${items.map(value => `<li>${escape(value)}</li>`).join('')}</ul>` : '');
      };
      const details = field('地區', escape(row.region?.trim() || '')) + field('地址', escape(address || ''))
        + field('營業時間', escape(row.hours?.trim() || ''));
      const boatDetails = boat ? (
        (row.price_from == null ? '' : field('參考價', `每位 $${HK_NUMBER.format(row.price_from)} 起<br><small class="mer-price-note">以船家報價為準</small>`))
        + field(row.departure_pier?.trim() ? '出發碼頭' : '出發地點', escape(departureFor(row)?.trim() || ''))
        + chips('出海類型', row.trip_types)
        + (row.capacity == null ? '' : field('載客量', `可坐 ${HK_NUMBER.format(row.capacity)} 人`))
      ) : chips('主打', row.specialties);
      const actions = [
        [number ? 'https://wa.me/' + number : '', 'WhatsApp'],
        [httpsUrl(row.facebook_url), 'Facebook'], [httpsUrl(row.instagram_url), 'Instagram'], [mapUrl, '店舖地址']
      ].filter(([url]) => url);
      showPage(row.name, `
        <article class="ui-glass-card mer-detail">
          ${photo(row, 'mer-detail-photo')}
          <div class="mer-detail-info">
            <div class="mer-detail-text">
              <dl>${details}${boatDetails}</dl>
              ${row.offer_text?.trim() ? `<section class="mer-detail-note${boat ? ' mer-detail-note-boat' : ''}">
                <h2>${boat ? '船家資料' : '店舖資料'}</h2>
                <p></p>
              </section>` : ''}
            </div>
            ${actions.length ? `<div class="mer-actions" data-columns="${actions.length === 4 ? 2 : actions.length}">
              ${actions.map(([url, label]) => external(url, label)).join('')}
            </div>` : ''}
            ${boat ? '<section class="mer-carpool-section" hidden></section>' : ''}
            ${boat ? '<p class="mer-safety" role="note">⚠️ 出海安全：釣港只提供船家資料，唔參與預約或收費。出海前請向船家確認船隻牌照、保險同救生衣；天文台發出強風或颱風信號時請勿出海。</p>' : ''}
            ${updated ? `<small class="mer-updated">資料最後更新：<time datetime="${updated}">${updated}</time></small>` : ''}
          </div>
        </article>`, () => showList(row.id));
      const note = view.querySelector('.mer-detail-note p');
      if (note && !boat) {
        note.textContent = row.offer_text;
      } else if (note) {
        const lines = row.offer_text.split(/\r\n?|\n/);
        for (const [index, line] of lines.entries()) {
          if (index) note.append('\n');
          const text = line.replace(/[\s\uFE0E\uFE0F]/g, '').replace(/[:：]$/, '');
          if (BOAT_NOTE_HEADING.test(text)) {
            const heading = document.createElement('strong');
            heading.className = 'mer-note-heading';
            heading.textContent = /^(?:💰)?收費/u.test(text) ? '💰 收費（參考價錢）' : line;
            note.append(heading);
          } else {
            note.append(line);
          }
        }
      }
      if (boat) window.carpoolLib?.renderMerchantSection?.(view.querySelector('.mer-carpool-section'), row);
      window.hkfTextSize?.mount(view.querySelector('.mer-detail-text'));
      bindPhotos();
    }

    activeOpenBoat = id => {
      pendingBoatId = null;
      openList('boat', id);
    };
    if (pendingBoatId) {
      const id = pendingBoatId;
      pendingBoatId = null;
      openList('boat', id);
    } else {
      showEntry();
    }
  }

  function renderAdmin(panel, {client, serviceUrl, escape, notify}) {
    let rows = [];
    let hasDetails;

    async function refresh() {
      panel.innerHTML = '<p role="status">載入中…</p>';
      try {
        ({rows, hasDetails} = await readRows(client));
        if (panel.isConnected) showRows();
      } catch (error) {
        panel.innerHTML = `<p role="alert">載入商戶失敗：${escape(error.message)}</p>
          <button class="btn" type="button">再試一次</button>`;
        panel.querySelector('button').onclick = refresh;
      }
    }

    function showRows() {
      panel.innerHTML = `
        <button class="btn pri" type="button" data-mer-add>加商戶</button>
        ${rows.length ? `<div class="tw"><table class="t">
          <thead><tr><th>名稱</th><th>類型</th><th>地區</th><th>狀態</th><th>操作</th></tr></thead>
          <tbody>${rows.map(row => `<tr>
            <td data-l="名稱">${escape(row.name)}</td>
            <td data-l="類型">${TYPES[row.type]}</td>
            <td data-l="地區">${escape(row.region)}</td>
            <td data-l="狀態">${row.is_active ? '啟用' : '停用'}</td>
            <td data-l="操作"><button class="btn sm" type="button" data-mer-edit>編輯</button></td>
          </tr>`).join('')}</tbody></table></div>` : '<p>未有商戶</p>'}`;
      panel.querySelector('[data-mer-add]').onclick = () => showForm(null);
      panel.querySelectorAll('[data-mer-edit]').forEach((button, index) => {
        button.onclick = () => showForm(rows[index]);
      });
    }

    function showForm(row) {
      const value = name => escape(row?.[name] ?? '');
      const field = (name, label, attrs = '') =>
        `<label class="f" for="mer-${name}">${label}</label>
          <input id="mer-${name}" name="${name}" value="${value(name)}" ${attrs}>`;
      const area = (name, label) => `<label class="f" for="mer-${name}">${label}</label>
        <textarea id="mer-${name}" name="${name}" rows="2">${value(name)}</textarea>`;
      const photoUrl = row ? photoFor(row, serviceUrl) : '';
      const updated = dateFor(row?.updated_at);
      panel.innerHTML = `
        <h2>${row ? '編輯商戶' : '加商戶'}</h2>
        <form>
          <fieldset style="border:0;padding:0;margin:0;min-width:0">
            <div class="grid two">
              <div><label class="f" for="mer-type">類型</label><select id="mer-type" name="type">
                ${Object.entries(TYPES).map(([type, label]) =>
                  `<option value="${type}"${row?.type === type ? ' selected' : ''}>${label}</option>`).join('')}
              </select></div>
              <div>${field('name', '名稱', 'required maxlength="120"')}</div>
              <div>${field('region', '地區', 'required maxlength="80" list="mer-regions"')}
                <datalist id="mer-regions">${REGIONS.map(region => `<option value="${region}"></option>`).join('')}</datalist></div>
              <div>${field('whatsapp', 'WhatsApp（連國際區號）', 'type="tel"')}</div>
              ${hasDetails ? `<div>${field('facebook_url', 'Facebook 網址', 'type="text" inputmode="url" placeholder="https://"')}</div>
                <div>${field('instagram_url', 'Instagram 網址', 'type="text" inputmode="url" placeholder="https://"')}</div>` : ''}
              <div>${field('address', '地址')}</div>
              <div>${area('hours', '營業時間')}</div>
              <div><label class="f" for="mer-offer_text">船家資料／店舖資料（會顯示喺詳情頁）</label>
                <textarea id="mer-offer_text" name="offer_text" rows="10" aria-describedby="mer-offer-text-hint">${value('offer_text')}</textarea>
                <small id="mer-offer-text-hint" class="hint">船家建議用 6 段格式：🚤 船隻、💰 收費、🕘 上落船時間、🗺️ 釣點、✅ 已包、🧳 自備</small></div>
              <div><label class="f" for="mer-tags">標籤（用逗號分隔）</label>
                <input id="mer-tags" name="tags" value="${escape(tagsFor(row || {}).join('、'))}"></div>
              <div data-mer-boat>${field('departure', '出發地點')}</div>
              <div data-mer-boat><label class="f" for="mer-methods">釣魚方式（用逗號分隔）</label>
                <input id="mer-methods" name="methods" value="${escape((row?.methods || []).join('、'))}"></div>
              ${hasDetails ? `
                <div data-mer-boat>${field('price_from', '參考價（港幣，每位起價）', 'type="text" inputmode="numeric"')}</div>
                <div data-mer-boat>${field('departure_pier', '出發碼頭', 'type="text"')}</div>
                <div data-mer-boat>${field('trip_types', '出海類型（用逗號分隔）', 'type="text"')}</div>
                <div data-mer-boat>${field('capacity', '載客量（人）', 'type="text" inputmode="numeric"')}</div>
                <div data-mer-shop>${field('specialties', '主打（用逗號分隔）', 'type="text"')}</div>` : ''}
              <div><label class="f" for="mer-photo-file">商戶授權相片（JPG、PNG 或 WebP，最多 5 MB）</label>
                ${photoUrl ? `<img src="${escape(photoUrl)}" alt="現有相片" width="120" style="display:block;height:auto">` : ''}
                <input id="mer-photo-file" name="photo" type="file" accept="${Object.keys(PHOTO_TYPES).join(',')}"></div>
              <div><label for="mer-active"><input id="mer-active" name="active" type="checkbox"${row?.is_active !== false ? ' checked' : ''}> 啟用商戶</label></div>
            </div>
            ${updated ? `<p>資料最後更新：${updated}</p>` : ''}
            <div class="row"><button class="btn" type="button" data-mer-cancel>返回商戶列表</button>
              <button class="btn pri" type="submit">儲存商戶</button></div>
          </fieldset>
          <p data-mer-feedback role="status"></p>
        </form>`;
      const form = panel.querySelector('form');
      const showTypeFields = () => {
        const boat = form.elements.type.value === 'boat';
        form.querySelectorAll('[data-mer-boat], [data-mer-shop]').forEach(field => {
          field.hidden = boat !== field.hasAttribute('data-mer-boat');
        });
      };
      showTypeFields();
      form.elements.type.onchange = showTypeFields;
      form.querySelector('[data-mer-cancel]').onclick = showRows;
      let newId;
      form.onsubmit = event => {
        event.preventDefault();
        if (!row) newId ??= crypto.randomUUID();
        save(form, row, newId);
      };
      form.elements.name.focus();
    }

    async function removePhoto(bucket, path) {
      if (!path) return;
      try {
        await bucket.remove([path]);
      } catch {
        // The published merchant still points to the saved image.
      }
    }

    async function save(form, row, newId) {
      const fieldset = form.querySelector('fieldset');
      if (fieldset.disabled) return;
      const fields = new FormData(form);
      const read = name => fields.get(name)?.trim() || '';
      const split = name => unique(read(name).split(/[,，、]/).map(value => value.trim()));
      const feedback = form.querySelector('[data-mer-feedback]');
      const boat = read('type') === 'boat';
      const payload = {
        type: read('type'),
        name: read('name'),
        region: read('region'),
        address: read('address'),
        hours: read('hours'),
        whatsapp: read('whatsapp').replace(/\D/g, ''),
        offer_text: read('offer_text'),
        tags: split('tags').filter(tag => !HIDDEN_TAGS.has(tag)),
        departure: boat ? read('departure') : '',
        methods: boat ? split('methods') : [],
        is_active: fields.has('active')
      };
      if (!payload.name || !payload.region) {
        feedback.textContent = '請填寫商戶名稱同地區';
        return;
      }
      if (read('whatsapp') && !/^[1-9]\d{7,14}$/.test(payload.whatsapp)) {
        feedback.textContent = '請輸入連國際區號嘅 WhatsApp 號碼';
        return;
      }
      if (hasDetails) {
        for (const [field, label] of [['facebook_url', 'Facebook'], ['instagram_url', 'Instagram']]) {
          const raw = read(field);
          const url = httpsUrl(raw);
          if (raw && !url) {
            feedback.textContent = `請輸入以 https:// 開頭嘅有效 ${label} 網址`;
            return;
          }
          payload[field] = url || null;
        }
        for (const [field, min, label] of [['price_from', 0, '每位起價'], ['capacity', 1, '載客量']]) {
          const raw = boat ? read(field) : '';
          const number = Number(raw);
          if (raw && (!/^\d+$/.test(raw) || number < min || number > 2147483647)) {
            feedback.textContent = `請輸入有效嘅${label}（${min} 至 2147483647 之間嘅整數）`;
            return;
          }
          payload[field] = raw ? number : null;
        }
        payload.departure_pier = boat ? read('departure_pier') || null : null;
        payload.trip_types = boat ? split('trip_types') : [];
        payload.specialties = boat ? [] : split('specialties');
      }
      const file = fields.get('photo');
      let bucket;
      let uploadedPath;
      fieldset.disabled = true;
      feedback.textContent = '儲存中…';
      try {
        if (file?.name) {
          const origExt = PHOTO_TYPES[file.type];
          if (!origExt || !file.size || file.size > PHOTO_LIMIT) {
            throw new Error('請揀 5 MB 以內嘅 JPG、PNG 或 WebP 相片');
          }
          let ready = file;
          try {
            let bmp, u = null;
            try { bmp = await createImageBitmap(file, {imageOrientation: 'from-image'}); }
            catch (_) {
              u = URL.createObjectURL(file);
              try { bmp = await new Promise((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = bad; im.src = u; }); }
              finally { URL.revokeObjectURL(u); }
            }
            const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
            if (w0 && h0) {
              const k = Math.min(1, 1280 / Math.max(w0, h0));
              const cv = document.createElement('canvas');
              cv.width = Math.max(1, Math.round(w0 * k));
              cv.height = Math.max(1, Math.round(h0 * k));
              cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
              if (bmp.close) bmp.close();
              let mime = 'image/webp';
              let blob = await new Promise(ok => cv.toBlob(ok, mime, 0.82));
              if (!blob || blob.type !== 'image/webp') {
                mime = 'image/jpeg';
                blob = await new Promise(ok => cv.toBlob(ok, mime, 0.82));
              }
              if (blob && blob.size < file.size) ready = new File([blob], 'photo.' + (PHOTO_TYPES[mime] || 'jpg'), {type: mime});
            }
          } catch (_) {}
          const extension = PHOTO_TYPES[ready.type] || origExt;
          bucket = client.storage.from(BUCKET);
          const path = crypto.randomUUID() + '.' + extension;
          const {error} = await bucket.upload(path, ready, {cacheControl: '31536000', contentType: ready.type, upsert: false});
          if (error) throw error;
          uploadedPath = path;
          payload.photo_url = bucket.getPublicUrl(path).data.publicUrl;
        }
        const table = client.from('merchants');
        const query = row ? table.update(payload).eq('id', row.id).eq('updated_at', row.updated_at)
          : table.insert({...payload, id: newId});
        const {error, status} = await query.select('id').single();
        if (error) {
          // Keep the upload when a transport failure leaves the write outcome unknown.
          if (uploadedPath && status >= 400 && status < 500) await removePhoto(bucket, uploadedPath);
          throw error;
        }
        if (uploadedPath && row) {
          const previous = photoFor(row, serviceUrl).slice(photoPrefix(serviceUrl).length);
          if (/^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(previous)) await removePhoto(bucket, previous);
        }
        notify('已儲存商戶');
        if (panel.isConnected) await refresh();
      } catch (error) {
        feedback.textContent = ['PGRST116', '23505'].includes(error.code)
          ? '商戶資料已更新，請重新載入商戶頁再編輯'
          : '儲存失敗：' + error.message;
      } finally {
        fieldset.disabled = false;
      }
    }

    refresh();
  }

  function openBoat(boatId) {
    if (!boatId) return;
    pendingBoatId = boatId;
    if (typeof window.switchView === 'function') window.switchView('shops');
    if (pendingBoatId && typeof activeOpenBoat === 'function') {
      const id = pendingBoatId;
      pendingBoatId = null;
      activeOpenBoat(id);
    }
  }

  window.merchantsLib = {renderDirectory, renderAdmin, openBoat};
})();
