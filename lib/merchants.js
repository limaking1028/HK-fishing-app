(() => {
  'use strict';

  const TYPES = {shop: '漁具店', boat: '船家'};
  const REGIONS = ['香港島', '九龍', '新界', '西貢', '屯門'];
  const RECRUIT_URL = 'https://m.me/61595029872121';
  const PLACEHOLDER = './assets/merchant-placeholder.webp';
  const BUCKET = 'merchant-photos';
  const PHOTO_TYPES = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp'};
  const PHOTO_LIMIT = 5 * 1024 * 1024;
  const COLUMNS = 'id,type,name,region,address,hours,whatsapp,tags,photo_url,offer_text,departure,methods,is_active';
  const PAGE_SIZE = 200;
  const HIDDEN_TAGS = new Set(['尊享商戶', '推薦商戶']);

  async function readRows(client, type) {
    if (!client && type) return [];
    const rows = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      let query = client.from('merchants').select(type ? COLUMNS : COLUMNS + ',updated_at');
      if (type) query = query.eq('type', type).eq('is_active', true);
      const {data, error} = await query.order('region').order('created_at', {ascending: false})
        .order('id').range(offset, offset + PAGE_SIZE - 1);
      if (error) {
        // The directory can ship before the migration has been applied.
        if (type && ['42P01', 'PGRST205'].includes(error.code)) return [];
        throw error;
      }
      rows.push(...data);
      if (data.length < PAGE_SIZE) break;
    }
    return type ? rows.filter(row => row.type === type && row.is_active === true) : rows;
  }

  const unique = values => [...new Set(values.filter(Boolean))];
  const tagsFor = row => (row.tags || []).filter(tag => tag && !HIDDEN_TAGS.has(tag.trim()));
  const photoPrefix = serviceUrl => serviceUrl + '/storage/v1/object/public/' + BUCKET + '/';
  const photoFor = (row, serviceUrl) => row.photo_url?.startsWith(photoPrefix(serviceUrl)) ? row.photo_url : '';
  function renderDirectory(view, title, {client, serviceUrl, escape, backButton}) {
    let list = null;
    const external = (href, label) =>
      `<a class="btn btn-primary mer-action" href="${escape(href)}" target="_blank" rel="noopener">${label}</a>`;

    function showPage(name, html, back) {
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
        <img class="mer-hero" src="./assets/lau-fau-shan.webp" alt="">
        <div class="mer-categories">
          ${Object.entries(TYPES).map(([type, label]) => `
            <button class="ui-glass-card mer-category" type="button" data-mer-type="${type}">
              <span>${label}</span><span aria-hidden="true">›</span>
            </button>`).join('')}
        </div>`);
      view.querySelectorAll('[data-mer-type]').forEach(button => {
        button.onclick = () => openList(button.dataset.merType);
      });
    }

    async function openList(type) {
      showPage(TYPES[type], '<p class="mer-status" role="status">載入中…</p>', showEntry);
      const status = view.querySelector('.mer-status');
      try {
        const rows = await readRows(client, type);
        if (!status.isConnected || !view.classList.contains('active')) return;
        list = {type, rows, region: '', departure: '', method: '', search: ''};
        showList();
      } catch {
        if (!status.isConnected || !view.classList.contains('active')) return;
        showPage(TYPES[type], `<section class="ui-glass-card mer-recruit">
          <p role="status">暫時未能載入商戶</p><button class="btn btn-primary mer-retry" type="button">再試一次</button>
        </section>`, showEntry);
        view.querySelector('.mer-retry').onclick = () => openList(type);
      }
    }

    function photo(row, className, lazy = false) {
      const src = photoFor(row, serviceUrl);
      return `<img class="${className}" src="${escape(src || PLACEHOLDER)}" alt="${src ? escape(row.name) : ''}"${lazy ? ' loading="lazy"' : ''}>`;
    }

    function usePlaceholderOnError() {
      view.querySelectorAll('.mer-card-photo, .mer-detail-photo').forEach(img => {
        img.addEventListener('error', () => {
          img.alt = '';
          img.src = PLACEHOLDER;
        }, {once: true});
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
      const departures = unique(rows.map(row => row.departure));
      const methods = unique(rows.flatMap(row => row.methods || []));
      const filters = type === 'shop'
        ? `<div class="mer-chips" role="group" aria-label="地區">
            ${['', ...regions].map(value => `<button type="button" class="mer-chip" data-mer-region="${escape(value)}"
              aria-pressed="${value === region}">${escape(value || '全部')}</button>`).join('')}
          </div>`
        : selectFilter('departure', '出發地點', departures) + selectFilter('method', '釣魚方式', methods);

      showPage(TYPES[type], `
        <div class="mer-filters">${filters}
          ${rows.length >= 20 ? `<label class="mer-field">搜尋商戶<input type="search" value="${escape(search)}"></label>` : ''}
        </div>
        <div class="mer-results"></div>`, showEntry);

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
      const {rows, region, departure, method, search} = list;
      const term = search.trim().toLocaleLowerCase();
      const shown = rows.filter(row => (!region || row.region === region)
        && (!departure || row.departure === departure)
        && (!method || row.methods?.includes(method))
        && (!term || [row.name, row.region, row.address, row.departure, ...tagsFor(row), ...(row.methods || [])]
          .some(value => value?.toLocaleLowerCase().includes(term))));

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
      results.innerHTML = shown.map(row => {
        const tags = tagsFor(row);
        return `<article class="ui-glass-card mer-card">
          ${photo(row, 'mer-card-photo', true)}
          <div class="mer-card-info">
            <h2>${escape(row.name)}</h2>
            <p>${escape(row.region)}</p>
            ${tags.length ? `<ul class="mer-tags">${tags.map(tag => `<li>${escape(tag)}</li>`).join('')}</ul>` : ''}
            <button class="btn btn-primary mer-action" type="button" data-mer-id="${escape(row.id)}">查看詳情</button>
          </div>
        </article>`;
      }).join('');
      usePlaceholderOnError();
      results.querySelectorAll('[data-mer-id]').forEach((button, index) => {
        button.onclick = () => showDetail(shown[index]);
      });
    }

    function showDetail(row) {
      const number = (row.whatsapp || '').replace(/\D/g, '');
      const mapUrl = row.address ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(row.address) : '';
      const field = (label, value) => `<div><dt>${label}</dt><dd>${escape(value || '未提供')}</dd></div>`;
      showPage(row.name, `
        <article class="ui-glass-card mer-detail">
          ${photo(row, 'mer-detail-photo')}
          <div class="mer-detail-info">
            <dl>${field('地區', row.region)}${field('地址', row.address)}${field('營業時間', row.hours)}
              ${row.offer_text ? field('優惠', row.offer_text) : ''}</dl>
            ${number ? external('https://wa.me/' + number, 'WhatsApp') : ''}
            ${mapUrl ? external(mapUrl, 'Google Maps 導航') : ''}
          </div>
        </article>`, () => showList(row.id));
      usePlaceholderOnError();
    }

    showEntry();
  }

  function renderAdmin(panel, {client, serviceUrl, escape, notify}) {
    let rows = [];

    async function refresh() {
      panel.innerHTML = '<p role="status">載入中…</p>';
      try {
        rows = await readRows(client);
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
              <div>${field('address', '地址')}</div>
              <div>${area('hours', '營業時間')}</div>
              <div>${area('offer_text', '優惠')}</div>
              <div><label class="f" for="mer-tags">標籤（用逗號分隔）</label>
                <input id="mer-tags" name="tags" value="${escape(tagsFor(row || {}).join('、'))}"></div>
              <div data-mer-boat>${field('departure', '出發地點')}</div>
              <div data-mer-boat><label class="f" for="mer-methods">釣魚方式（用逗號分隔）</label>
                <input id="mer-methods" name="methods" value="${escape((row?.methods || []).join('、'))}"></div>
              <div><label class="f" for="mer-photo-file">商戶授權相片（JPG、PNG 或 WebP，最多 5 MB）</label>
                ${photoUrl ? `<img src="${escape(photoUrl)}" alt="現有相片" width="120" style="display:block;height:auto">` : ''}
                <input id="mer-photo-file" name="photo" type="file" accept="${Object.keys(PHOTO_TYPES).join(',')}"></div>
              <div><label for="mer-active"><input id="mer-active" name="active" type="checkbox"${row?.is_active !== false ? ' checked' : ''}> 啟用商戶</label></div>
            </div>
            <div class="row"><button class="btn" type="button" data-mer-cancel>返回商戶列表</button>
              <button class="btn pri" type="submit">儲存商戶</button></div>
          </fieldset>
          <p data-mer-feedback role="status"></p>
        </form>`;
      const form = panel.querySelector('form');
      const showBoatFields = () => {
        form.querySelectorAll('[data-mer-boat]').forEach(field => {
          field.hidden = form.elements.type.value !== 'boat';
        });
      };
      showBoatFields();
      form.elements.type.onchange = showBoatFields;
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
      const payload = {
        type: read('type'),
        name: read('name'),
        region: read('region'),
        address: read('address'),
        hours: read('hours'),
        whatsapp: read('whatsapp').replace(/\D/g, ''),
        offer_text: read('offer_text'),
        tags: split('tags').filter(tag => !HIDDEN_TAGS.has(tag)),
        departure: read('type') === 'boat' ? read('departure') : '',
        methods: read('type') === 'boat' ? split('methods') : [],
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

  window.merchantsLib = {renderDirectory, renderAdmin};
})();
