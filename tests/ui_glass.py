"""Viewport blur and screenshot-based contrast checks for the strong glass views."""
from functools import lru_cache
from io import BytesIO
from math import ceil, floor
import re

from PIL import Image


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


def measure_glass_contrast(page, selectors, *, whole_view=False):
    """Hide glyphs and shadows while preserving backdrop filters, gradients and currentColor borders."""
    original_scroll = page.evaluate('scrollY')
    positions = [original_scroll]
    if whole_view:
        scroll_end, stride = page.evaluate("""() => [
          Math.max(0, Math.ceil(document.scrollingElement.scrollHeight - innerHeight)),
          Math.max(1, Math.floor(document.getElementById('bottom-nav').getBoundingClientRect().top -
            document.getElementById('header').getBoundingClientRect().bottom - 40))
        ]""")
        positions = sorted({*range(0, scroll_end + 1, stride), scroll_end})
    samples = []
    try:
        for y in positions:
            if whole_view:
                page.evaluate("y => window.scrollTo({top:y, behavior:'instant'})", y)
            text = page.evaluate("""selectors => {
              const header = document.getElementById('header'), nav = document.getElementById('bottom-nav');
              const candidates = new Map();
              for (const match of document.querySelectorAll(selectors)) {
                const walker = document.createTreeWalker(match, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                  const node = walker.currentNode, el = node.parentElement;
                  if (!node.textContent.trim() || candidates.has(node) || el.closest('svg,[aria-hidden=true]')) continue;
                  const style = getComputedStyle(el);
                  if (style.visibility !== 'visible' || !el.getClientRects().length) continue;
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  const top = header?.contains(el) || nav?.contains(el) ? 0 : Math.max(0, header?.getBoundingClientRect().bottom ?? 0);
                  const bottom = header?.contains(el) || nav?.contains(el) ? innerHeight : Math.min(innerHeight, nav?.getBoundingClientRect().top ?? innerHeight);
                  const rects = [...range.getClientRects()].filter(r => r.width >= 1 && r.height >= 1 &&
                    r.top >= top - 1 && r.bottom <= bottom + 1 && r.right > 0 && r.left < innerWidth)
                    .map(r => [Math.max(0, r.left), Math.max(top, r.top), Math.min(innerWidth, r.right), Math.min(bottom, r.bottom)]);
                  if (rects.length) candidates.set(node, {
                    name:el.id || [...el.classList].join('.') || match.id || [...match.classList].join('.') || el.tagName,
                    text:node.textContent.trim(), color:style.color, rects
                  });
                }
              }
              return [...candidates.values()];
            }""", selectors)
            if not text:
                continue
            hidden = page.add_style_tag(content="""
              * { -webkit-text-fill-color: transparent !important; text-shadow: none !important;
                  text-decoration-color: transparent !important; }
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
            page.evaluate("y => window.scrollTo({top:y, behavior:'instant'})", original_scroll)
    assert samples, selectors
    return min(samples)
