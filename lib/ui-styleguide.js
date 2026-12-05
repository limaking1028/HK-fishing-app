const tokenGroups = {
  '色板・海景': ['--glass-bg', '--glass-bg-strong', '--glass-dark-bg', '--glass-dark-bg-strong', '--glass-border',
    '--glass-line', '--ui-text', '--ui-muted', '--ui-on-dark', '--ui-teal', '--ui-orange', '--ui-gold',
    '--ui-focus', '--ui-tide-rise', '--ui-tide-fall', '--ui-tide-read-line', '--ui-ocean', '--ui-deep', '--ui-hero-shade', '--ui-home-hero-shade', '--ui-hero-image', '--ui-hero-alternate',
    '--ui-medal-gold', '--ui-medal-silver', '--ui-medal-bronze', '--ui-medal-gold-text', '--ui-accent-label',
    '--ui-stats-glass', '--ui-stats-inset', '--ui-record-glass', '--ui-danger', '--ui-weather-alert',
    '--ui-weather-good', '--ui-weather-good-bg'],
  '字級': ['--ui-small', '--ui-body', '--ui-heading', '--ui-number'],
  '圓角': ['--glass-radius-sm', '--glass-radius-md', '--glass-radius-lg', '--glass-radius-pill'],
  '陰影': ['--glass-shadow', '--glass-shadow-nav'],
  '間距・觸控・模糊': ['--ui-space-1', '--ui-space-2', '--ui-space-3', '--ui-space-4', '--ui-space-6',
    '--ui-target', '--glass-blur'],
  '強玻璃': ['--glass-strong-bg', '--glass-strong-dark-bg', '--glass-strong-solid', '--glass-strong-blur',
    '--glass-strong-saturation', '--glass-strong-filter', '--glass-strong-border', '--glass-strong-highlight',
    '--glass-strong-shadow', '--glass-strong-text', '--glass-strong-muted', '--glass-strong-accent',
    '--glass-strong-text-shadow', '--glass-strong-scene', '--glass-strong-glaze', '--glass-strong-active',
    '--glass-strong-hero-glaze', '--glass-strong-metric', '--glass-strong-kpi',
    '--glass-strong-sheet', '--glass-strong-field-bg', '--glass-strong-field-text']
};

function tokenHtml(name, group) {
  let preview = '';
  if (group === '色板・海景') {
    preview = '<span class="ui-swatch" style="--swatch:var(' + name + ') center/cover"></span>';
  } else if (group === '字級') {
    preview = '<span style="display:block;font-size:var(' + name + ')">釣港</span>';
  } else if (group === '圓角' || group === '陰影') {
    const property = group === '圓角' ? 'border-radius' : 'box-shadow';
    preview = '<span class="ui-swatch" style="--swatch:var(--ui-ocean);' + property + ':var(' + name + ')"></span>';
  }
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return '<li class="ui-specimen">' + preview + '<b>' + name + '</b><br>'
    + (value.startsWith('url(') ? '' : value) + '</li>';
}

