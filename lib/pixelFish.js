// 魚形沿用釣港官網，字元位置只計一次。
(() => {
  const shapes = [
    `M -56 0 L -82 -24 L -75 -4 Q -47 -12 -25 -13 L -8 -31 Q 9 -21 16 -12 Q 36 -11 45 -4 L 83 -2 L 47 3 Q 37 13 9 15 L -10 25 L -7 14 Q -38 13 -56 4 L -82 24 L -75 5 Z`,
    `M -56 0 L -80 -28 L -74 -5 Q -44 -14 -22 -15 L -7 -34 L 4 -16 Q 39 -17 73 -3 Q 59 9 27 15 L 1 29 L 8 15 Q -30 15 -56 5 L -80 24 L -74 5 Z`,
    `M -38 0 Q -20 -8 18 -33 Q 18 -17 49 -5 L 64 -11 L 58 -3 L 58 3 L 64 11 L 49 5 Q 18 17 18 33 Q -20 8 -38 3 L -86 3 L -86 -2 Z`,
    `M -56 1 Q -35 -10 -23 -14 L -17 -23 L -7 -17 Q 15 -31 49 -25 Q 75 -22 74 -5 Q 74 14 53 20 Q 21 25 1 18 L -18 30 L -11 16 Q -38 12 -57 6 L -77 17 L -85 11 L -74 2 L -86 -12 L -79 -16 Z`,
    `M -57 0 Q -35 -12 -13 -16 Q -13 -26 -28 -35 Q -5 -34 4 -19 Q 43 -26 53 -6 L 74 -4 L 75 2 L 54 4 Q 45 15 21 16 L -1 29 L 5 16 Q -34 13 -57 5 L -79 19 L -86 15 L -75 3 L -86 -9 L -78 -16 Z`,
    // Hammerhead: the wide head bar and eyes at either end form the T.
    `M -60 0 Q -67 -7 -82 -30 Q -69 -29 -54 -11 Q -38 -19 -18 -18 L 0 -36 L 5 -18 Q 27 -17 43 -9 L 48 -27 L 68 -27 L 72 -19 L 70 20 L 64 28 L 47 27 L 43 9 Q 27 16 10 17 L -3 27 L -5 15 Q -34 17 -54 8 Q -67 22 -82 25 Q -70 12 -60 0 Z`,
    // Great white: pointed snout, tall dorsal fin, and crescent tail.
    `M -59 0 Q -71 -12 -83 -32 Q -71 -36 -53 -12 Q -34 -18 -14 -18 L 0 -36 L 8 -20 Q 32 -21 54 -12 L 78 -2 L 60 5 L 42 15 L 25 19 L 3 30 L 8 18 Q -31 17 -53 8 Q -68 30 -84 29 Q -71 14 -59 0 Z`,
  ];
  const glyphs = '.:+-=';
  const colors = ['#0a3a4a', '#0d4556', '#083241'];
  const frameInterval = 40;
  let silhouettes;

  function getSilhouettes() {
    if (silhouettes) return silhouettes;
    const ctx = document.createElement('canvas').getContext('2d');
    silhouettes = shapes.map(shape => {
      const path = new Path2D(shape);
      const points = [];
      for (let y = -36; y <= 32; y += 4) {
        for (let x = -88; x <= 84; x += 4) {
          if (!ctx.isPointInPath(path, x, y)) continue;
          const tone = ((x * 47 + y * 61) % 19 + 19) % 19 / 19;
          points.push({
            x, y,
            glyph: glyphs[Math.floor(tone * glyphs.length)],
            tail: Math.max(0, (24 - x) / 107)
          });
        }
      }
      return points;
    });
    return silhouettes;
  }

  function paintSolidFish(ctx, points, shape) {
    for (const {x, y} of points) {
      ctx.fillStyle = y < 0 ? '#138c9e' : '#2baab3';
      ctx.fillRect(x - 2, y - 2, 4, 4);
    }

    const eyes = shape === 5 ? [[60, -20], [60, 20]] : [[52, -7]];
    for (const [x, y] of eyes) {
      ctx.fillStyle = '#e6faff';
      ctx.fillRect(x - 4, y - 4, 8, 8);
      ctx.fillStyle = '#075766';
      ctx.fillRect(x, y - 4, 4, 4);
    }
  }

  window.initPixelFish = function initPixelFish(canvas, {
    innerCard = null, shapes = [0, 2, 4], solid = false, scale = 1, initialPhase = .55, verticalRange = .33
  } = {}) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return { destroy() {} };
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const school = getSilhouettes();
    let width = 0;
    let height = 0;
    let inner = null;
    let elapsed = 0;
    let lastFrame = 0;
    let frame = 0;
    let visible = false;
    let destroyed = false;

    function paint() {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, height);
      ctx.font = 'bold 7px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      shapes.forEach((shape, index) => {
        const phase = elapsed * (.40 - index * .035) + index * 2.17 + initialPhase;
        const verticalPhase = phase * 2 + index;
        const fishScale = solid
          ? Math.min(index === 0 ? 1.1 : 1, width / 260, height / 190)
          : Math.min(.54, Math.max(.36, width / 780 + (index - 1) * .05)) * 1.3 * scale;
        const radiusX = solid ? Math.max(0, width / 2 - 88 * fishScale)
          : scale === 1 ? width * .39 : Math.max(0, Math.min(width * .39, width / 2 - 92 * fishScale));
        const radiusY = solid ? Math.min(height * verticalRange, height / 2 - 38 * fishScale) : height * verticalRange;
        const x = width / 2 + Math.cos(phase) * radiusX;
        let y = height / 2 + Math.sin(verticalPhase) * radiusY;
        const angle = Math.atan2(2 * Math.cos(verticalPhase) * radiusY, -Math.sin(phase) * radiusX);
        const cos = Math.cos(angle) * fishScale;
        const sin = Math.sin(angle) * fishScale;
        if (!solid && scale !== 1) {
          // Keep the enlarged sprite inside the canvas as its tangent rotates.
          const inset = Math.min(height / 2, 84 * Math.abs(sin) + 43 * Math.abs(cos));
          y = Math.max(inset, Math.min(height - inset, y));
        }

        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle);
        ctx.scale(fishScale, fishScale);
        if (solid) {
          // Keep the dorsal fin above the belly when the shark swims left.
          if ((shape === 5 || shape === 6) && Math.cos(angle) < 0) ctx.scale(1, -1);
          ctx.globalAlpha = .72;
          paintSolidFish(ctx, school[shape], shape);
          ctx.restore();
          return;
        }

        ctx.fillStyle = colors[index];
        for (const point of school[shape]) {
          const wag = Math.sin(elapsed * 7 + point.x * .06 + index) * point.tail * 10;
          const py = point.y + wag;
          const gx = x + point.x * cos - py * sin;
          const gy = y + point.x * sin + py * cos;
          const overCard = inner && gx >= inner.left && gx <= inner.right && gy >= inner.top && gy <= inner.bottom;
          ctx.globalAlpha = overCard ? .45 : .55;
          ctx.fillText(point.glyph, point.x, py);
        }
        ctx.restore();
      });
    }

    function canAnimate() {
      return !destroyed && visible && !document.hidden && !motion.matches && canvas.isConnected;
    }

    function tick(now) {
      frame = 0;
      if (!canAnimate()) return;
      if (now - lastFrame >= frameInterval) {
        elapsed += Math.min(now - lastFrame, 80) / 1000;
        lastFrame = now;
        paint();
      }
      frame = requestAnimationFrame(tick);
    }

    function syncAnimation() {
      if (destroyed) return;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (canAnimate()) {
        lastFrame = performance.now();
        frame = requestAnimationFrame(tick);
      } else if (visible && !document.hidden && motion.matches) {
        paint();
      }
    }

    function resize() {
      if (destroyed) return;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const dpr = Math.min(devicePixelRatio, 1.5);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (innerCard) {
        const left = innerCard.offsetLeft - canvas.offsetLeft;
        const top = innerCard.offsetTop - canvas.offsetTop;
        inner = { left, top, right: left + innerCard.offsetWidth, bottom: top + innerCard.offsetHeight };
      }
      if (visible && !document.hidden) paint();
    }

    const sizes = new ResizeObserver(resize);
    sizes.observe(canvas);
    if (innerCard) sizes.observe(innerCard);
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      syncAnimation();
    });
    intersection.observe(canvas);
    document.addEventListener('visibilitychange', syncAnimation);
    motion.addEventListener('change', syncAnimation);

    return {
      destroy() {
        destroyed = true;
        if (frame) cancelAnimationFrame(frame);
        sizes.disconnect();
        intersection.disconnect();
        document.removeEventListener('visibilitychange', syncAnimation);
        motion.removeEventListener('change', syncAnimation);
      }
    };
  };
})();
