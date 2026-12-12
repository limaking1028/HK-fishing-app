(() => {
  'use strict';

  const TYPES = {boat: '船家資料', shop: '店舖資料'};
  const BOAT_SECTIONS = [
    ['vessel', '🚤', '船隻', true],
    ['fee', '💰', '收費', true],
    ['boarding_place', '📍', '上落船地點', true],
    ['boarding_time', '🕘', '上落船時間'],
    ['fishing_area', '🗺️', '釣點', true],
    ['included', '✅', '已包'],
    ['bring', '🧳', '自備']
  ];
  const BOAT_NOTES = '其他船家資料';
  const AREA_HINT = '只填大概海域，唔好填準確位置';
  const REGIONS = ['香港島', '九龍', '新界', '西貢', '屯門'];
  const BUCKET = 'merchant-photos';
  const PHOTO_TYPES = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp'};
  const PHOTO_LIMIT = 5 * 1024 * 1024;
  const COLUMNS = 'id,type,name,region,address,hours,whatsapp,tags,photo_url,offer_text,departure,methods,is_active,updated_at';
  const DETAIL_COLUMNS = 'facebook_url,instagram_url,price_from,departure_pier,trip_types,capacity,specialties';
  const PAGE_SIZE = 200;
  const HIDDEN_TAGS = new Set(['優惠', '尊享商戶', '推薦商戶']);
  const HK_DATE = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Hong_Kong', dateStyle: 'short'});

  async function readRows(client, hasDetails = true) {
    const rows = [];
    const columns = hasDetails ? COLUMNS + ',' + DETAIL_COLUMNS : COLUMNS;
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const {data, error} = await client.from('merchants').select(columns)
        .order('region').order('created_at', {ascending: false})
        .order('id').range(offset, offset + PAGE_SIZE - 1);
      if (error) {
        if (hasDetails && ['42703', 'PGRST204'].includes(error.code)) return readRows(client, false);
        throw error;
      }
      rows.push(...data);
      if (data.length < PAGE_SIZE) break;
    }
    return {rows, hasDetails};
  }

  const unique = values => [...new Set(values.filter(Boolean))];
  const tagsFor = row => (row.tags || []).filter(tag => tag && !HIDDEN_TAGS.has(tag.trim()));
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

  function readBoatOffer(text = '') {
    const offer = {boat_notes: ''};
    let section = 'boat_notes';
    const lines = text.split(/\r\n?|\n/);
    const normalizeHeading = heading => heading.replace(/[\uFE0F\s]/g, '');
    const headings = lines.map((line, index) => {
      const [, heading, inline = ''] = line.match(/^([^:：]*)(?:[:：]([\s\S]*))?$/);
      const normalized = normalizeHeading(heading);
      return {
        emoji: BOAT_SECTIONS.find(([, icon, label]) => normalized === normalizeHeading(icon + label)),
        plain: (index === 0 || !lines[index - 1].trim())
          ? BOAT_SECTIONS.find(([, , label]) => normalized === label)
          : undefined,
        inline: inline.trim()
      };
    });
    const hasEmojiHeading = headings.some(({emoji}) => emoji);
    const headingFor = ({emoji, plain}) => {
      const match = hasEmojiHeading ? emoji : plain;
      return match && !Object.hasOwn(offer, match[0]) ? match : undefined;
    };
    for (const [index, line] of lines.entries()) {
      if ((index === 0 || !lines[index - 1].trim()) &&
          normalizeHeading(line) === BOAT_NOTES && !headings.slice(index + 1).some(headingFor)) {
        offer.boat_notes += lines.slice(index + 1).join('\n');
        break;
      }
      const match = headingFor(headings[index]);
      if (match) {
        const {inline} = headings[index];
        section = match[0];
        offer[section] = inline ? inline + '\n' : '';
        continue;
      }
      offer[section] += line + '\n';
    }
    return offer;
  }

  function renderAdmin(panel, {client, serviceUrl, escape, notify}) {
    let rows = [];
    let hasDetails;
    let type = 'boat';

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
      const visibleRows = rows.filter(row => row.type === type);
      panel.innerHTML = `
        <nav class="row mer-sections" aria-label="商戶類型">
          ${Object.entries(TYPES).map(([key, label]) =>
            `<button class="btn ${key === type ? 'pri' : ''}" type="button" data-mer-type="${key}" aria-pressed="${key === type}">${label}</button>`).join('')}
        </nav>
        <button class="btn pri" type="button" data-mer-add>加商戶</button>
        ${visibleRows.length ? `<div class="tw"><table class="t">
          <thead><tr><th>名稱</th><th>地區</th><th>狀態</th><th>操作</th></tr></thead>
          <tbody>${visibleRows.map(row => `<tr>
            <td data-l="名稱">${escape(row.name)}</td>
            <td data-l="地區">${escape(row.region)}</td>
            <td data-l="狀態">${row.is_active ? '啟用' : '停用'}</td>
            <td data-l="操作"><button class="btn sm" type="button" data-mer-edit>編輯</button></td>
          </tr>`).join('')}</tbody></table></div>` : '<p>未有商戶</p>'}`;
      panel.querySelectorAll('[data-mer-type]').forEach(button => {
        button.onclick = () => {
          type = button.dataset.merType;
          showRows();
          panel.querySelector('[aria-pressed="true"]').focus();
        };
      });
      panel.querySelector('[data-mer-add]').onclick = () => showForm(null);
      panel.querySelectorAll('[data-mer-edit]').forEach((button, index) => {
        button.onclick = () => showForm(visibleRows[index]);
      });
    }

    function showForm(row) {
      const boat = type === 'boat';
      const offer = boat ? readBoatOffer(row?.offer_text ?? '') : {};
      const value = name => escape(offer[name]?.trim() ?? row?.[name] ?? '');
      const field = (name, label, attrs = '') =>
        `<label class="f" for="mer-${name}">${label}</label>
          <input id="mer-${name}" name="${name}" value="${value(name)}" ${attrs}>`;
      const area = (name, label) => `<label class="f" for="mer-${name}">${label}</label>
        <textarea id="mer-${name}" name="${name}" rows="2">${value(name)}</textarea>`;
      const photoUrl = row ? photoFor(row, serviceUrl) : '';
      const updated = dateFor(row?.updated_at);
      panel.innerHTML = `
        <h2>${row ? '編輯商戶' : '加商戶'}</h2>
        <form${boat ? ' novalidate' : ''}>
          <fieldset style="border:0;padding:0;margin:0;min-width:0">
            <div class="grid two">
              <div>${field('name', '名稱', 'required maxlength="120"')}</div>
              <div>${field('region', '地區', 'required maxlength="80" list="mer-regions"')}
                <datalist id="mer-regions">${REGIONS.map(region => `<option value="${region}"></option>`).join('')}</datalist></div>
              <div>${field('whatsapp', 'WhatsApp（連國際區號）', 'type="tel"')}</div>
              ${hasDetails ? `<div>${field('facebook_url', 'Facebook 網址', 'type="text" inputmode="url" placeholder="https://"')}</div>
                <div>${field('instagram_url', 'Instagram 網址', 'type="text" inputmode="url" placeholder="https://"')}</div>` : ''}
              <div>${field('address', '地址')}</div>
              <div>${area('hours', '營業時間')}</div>
              ${boat ? '' : `<div><label class="f" for="mer-offer_text">店舖資料（會顯示喺詳情頁）</label>
                <textarea id="mer-offer_text" name="offer_text" rows="10">${value('offer_text')}</textarea></div>`}
              <div><label class="f" for="mer-tags">標籤（用逗號分隔）</label>
                <input id="mer-tags" name="tags" value="${escape(tagsFor(row || {}).join('、'))}"></div>
              ${boat ? `<div>${field('departure', '出發地點')}</div>
                <div><label class="f" for="mer-methods">釣魚方式（用逗號分隔）</label>
                  <input id="mer-methods" name="methods" value="${escape((row?.methods || []).join('、'))}"></div>` : ''}
              ${hasDetails ? (boat ? `
                <div>${field('price_from', '參考價（港幣，每位起價）', 'type="text" inputmode="numeric"')}</div>
                <div>${field('departure_pier', '出發碼頭', 'type="text"')}</div>
                <div><label class="f" for="mer-trip_types">出海類型（用逗號分隔）</label>
                  <input id="mer-trip_types" name="trip_types" type="text" value="${escape((row?.trip_types || []).join('、'))}"></div>
                <div>${field('capacity', '載客量（人）', 'type="text" inputmode="numeric"')}</div>` : `
                <div><label class="f" for="mer-specialties">主打（用逗號分隔）</label>
                  <input id="mer-specialties" name="specialties" type="text" value="${escape((row?.specialties || []).join('、'))}"></div>`) : ''}
              <div><label class="f" for="mer-photo-file">商戶授權相片（JPG、PNG 或 WebP，最多 5 MB）</label>
                ${photoUrl ? `<img src="${escape(photoUrl)}" alt="現有相片" width="120" style="display:block;height:auto">` : ''}
                <input id="mer-photo-file" name="photo" type="file" accept="${Object.keys(PHOTO_TYPES).join(',')}"></div>
              <div><label for="mer-active"><input id="mer-active" name="active" type="checkbox"${row?.is_active !== false ? ' checked' : ''}> 啟用商戶</label></div>
            </div>
            ${boat ? `<section class="mer-boat-details" aria-labelledby="mer-boat-heading">
              <h3 id="mer-boat-heading">船家資料</h3>
              <div class="grid two">
                ${BOAT_SECTIONS.map(([name, , label, required]) => {
                  const hint = name === 'fishing_area';
                  return `<div><label class="f" for="mer-${name}">${label}${required ? '（必填）' : ''}</label>
                    <textarea id="mer-${name}" name="${name}" rows="2" ${required ? 'required' : ''}
                      ${hint ? `placeholder="${AREA_HINT}" aria-describedby="mer-area-hint"` : ''}>${value(name)}</textarea>
                    ${hint ? `<small id="mer-area-hint" class="hint">${AREA_HINT}</small>` : ''}</div>`;
                }).join('')}
                ${offer.boat_notes.trim() ? `<div>${area('boat_notes', '其他現有船家資料')}</div>` : ''}
              </div>
            </section>` : ''}
            ${updated ? `<p>資料最後更新：${updated}</p>` : ''}
            <div class="row"><button class="btn" type="button" data-mer-cancel>返回商戶列表</button>
              <button class="btn pri" type="submit">儲存商戶</button></div>
          </fieldset>
          <p data-mer-feedback role="status"></p>
        </form>`;
      const form = panel.querySelector('form');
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
      const name = read('name');
      const region = read('region');
      if (!name || !region) {
        feedback.textContent = '請填寫商戶名稱同地區';
        return;
      }
      const boat = type === 'boat';
      const missing = boat ? BOAT_SECTIONS.filter(([name, , , required]) => required && !read(name)) : [];
      if (missing.length) {
        feedback.textContent = '請填寫船家必填資料：' + missing.map(([, , label]) => label).join('、');
        return;
      }
      const notes = read('boat_notes');
      const offerText = boat ? BOAT_SECTIONS
        .map(([name, icon, label]) => read(name) && `${icon} ${label}\n${read(name)}`)
        .concat(notes && `${BOAT_NOTES}\n${notes}`).filter(Boolean).join('\n\n') : read('offer_text');
      const payload = {
        type,
        name,
        region,
        address: read('address'),
        hours: read('hours'),
        whatsapp: read('whatsapp').replace(/\D/g, ''),
        offer_text: offerText,
        tags: split('tags').filter(tag => !HIDDEN_TAGS.has(tag)),
        departure: boat ? read('departure') : '',
        methods: boat ? split('methods') : [],
        is_active: fields.has('active')
      };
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
          const extension = PHOTO_TYPES[file.type];
          if (!extension || !file.size || file.size > PHOTO_LIMIT) {
            throw new Error('請揀 5 MB 以內嘅 JPG、PNG 或 WebP 相片');
          }
          bucket = client.storage.from(BUCKET);
          const path = crypto.randomUUID() + '.' + extension;
          const {error} = await bucket.upload(path, file, {contentType: file.type, upsert: false});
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

  window.merchantsLib = {renderAdmin};
})();