function componentsHtml({boards, entryHtml, heroHtml, shortcutsHtml, weatherIcon}) {
  const catches = [
    { user: '釣友 A', species: '黑鱲', weight: 3.4 },
    { user: '釣友 B', species: '黃腳鱲', weight: 2.6 },
    { user: '釣友 C', species: '連尖', weight: 2.034 },
    { user: '釣友 D', species: '黑鱲', weight: 1.286, isMine: true }
  ];
  const entries = catches.map((entry, i) =>
    entryHtml('biggest', entry, i + 1, false, null));
  return `<div class="ui-guide-components">
    <section class="ui-glass-card" data-component="card">
      <b>玻璃卡片</b><p>釣友 A</p>
    </section>
    <div class="ui-seg ui-glass-blur" role="group" aria-label="排行榜類別示範" data-component="segmented">
      ${Object.values(boards).map((title, i) =>
        '<button type="button" class="ui-seg-btn" aria-pressed="' + (i === 0) + '">' + title + '</button>').join('')}
    </div>
    <div class="ui-p2-specimens">
      <h3>首頁同頁面入口</h3>
      <div data-component="quick-action">${heroHtml}</div>
      <div class="ui-home-shortcuts" data-component="entry-tile">${shortcutsHtml}</div>
      <section class="ui-glass-card ui-home-summary" data-component="weather-summary">
        <h4 class="ui-home-heading">今日天氣潮汐</h4>
        <div class="ui-weather-samples">${Object.entries({sun:'晴', cloud:'多雲', rain:'雨', moon:'夜晚'})
          .map(([kind, label]) => '<span class="ui-weather-sample">' + weatherIcon(kind) + label + '</span>').join('')}</div>
      </section>
      <button type="button" class="ui-glass-card ui-view-link" data-component="view-link">
        我的行程 <span class="ui-link-chevron" aria-hidden="true">›</span>
      </button>
      <button type="button" class="ui-view-back" data-component="view-back">‹ 返回</button>
      <div data-component="navigation"></div>
    </div>
    <div class="ui-p3-specimens">
      <h3>我的、記錄同行程</h3>
      <div class="stats-row" data-component="metric-card">
        <div class="stat-card ui-glass-card"><div class="stat-value">12</div><div class="stat-label">總魚獲</div></div>
        <div class="stat-card ui-glass-card"><div class="stat-value">4</div><div class="stat-label">魚種數</div></div>
      </div>
      <section class="record-section ui-glass-card" data-component="record-field">
        <label class="form-label">重量 <span class="req">*</span><input class="form-input" type="number" inputmode="decimal" placeholder="0.0"></label>
      </section>
      <section class="trip-detail-header ui-glass-card" data-component="trip-summary">
        <h4 class="trip-detail-title">行程詳情</h4>
        <div class="trip-stats-grid">
          <div class="trip-stat-box ui-glass-card"><div class="trip-stat-num">45</div><div class="trip-stat-label">分鐘</div></div>
          <div class="trip-stat-box ui-glass-card"><div class="trip-stat-num">2</div><div class="trip-stat-label">總魚獲</div></div>
          <div class="trip-stat-box ui-glass-card"><div class="trip-stat-num">1.2</div><div class="trip-stat-label">公斤</div></div>
        </div>
      </section>
      <section class="weather-card ui-glass-card" data-component="station-weather">
        <div class="weather-card-head"><span class="weather-card-name">鰂魚涌</span><span class="weather-card-area">港島東</span></div>
        <div class="weather-card-now">
          <div class="weather-card-icon">${weatherIcon('moon')}</div>
          <div><div class="weather-card-temp">24.2<span class="weather-card-temp-unit">°C</span></div><div class="weather-card-desc">天晴（夜間）</div></div>
          <div class="weather-card-score" data-rating="極佳"><div class="weather-card-score-val">95</div><div class="weather-card-score-lbl">極佳</div></div>
        </div>
      </section>
      <section class="ui-glass-card" data-component="map-location">
        <div class="loc-row"><span class="loc-icon">定位</span><div class="loc-text">
          <div class="loc-title">想知最近邊個站？</div><p class="loc-sub">開啟定位搵到你附近 3 個驗潮站</p>
        </div><button type="button" class="loc-btn">定位</button></div>
      </section>
    </div>
    <header class="ui-hero ui-hero-alt" data-component="hero"><b>海景頭圖</b></header>
    <div class="lb-podium" data-component="podium" aria-label="頒獎台示範">${entries.slice(0, 3).join('')}</div>
    <div data-component="rank">${entries[3]}</div>
    <div class="ui-hero" data-component="contest">
      <section class="lb-promo-card ui-glass-card ui-glass-dark ui-glass-blur">
        <h2>樣板釣魚賽</h2><p>樣板示範</p>
      </section>
    </div>
    <div class="settings-card ui-glass-card" data-component="setting">
      <button type="button" class="settings-row">
        <span class="settings-label">釣友名稱</span><span class="settings-value">釣友 A</span>
        <span class="settings-chevron" aria-hidden="true">›</span>
      </button>
      <label class="settings-row" data-component="switch">
        <span class="settings-label">匿名統計</span>
        <span class="settings-toggle">
          <input type="checkbox" role="switch" checked><span class="settings-switch-track"></span>
        </span>
      </label>
    </div>
  </div>`;
}

