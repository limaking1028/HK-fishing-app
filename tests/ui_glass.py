"""Viewport blur and screenshot-based contrast checks for the strong glass views."""
from functools import lru_cache
from io import BytesIO
from math import ceil, floor
import re

from PIL import Image


def open_my_settings(page):
    page.evaluate("switchView('my')")
    page.locator('#view-my.active .my-settings-btn').click()


def viewport_blurs(page):
    return page.evaluate("""() => {
      const inside = r => r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth &&
        r.bottom > 0 && r.top < innerHeight;
      const results = [];
      for (const el of document.querySelectorAll('body *')) {
        const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
        if (!inside(rect) || style.visibility !== 'visible') continue;
        const name = el.id || [...el.classList].join('.') || el.tagName;
        if ((style.backdropFilter || style.webkitBackdropFilter || 'none') !== 'none') results.push(name);
        for (const pseudo of ['::before', '::after']) {
          const layer = getComputedStyle(el, pseudo);
          if (layer.content === 'none' || layer.content === 'normal' ||
              (layer.backdropFilter || layer.webkitBackdropFilter || 'none') === 'none') continue;
          const height = parseFloat(layer.height), bottom = parseFloat(layer.bottom);
          const top = Number.isFinite(bottom) ? rect.bottom - bottom - height : rect.top + parseFloat(layer.top);
          if (inside({left:rect.left, right:rect.right, width:rect.width, height, top, bottom:top + height})) {
            results.push(name + pseudo);
          }
        }
      }
      return results;
    }""")


@lru_cache(maxsize=4096)
def luminance(channels):
    rgb = [channel / 255 for channel in channels]
    linear = [value / 12.92 if value <= .04045 else ((value + .055) / 1.055) ** 2.4 for value in rgb]
    return sum(value * weight for value, weight in zip(linear, (.2126, .7152, .0722)))


def background_quantiles(image, bounds):
    patch = image.crop(bounds)
    colors = patch.getcolors(patch.width * patch.height)
    ordered = sorted((luminance(rgb), count, rgb) for count, rgb in colors)
    thresholds = [ceil(patch.width * patch.height * fraction) for fraction in (.05, .95)]
    result = []
    seen = 0
    for light, count, rgb in ordered:
        seen += count
        while thresholds and seen >= thresholds[0]:
            thresholds.pop(0)
            result.append((light, rgb))
        if not thresholds:
            return result
    raise AssertionError(bounds)


def ratio_at_background(foreground, background):
    light, rgb = background
    *color, alpha = foreground
    effective = tuple(alpha * fg + (1 - alpha) * bg for fg, bg in zip(color, rgb))
    ink = luminance(effective)
    return (max(light, ink) + .05) / (min(light, ink) + .05)


