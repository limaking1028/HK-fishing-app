(() => {
  'use strict';

  const key = 'hkf-text-size';
  const levels = [
    { label: '標準', scale: '100%' },
    { label: '大', scale: '115%' },
    { label: '特大', scale: '130%' }
  ];
  let level = 0;
  try {
    const saved = levels.findIndex(item => item.scale === localStorage.getItem(key));
    if (saved >= 0) level = saved;
  } catch {
    // The control still works when storage is unavailable.
  }

  function mount(body) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hkf-text-size filter-chip';
    function paint() {
      const { label, scale } = levels[level];
      body.style.setProperty('--hkf-text-scale', parseInt(scale, 10) / 100);
      button.textContent = '字體 A · ' + label;
      button.setAttribute('aria-label', '字體 A，目前' + label + '，按一下切換');
    }
    button.onclick = () => {
      level = (level + 1) % levels.length;
      try { localStorage.setItem(key, levels[level].scale); } catch {}
      paint();
    };
    paint();
    body.prepend(button);
  }

  window.hkfTextSize = { mount };
})();
