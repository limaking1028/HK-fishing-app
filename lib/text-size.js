(() => {
  'use strict';

  const key = 'hkf-text-size';
  const levels = [
    { label: '標準', scale: '100%' },
    { label: '大', scale: '115%' },
    { label: '特大', scale: '130%' }
  ];
  let level = 0;
  function readLevel() {
    try {
      const saved = localStorage.getItem(key);
      return Math.max(0, levels.findIndex(item => item.scale === saved));
    } catch {
      return level;
    }
  }

  function mount(body, controls = body) {
    if (!body) return;
    level = readLevel();
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hkf-text-size filter-chip';
    const status = document.createElement('span');
    status.className = 'hkf-text-size-status';
    status.setAttribute('aria-live', 'polite');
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
      status.textContent = '目前字體：' + levels[level].label;
    };
    paint();
    controls.prepend(button, status);
  }

  window.hkfTextSize = { mount };
})();