def measure_glass_contrast(page, selectors, *, whole_view=False, overlay=None, scroller=None, svg=False):
    """Hide glyphs and shadows while preserving backdrop filters, gradients and currentColor borders."""
    # A toast can cover the sampled pixels while the underlying text still has a layout rectangle.
    page.locator('#toast.show').wait_for(state='hidden')
    page.evaluate('document.fonts.ready.then(() => true)')
    scroll = page.locator(scroller) if scroller else None
    original_scroll = scroll.evaluate('el => el.scrollTop') if scroll else page.evaluate('scrollY')
    positions = [original_scroll]
    if whole_view:
        scroll_end, stride = scroll.evaluate("""el => [
          Math.max(0, Math.ceil(el.scrollHeight - el.clientHeight)), Math.max(1, el.clientHeight - 40)
        ]""") if scroll else page.evaluate("""() => [
          Math.max(0, Math.ceil(document.scrollingElement.scrollHeight - innerHeight)),
          Math.max(1, Math.floor(document.getElementById('bottom-nav').getBoundingClientRect().top -
            document.getElementById('header').getBoundingClientRect().bottom - 40))
        ]""")
        positions = sorted({*range(0, scroll_end + 1, stride), scroll_end})

    def scroll_to(y):
        if scroll:
            scroll.evaluate("(el, y) => el.scrollTo({top:y, behavior:'instant'})", y)
        else:
            page.evaluate("y => window.scrollTo({top:y, behavior:'instant'})", y)

    samples = []
    try:
        for y in positions:
            if whole_view:
                scroll_to(y)
            page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
            text = page.evaluate("""({selectors, overlay, svg}) => {
              // Match screenshot(animations='disabled') before reading text bounds.
              for (const animation of document.getAnimations()) {
                if (Number.isFinite(animation.effect.getComputedTiming().endTime)) animation.finish();
              }
              const header = document.getElementById('header'), nav = document.getElementById('bottom-nav');
              const sheet = overlay && document.querySelector(overlay);
              const viewport = {left:0, right:innerWidth, top:0, bottom:innerHeight};
              const bodyTop = Math.max(0, header?.getBoundingClientRect().bottom ?? 0);
              const bodyBottom = Math.min(innerHeight, nav?.getBoundingClientRect().top ?? innerHeight);
              const dockAction = nav?.querySelector('.ui-nav-primary .nav-icon')?.getBoundingClientRect();
              const visibleAroundDock = r => !dockAction || r.bottom <= dockAction.top ||
                r.right <= dockAction.left || r.left >= dockAction.right;
              const tripBanner = document.querySelector('#active-trip-banner .active-trip-banner');
              const bannerBox = tripBanner?.getBoundingClientRect();
              const visibleAroundBanner = (r, el) => !bannerBox || tripBanner.contains(el) ||
                r.bottom <= bannerBox.top || r.top >= bannerBox.bottom ||
                r.right <= bannerBox.left || r.left >= bannerBox.right;
              const clipCache = new WeakMap();
              const clip = el => {
                if (!el || el === document.body) return viewport;
                if (clipCache.has(el)) return clipCache.get(el);
                const parent = clip(el.parentElement), style = getComputedStyle(el);
                const clipsX = el === sheet || /^(auto|hidden|scroll|clip)$/.test(style.overflowX);
                const clipsY = el === sheet || /^(auto|hidden|scroll|clip)$/.test(style.overflowY);
                const r = clipsX || clipsY ? el.getBoundingClientRect() : parent;
                const bounds = {
                  left:clipsX ? Math.max(parent.left, r.left) : parent.left,
                  right:clipsX ? Math.min(parent.right, r.right) : parent.right,
                  top:clipsY ? Math.max(parent.top, r.top) : parent.top,
                  bottom:clipsY ? Math.min(parent.bottom, r.bottom) : parent.bottom,
                };
                clipCache.set(el, bounds);
                return bounds;
              };
              const candidates = new Map();
              for (const match of document.querySelectorAll(selectors)) {
                const walker = document.createTreeWalker(match, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                  const node = walker.currentNode, el = node.parentElement;
                  if (!node.textContent.trim() || candidates.has(node) || el.closest('script, style, option')) continue;
                  if (overlay && !sheet?.contains(el)) continue;
                  if (el.closest('[aria-hidden=true]') && !el.closest('.ui-entry-label')) continue;
                  const inSvg = !!el.closest('svg');
                  if (inSvg && (!svg || !el.matches('text:not(.tide-event-symbol)'))) continue;
                  const box = el.getBoundingClientRect();
                  const bounds = clip(el);
                  const chrome = header?.contains(el) || nav?.contains(el);
                  const {left, right} = bounds;
                  const top = sheet || chrome ? bounds.top : Math.max(bounds.top, bodyTop);
                  const bottom = sheet || chrome ? bounds.bottom : Math.min(bounds.bottom, bodyBottom);
                  if (box.bottom < top - 1 || box.top > bottom + 1 || box.right < left - 1 || box.left > right + 1) continue;
                  // Chromium can report rectangles for descendants of a closed details.
                  let concealed = false;
                  for (let parent = el; parent; parent = parent.parentElement) {
                    if (parent.parentElement?.matches('details:not([open])') && parent.tagName !== 'SUMMARY') {
                      concealed = true;
                      break;
                    }
                  }
                  const style = getComputedStyle(el);
                  if (concealed || style.visibility !== 'visible' || !el.getClientRects().length) continue;
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  const rects = (inSvg ? [box] : [...range.getClientRects()])
                    .filter(r => r.width >= 1 && r.height >= 1 && r.top >= top - 1 && r.bottom <= bottom + 1 &&
                      r.left >= left - 1 && r.right <= right + 1 &&
                      (sheet || chrome || (visibleAroundDock(r) && visibleAroundBanner(r, el))))
                    .map(r => [Math.max(left, r.left), Math.max(top, r.top), Math.min(right, r.right), Math.min(bottom, r.bottom)]);
                  if (rects.length) candidates.set(node, {
                    name:el.id || [...el.classList].join('.') || match.id || [...match.classList].join('.') || el.tagName,
                    text:node.textContent.trim(), color:inSvg ? style.fill : style.color, rects
                  });
                }
              }
              return [...candidates.values()];
            }""", {'selectors': selectors, 'overlay': overlay, 'svg': svg})
            if not text:
                continue
            hidden = page.add_style_tag(content="""
              * { -webkit-text-fill-color: transparent !important; text-shadow: none !important;
                  text-decoration-color: transparent !important; }
              svg text { fill: transparent !important; stroke: transparent !important; }
            """)
            try:
                with Image.open(BytesIO(page.screenshot(animations='disabled', scale='css'))) as captured:
                    image = captured.convert('RGB')
                    for item in text:
                        color = tuple(map(float, re.findall(r'[\d.]+', item['color'])))
                        if len(color) == 3:
                            color += (1.0,)
                        for rect in item['rects']:
                            left, top, right, bottom = rect
                            bounds = (ceil(left), ceil(top), floor(right), floor(bottom))
                            if bounds[2] <= bounds[0] or bounds[3] <= bounds[1]:
                                continue
                            ratios = [ratio_at_background(color, bg) for bg in background_quantiles(image, bounds)]
                            samples.append((min(ratios), item['name'], item['text']))
            finally:
                hidden.evaluate('el => el.remove()')
    finally:
        if whole_view:
            scroll_to(original_scroll)
    assert samples, selectors
    return min(samples)
