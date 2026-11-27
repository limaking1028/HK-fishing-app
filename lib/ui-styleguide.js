const tokenGroups = {
  '色板・海景': ['--glass-bg', '--glass-bg-strong', '--glass-dark-bg', '--glass-dark-bg-strong', '--glass-border',
    '--glass-line', '--ui-text', '--ui-muted', '--ui-on-dark', '--ui-teal', '--ui-orange', '--ui-gold',
    '--ui-focus', '--ui-tide-rise', '--ui-tide-fall', '--ui-tide-read-line', '--ui-ocean', '--ui-deep', '--ui-hero-shade', '--ui-hero-image', '--ui-hero-alternate',
    '--ui-medal-gold', '--ui-medal-silver', '--ui-medal-bronze'],
  '字級': ['--ui-small', '--ui-body', '--ui-heading', '--ui-number'],
  '圓角': ['--glass-radius-sm', '--glass-radius-md', '--glass-radius-lg', '--glass-radius-pill'],
  '陰影': ['--glass-shadow', '--glass-shadow-nav'],
  '間距・觸控・模糊': ['--ui-space-1', '--ui-space-2', '--ui-space-3', '--ui-space-4', '--ui-space-6',
    '--ui-target', '--glass-blur']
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

function componentsHtml(boards, entryHtml) {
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
      <button type="button" class="ui-glass-card ui-glass-dark ui-quick-action" data-component="quick-action">
        快速釣魚 <span class="ui-link-chevron" aria-hidden="true">›</span>
      </button>
      <div class="ui-home-shortcuts">
        <button type="button" class="ui-glass-card ui-entry-tile" data-component="entry-tile">
          <svg class="ui-home-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>
          釣點地圖
        </button>
      </div>
      <button type="button" class="ui-glass-card ui-view-link" data-component="view-link">
        我的行程 <span class="ui-link-chevron" aria-hidden="true">›</span>
      </button>
      <button type="button" class="ui-view-back" data-component="view-back">‹ 返回</button>
      <div data-component="navigation"></div>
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

export function renderStyleguide({ boards, nav, entryHtml }) {
  const guide = document.createElement('main');
  guide.id = 'ui-styleguide';
  guide.innerHTML = `<h1>設計樣板</h1><p>樣板示範</p>
    <h2>設計變數</h2>
    ${Object.entries(tokenGroups).map(([group, names]) =>
      '<h3>' + group + '</h3><ul class="ui-token-list">' + names.map(name => tokenHtml(name, group)).join('') + '</ul>').join('')}
    <section data-variant="glass"><h2>玻璃元件</h2>${componentsHtml(boards, entryHtml)}</section>
    <section class="ui-no-blur" data-variant="fallback"><h2>無模糊元件</h2>${componentsHtml(boards, entryHtml)}</section>`;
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
  document.body.append(guide);
}