function strongGlassHtml(shortcutsHtml, fallback) {
  return `<div class="ui-strong-stage${fallback ? ' ui-no-blur' : ''}">
    <h3>${fallback ? '深藍後備' : '全屏海景上嘅玻璃'}</h3>
    <div class="ui-glass-card ui-glass-strong-card"><b>今日天氣潮汐</b></div>
    <div class="biggest-card ui-glass-card ui-glass-dark">
      <div class="biggest-card-header">我的最重紀錄</div>
      <div class="biggest-weight">2.0 <span>斤</span></div>
    </div>
    <div class="my-sub-tabs ui-seg" role="group" aria-label="我的分頁示範">
      <button type="button" class="ui-seg-btn" aria-pressed="true">魚獲記錄</button>
      <button type="button" class="ui-seg-btn" aria-pressed="false">魚種圖鑑</button>
      <button type="button" class="ui-seg-btn" aria-pressed="false">我的統計</button>
    </div>
    <div class="ui-home-shortcuts">${shortcutsHtml}</div>
    <div class="stats-row">
      <div class="stat-card ui-glass-card"><div class="stat-value">12</div><div class="stat-label">總魚獲</div></div>
      <div class="stat-card ui-glass-card"><div class="stat-value">4</div><div class="stat-label">魚種數</div></div>
    </div>
    <article class="catch-card ui-glass-card">
      <div class="catch-card-top">
        <div class="catch-fish-icon"><img src="photos/黑鱲.webp" alt="" loading="lazy"></div>
        <div class="catch-info"><div class="catch-species">黑鱲</div><div class="catch-meta">示範魚獲</div></div>
        <div class="catch-weight">2.0 斤</div>
      </div>
    </article>
  </div>`;
}

export function renderStyleguide({ nav, ...components }) {
  const guide = document.createElement('main');
  guide.id = 'ui-styleguide';
  guide.innerHTML = `<h1>設計樣板</h1><p>樣板示範</p>
    <h2>設計變數</h2>
    ${Object.entries(tokenGroups).map(([group, names]) =>
      '<h3>' + group + '</h3><ul class="ui-token-list">' + names.map(name => tokenHtml(name, group)).join('') + '</ul>').join('')}
    <details class="ui-strong-section"><summary>強玻璃</summary>
      ${strongGlassHtml(components.shortcutsHtml, false)}
      ${strongGlassHtml(components.shortcutsHtml, true)}
    </details>
    <section data-variant="glass"><h2>玻璃元件</h2>${componentsHtml(components)}</section>
    <section class="ui-no-blur" data-variant="fallback"><h2>無模糊元件</h2>${componentsHtml(components)}</section>`;
  guide.querySelectorAll('[data-component="navigation"]').forEach(slot => {
    const sample = nav.cloneNode(true);
    sample.removeAttribute('id');
    sample.setAttribute('aria-label', '底部導航示範');
    slot.append(sample);
  });
  guide.querySelectorAll('.ui-seg').forEach(group => {
    group.addEventListener('click', ({ target }) => {
      if (!target.matches('.ui-seg-btn')) return;
      group.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
      target.setAttribute('aria-pressed', 'true');
    });
  });
  document.title = '釣港｜設計樣板';
  document.documentElement.classList.add('ui-glass-strong');
  document.body.append(guide);
}
