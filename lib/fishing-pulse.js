/* ============================================================
 * lib/fishing-pulse.js — V1.9 全港今日釣況／出釣指數引擎與介面
 *
 * 核心能力（零冷啟動，全港統一以鰂魚涌 QUB 為基準，方便全港釣友討論）：
 *   1. 今日出釣指數（0–100）：天氣 65%（風級、降雨、氣壓、氣溫）＋ 潮汐潮差 35%（大潮／中潮／死流）
 *   2. 較昨日分數變化（透過 Open-Meteo past_days=1 ＋ 昨日潮差對比，唔除零唔誇張）
 *   3. 未來 7 日互動出釣指數柱狀條＋「本週最靚日」＋ 每日黃金潮時段
 *   4. 三級保底最旺公開公點（昨日最旺 ≥5條/≥2人 → 近30日最旺 ≥10條/≥3人 → 今日靚況推介公點）
 *   5. 全港近 30 日熱門魚獲 Top 3（達 ≥10條/≥3人自動解鎖實釣，否則顯示當月香港當造魚訊保底）
 * ============================================================ */
(function () {
  'use strict';

  const HK_BASE_STATION = { code: 'QUB', name_zh: '鰂魚涌', lat: 22.291, lng: 114.213 };
  const PULSE_CACHE_KEY = 'hk_fishing_pulse_cache_v1';
  const PULSE_TTL_MS = 10 * 60 * 1000;

  // 1–12 月香港常見岸釣當造魚訊（魚名全數對應 FISH_SPECIES 百科）
  const SEASONAL_HK_FISH = {
    1:  [{ species: '黑鱲', tag: '冬季當造' }, { species: '黃腳鱲', tag: '全年主力' }, { species: '泥鯭', tag: '岸邊常客' }],
    2:  [{ species: '黑鱲', tag: '立春旺季' }, { species: '黃腳鱲', tag: '岸邊常見' }, { species: '石狗公', tag: '礁邊穩陣' }],
    3:  [{ species: '沙鑽', tag: '回暖沙底' }, { species: '黃腳鱲', tag: '春潮活躍' }, { species: '泥鯭', tag: '新手易中' }],
    4:  [{ species: '沙鑽', tag: '春季高產' }, { species: '黃腳鱲', tag: '岸釣熱門' }, { species: '泥鯭', tag: '群游咬口' }],
    5:  [{ species: '泥鯭', tag: '夏初群游' }, { species: '連米', tag: '沙泥底旺' }, { species: '雞魚', tag: '碼頭常見' }],
    6:  [{ species: '泥鯭', tag: '全港高產' }, { species: '雞魚', tag: '夏季活躍' }, { species: '石狗公', tag: '礁邊穩中' }],
    7:  [{ species: '泥鯭', tag: '盛夏大群' }, { species: '沙鑽', tag: '淺灘覓食' }, { species: '石狗公', tag: '全天候有魚' }],
    8:  [{ species: '泥鯭', tag: '盛夏常客' }, { species: '雞魚', tag: '早晚咬口' }, { species: '青斑', tag: '石隙驚喜' }],
    9:  [{ species: '細鱗', tag: '秋風起旺' }, { species: '黃腳鱲', tag: '入秋轉肥' }, { species: '烏頭', tag: '港灣活躍' }],
    10: [{ species: '黃腳鱲', tag: '秋釣主力' }, { species: '細鱗', tag: '碼頭熱門' }, { species: '烏頭', tag: '群游覓食' }],
    11: [{ species: '黑鱲', tag: '秋冬轉旺' }, { species: '黃腳鱲', tag: '肥美高產' }, { species: '烏頭', tag: '海濱常客' }],
    12: [{ species: '黑鱲', tag: '冬季主角' }, { species: '黃腳鱲', tag: '岸釣穩陣' }, { species: '烏頭', tag: '深秋初冬' }]
  };

  const SHELTERED_SLUGS = ['pak-shek-kok-zone', 'central-promenade-zone', 'tsuen-wan-park-zone', 'aberdeen-promenade-pier', 'kwun-tong-promenade', 'sai-kung-public-pier'];
  const CALM_OPEN_SLUGS = ['stanley-blake-pier', 'sai-kung-public-pier', 'siu-sai-wan-promenade', 'lamma-yung-shue-wan', 'ma-liu-shui-pier', 'tai-mei-tuk-pier'];

  let ctx = null;
  let pulseCache = null;
  let pulseCacheAt = 0;
  let pulsePromise = null;
  let weatherCache = null;
  let weatherCacheAt = 0;
  let weatherPromise = null;

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function hkDateParts(dateStr) {
    if (typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      const [y, m, d] = dateStr.split('-').map(Number);
      return { y, m, d };
    }
    const now = new Date();
    const hk = new Date(now.getTime() + (8 * 60 + now.getTimezoneOffset()) * 60000);
    return { y: hk.getFullYear(), m: hk.getMonth() + 1, d: hk.getDate() };
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function formatDateKey(y, m, d) {
    return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  function shiftDateKey(dateStr, offsetDays) {
    const { y, m, d } = hkDateParts(dateStr);
    const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
    return formatDateKey(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }

  function weekdayLabel(dateStr, idx) {
    if (idx === 0) return '今日';
    if (idx === 1) return '明日';
    const { y, m, d } = hkDateParts(dateStr);
    const names = ['日', '一', '二', '三', '四', '五', '六'];
    return '週' + names[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  }

  function shortMd(dateStr) {
    const { m, d } = hkDateParts(dateStr);
    return `${m}/${d}`;
  }

  function localNoonMs(dateStr) {
    const { y, m, d } = hkDateParts(dateStr);
    return new Date(y, m - 1, d, 12, 0, 0).getTime();
  }

  function gradeMeta(score) {
    if (score >= 80) return { label: '極佳', cls: 'is-great', color: '#15803d', bg: '#dcfce7' };
    if (score >= 65) return { label: '良好', cls: 'is-good', color: '#0e7490', bg: '#cffafe' };
    if (score >= 45) return { label: '一般', cls: 'is-fair', color: '#b45309', bg: '#fef3c7' };
    if (score >= 25) return { label: '較差', cls: 'is-poor', color: '#b91c1c', bg: '#fee2e2' };
    return { label: '不建議', cls: 'is-bad', color: '#7f1d1d', bg: '#fecaca' };
  }

  function deltaMeta(delta) {
    if (!Number.isFinite(delta)) return null;
    const d = Math.round(delta);
    if (d >= 8)  return { text: `較昨日 +${d} 分 · 明顯轉好`, short: `較昨日 +${d} 分`, cls: 'is-up', delta: d };
    if (d >= 3)  return { text: `較昨日 +${d} 分 · 略為轉好`, short: `較昨日 +${d} 分`, cls: 'is-up', delta: d };
    if (d <= -8) return { text: `較昨日 ${d} 分 · 明顯轉弱`,  short: `較昨日 ${d} 分`,  cls: 'is-down', delta: d };
    if (d <= -3) return { text: `較昨日 ${d} 分 · 略為轉弱`,  short: `較昨日 ${d} 分`,  cls: 'is-down', delta: d };
    return { text: `與昨日相若（${d >= 0 ? '+' : ''}${d} 分）`, short: '與昨日相若', cls: 'is-flat', delta: d };
  }

  function computeDayTide(dateStr, stationCode) {
    const lib = window.tidesLib;
    if (!lib) return { range: null, score: 65, label: '中潮', windowText: '留意漲潮前 2 小時', shortWindow: '漲潮前 2 小時' };
    const noon = localNoonMs(dateStr);
    const code = stationCode || HK_BASE_STATION.code;
    const range = Number(lib.getTidalRangeToday?.(code, noon) || lib.getTidalRangeToday?.(HK_BASE_STATION.code, noon) || 0);
    let score = 65;
    let label = '中潮';
    if (range >= 1.65) { score = 92; label = '大潮'; }
    else if (range >= 1.40) { score = 82; label = '大中潮'; }
    else if (range >= 1.15) { score = 72; label = '中潮'; }
    else if (range >= 0.90) { score = 58; label = '小中潮'; }
    else if (range > 0) { score = 42; label = '小潮'; }

    let windowText = '留意漲潮前 2 小時';
    let shortWindow = '漲潮前 2 小時';
    let highMs = null;
    try {
      let events = lib.getEventsAround?.(code, noon) || [];
      if (!events.length && code !== HK_BASE_STATION.code) {
        events = lib.getEventsAround?.(HK_BASE_STATION.code, noon) || [];
      }
      const dayHighs = [];
      for (let i = 0; i < events.length; i++) {
        const e = events[i];
        const dt = new Date(e.ms);
        if (formatDateKey(dt.getFullYear(), dt.getMonth() + 1, dt.getDate()) !== dateStr) continue;
        const prev = events[i - 1];
        const next = events[i + 1];
        const isHigh = e.type === 'high' || e.type === 'H' || (
          (!prev || e.height >= prev.height) && (!next || e.height >= next.height) &&
          ((prev && e.height > prev.height) || (next && e.height > next.height))
        );
        if (isHigh) dayHighs.push(e);
      }
      if (!dayHighs.length) {
        const dayEvs = events.filter(e => {
          const dt = new Date(e.ms);
          return formatDateKey(dt.getFullYear(), dt.getMonth() + 1, dt.getDate()) === dateStr;
        });
        if (dayEvs.length) dayHighs.push(dayEvs.slice().sort((a, b) => b.height - a.height)[0]);
      }
      if (dayHighs.length) {
        // 優先選日間／黃昏高潮（05:00–22:00）作黃金窗口
        const daytime = dayHighs.filter(e => {
          const hr = new Date(e.ms).getHours();
          return hr >= 5 && hr <= 22;
        });
        const best = (daytime.length ? daytime : dayHighs).slice().sort((a, b) => b.height - a.height)[0];
        highMs = best.ms;
        const start = new Date(best.ms - 2 * 3600000);
        const end = new Date(best.ms + 30 * 60000);
        const fmt = (dt) => `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
        shortWindow = `${fmt(start)}–${fmt(end)}`;
        windowText = `${shortWindow}（高潮 ${best.height.toFixed(1)}m 前後）`;
      }
    } catch (_) {}

    return { range: range > 0 ? range : null, score, label, windowText, shortWindow, highMs };
  }

  function computeSpotGoldenWindow(spot, dateStr) {
    const stCode = spot?.nearest_tide_station || HK_BASE_STATION.code;
    return computeDayTide(dateStr, stCode).shortWindow;
  }

  function computeDayWeatherScore(dayObj, liveNow) {
    const wLib = window.weatherLib;
    const windSpeed = liveNow && Number.isFinite(liveNow.windSpeed)
      ? Math.round((liveNow.windSpeed + (Number.isFinite(dayObj?.windMax) ? dayObj.windMax * 0.75 : liveNow.windSpeed)) / 2)
      : (Number.isFinite(dayObj?.windMax) ? dayObj.windMax * 0.75 : 12);
    const bf = wLib?.beaufortLevel ? wLib.beaufortLevel(windSpeed) : { level: 2, name: '輕微', kmh: Math.round(windSpeed) };

    let score = 50;
    if (bf.level <= 2) score += 28;
    else if (bf.level === 3) score += 18;
    else if (bf.level === 4) score += 2;
    else if (bf.level === 5) score -= 22;
    else if (bf.level === 6) score -= 32;
    else score -= 42;

    const code = Number(liveNow?.weatherCodeAvailable ? liveNow.weatherCode : (dayObj?.weatherCode ?? 0));
    const prob = Number.isFinite(dayObj?.precipProb) ? dayObj.precipProb : (liveNow?.precip > 0.3 ? 65 : 15);
    if (code >= 95) score -= 25;
    else if (prob >= 75 || (liveNow && liveNow.precip >= 3)) score -= 16;
    else if (prob >= 45 || (liveNow && liveNow.precip >= 0.3)) score -= 6;
    else if (prob <= 20) score += 14;
    else score += 6;

    const midTemp = Number.isFinite(liveNow?.temp)
      ? liveNow.temp
      : (Number.isFinite(dayObj?.tempMax) && Number.isFinite(dayObj?.tempMin) ? (dayObj.tempMax + dayObj.tempMin) / 2 : 22);
    if (midTemp >= 18 && midTemp <= 29) score += 6;
    else if (midTemp < 14 || midTemp > 33) score -= 6;

    if (liveNow && Number.isFinite(liveNow.pressure)) {
      if (liveNow.pressure >= 1010 && liveNow.pressure <= 1020) score += 8;
      else if (liveNow.pressure < 1000 || liveNow.pressure > 1025) score -= 8;
    }

    score = Math.max(0, Math.min(100, Math.round(score)));
    if (code >= 95) score = Math.min(score, 40);
    const wc = wLib?.weatherCodeInfo ? wLib.weatherCodeInfo(code) : { icon: '🌤️', label: '多雲' };
    return { score, bf, code, prob, wc };
  }

  function buildDayForecast(dayObj, idx, liveNow) {
    const dateStr = dayObj?.date || shiftDateKey(null, idx);
    const wx = computeDayWeatherScore(dayObj, idx === 0 ? liveNow : null);
    const tide = computeDayTide(dateStr);
    let score = Math.round(wx.score * 0.65 + tide.score * 0.35);
    if (wx.code >= 95) score = Math.min(score, 44);
    score = Math.max(0, Math.min(100, score));
    const grade = gradeMeta(score);
    return {
      date: dateStr,
      dayLabel: weekdayLabel(dateStr, idx),
      shortMd: shortMd(dateStr),
      score,
      grade,
      weatherScore: wx.score,
      tideScore: tide.score,
      bf: wx.bf,
      weatherLabel: wx.wc.label,
      precipProb: Number.isFinite(dayObj?.precipProb) ? Math.round(dayObj.precipProb) : null,
      tempMin: Number.isFinite(dayObj?.tempMin) ? Math.round(dayObj.tempMin) : null,
      tempMax: Number.isFinite(dayObj?.tempMax) ? Math.round(dayObj.tempMax) : null,
      tideRange: tide.range,
      tideLabel: tide.label,
      windowText: tide.windowText
    };
  }

  function computeForecast(weatherData) {
    const todayKey = (() => {
      const p = hkDateParts(null);
      return formatDateKey(p.y, p.m, p.d);
    })();
    const dailySrc = Array.isArray(weatherData?.daily) && weatherData.daily.length
      ? weatherData.daily.slice(0, 7)
      : Array.from({ length: 7 }, (_, i) => ({ date: shiftDateKey(todayKey, i) }));

    const days = dailySrc.map((d, i) => buildDayForecast(d, i, i === 0 ? weatherData?.now : null));
    const today = days[0];

    let yesterdayScore = null;
    if (weatherData?.yesterday) {
      yesterdayScore = buildDayForecast(weatherData.yesterday, -1, null).score;
    } else {
      // 離線或舊 cache 未有 yesterday 時，用昨日潮差估算對比
      const yDate = shiftDateKey(today.date, -1);
      const yTide = computeDayTide(yDate);
      yesterdayScore = Math.round(today.weatherScore * 0.65 + yTide.score * 0.35);
    }

    const delta = deltaMeta(yesterdayScore != null ? today.score - yesterdayScore : null);

    // 找出未來 7 日最高分（若同分優先選較近一日）
    let bestIdx = 0;
    for (let i = 1; i < days.length; i++) {
      if (days[i].score > days[bestIdx].score) bestIdx = i;
    }

    return {
      station: HK_BASE_STATION,
      today,
      yesterdayScore,
      delta,
      days,
      bestIdx,
      bestDay: days[bestIdx],
      now: weatherData?.now || null
    };
  }

  async function fetchBaseWeather(force = false) {
    if (!force && weatherCache && (Date.now() - weatherCacheAt < PULSE_TTL_MS)) return weatherCache;
    if (!force && weatherPromise) return weatherPromise;
    weatherPromise = (async () => {
      try {
        if (window.weatherLib?.fetchWeather) {
          const w = await window.weatherLib.fetchWeather(HK_BASE_STATION.lat, HK_BASE_STATION.lng);
          if (w) {
            weatherCache = w;
            weatherCacheAt = Date.now();
            return w;
          }
        }
      } catch (_) {}
      return weatherCache;
    })().finally(() => { weatherPromise = null; });
    return weatherPromise;
  }

  function readPulseStorage() {
    try {
      const raw = localStorage.getItem(PULSE_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.data && (Date.now() - Number(parsed.at || 0) < PULSE_TTL_MS)) {
        return parsed.data;
      }
    } catch (_) {}
    return null;
  }

  function writePulseStorage(data) {
    try { localStorage.setItem(PULSE_CACHE_KEY, JSON.stringify({ at: Date.now(), data })); } catch (_) {}
  }

  async function fetchCommunityPulse(force = false) {
    if (!force && pulseCache && (Date.now() - pulseCacheAt < PULSE_TTL_MS)) return pulseCache;
    if (!force && pulsePromise) return pulsePromise;
    const cached = !force ? readPulseStorage() : null;
    if (cached) {
      pulseCache = cached;
      pulseCacheAt = Date.now();
    }
    pulsePromise = (async () => {
      try {
        if (ctx?.sb) {
          const { data, error } = await ctx.sb.rpc('hk_fishing_pulse');
          if (!error && data && typeof data === 'object') {
            pulseCache = data;
            pulseCacheAt = Date.now();
            writePulseStorage(data);
            return data;
          }
        }
      } catch (_) {}
      return pulseCache || {
        top_species_unlocked: false,
        sample_catches_30d: 0,
        sample_anglers_30d: 0,
        top_species_30d: [],
        all_time_species_unlocked: false,
        sample_catches_all_time: 0,
        sample_anglers_all_time: 0,
        top_species_all_time: [],
        top_spots_30d: [],
        top_spots_all_time: [],
        hot_spot_yesterday: null,
        hot_spot_30d: null
      };
    })().finally(() => { pulsePromise = null; });
    return pulsePromise;
  }

  function resolveHotSpot(pulseData, spots, forecast) {
    const list = Array.isArray(spots) ? spots : [];
    const bySlug = (slug) => list.find(s => s.slug === slug) || null;

    if (pulseData?.hot_spot_yesterday?.slug) {
      const s = bySlug(pulseData.hot_spot_yesterday.slug);
      return {
        tier: 'yesterday',
        badge: '昨日最旺釣點',
        slug: pulseData.hot_spot_yesterday.slug,
        name_zh: s?.name_zh || pulseData.hot_spot_yesterday.name_zh,
        spot: s,
        meta: `昨日匿名實釣 ${pulseData.hot_spot_yesterday.catch_count} 條 · ${pulseData.hot_spot_yesterday.angler_count} 位釣友`
      };
    }
    if (pulseData?.hot_spot_30d?.slug) {
      const s = bySlug(pulseData.hot_spot_30d.slug);
      return {
        tier: 'month',
        badge: '近 30 日最旺釣點',
        slug: pulseData.hot_spot_30d.slug,
        name_zh: s?.name_zh || pulseData.hot_spot_30d.name_zh,
        spot: s,
        meta: `過去 30 日匿名實釣 ${pulseData.hot_spot_30d.catch_count} 條 · ${pulseData.hot_spot_30d.angler_count} 位釣友`
      };
    }

    // 第 3 級冷啟動保底：按今日風級＋日期穩定輪換推介 1 個公開釣點
    const bfLevel = forecast?.today?.bf?.level ?? 2;
    const pool = bfLevel >= 4 ? SHELTERED_SLUGS : CALM_OPEN_SLUGS;
    const { y, m, d } = hkDateParts(forecast?.today?.date);
    const seed = y * 372 + m * 31 + d;
    const slug = pool[seed % pool.length];
    const spot = bySlug(slug) || list[0] || null;
    if (!spot) return null;
    const reason = bfLevel >= 4
      ? `今日風勢 ${bfLevel} 級，較推薦背風平水海濱／避風位`
      : `今日 ${bfLevel} 級微風配${forecast?.today?.tideLabel || '中潮'}，開揚碼頭作釣條件理想`;
    return {
      tier: 'weather_pick',
      badge: '今日靚況推介釣點',
      slug: spot.slug,
      name_zh: spot.name_zh,
      spot,
      meta: reason
    };
  }

  const SPOT_TYPE_LABELS = {
    official: '官方釣魚區',
    promenade: '海濱長廊',
    pier: '公眾碼頭',
    breakwater: '石堤防波堤',
    coast: '沿岸釣點'
  };

  function buildSpotMetaLine(spot, baseTide, spotTide, userLoc) {
    const parts = [];
    if (spotTide?.highMs && baseTide?.highMs && Math.abs(spotTide.highMs - baseTide.highMs) >= 15 * 60000) {
      parts.push(`黃金 ${spotTide.shortWindow}`);
    }
    if (userLoc && Number.isFinite(spot?.lat) && Number.isFinite(spot?.lng) && window.geoLib?.haversineKm) {
      const dKm = window.geoLib.haversineKm(userLoc.lat, userLoc.lng, spot.lat, spot.lng);
      if (Number.isFinite(dKm) && dKm < 120) {
        parts.push(`距你 ${window.geoLib.formatDistance ? window.geoLib.formatDistance(dKm) : (dKm.toFixed(1) + ' km')}`);
      }
    }
    if (!parts.some(p => p.startsWith('距你')) && spot?.district) {
      parts.push(spot.district);
    }
    const typeLbl = SPOT_TYPE_LABELS[spot?.spot_type];
    if (typeLbl && parts.length < 3) parts.push(typeLbl);
    const perks = [];
    if (spot?.has_parking) perks.push('有泊車');
    if (spot?.has_lighting) perks.push('有夜燈');
    if (spot?.beginner_friendly) perks.push('新手友善');
    if (spot?.has_toilet) perks.push('有廁所');
    for (const pk of perks) {
      if (parts.length >= 3) break;
      parts.push(pk);
    }
    return parts.join(' · ') || '香港公開釣點';
  }

  function resolveTopSpots(pulseData, spots, forecast) {
    const list = Array.isArray(spots) ? spots : [];
    const bySlug = (slug) => list.find(s => s.slug === slug) || null;
    const dateStr = forecast?.today?.date || formatDateKey(hkDateParts().y, hkDateParts().m, hkDateParts().d);
    const baseTide = computeDayTide(dateStr, HK_BASE_STATION.code);
    const userLoc = typeof ctx?.getUserLocation === 'function' ? ctx.getUserLocation() : (window.state?.userLocation || null);
    const items = [];
    const seen = new Set();

    const pushLiveSpot = (row, tier) => {
      if (!row?.slug || seen.has(row.slug) || items.length >= 3) return false;
      seen.add(row.slug);
      const spot = bySlug(row.slug);
      const spotTide = computeDayTide(dateStr, spot?.nearest_tide_station || HK_BASE_STATION.code);
      const spArr = Array.isArray(row.top_species) && row.top_species.length
        ? row.top_species.slice(0, 2)
        : (Array.isArray(spot?.typical_species) ? spot.typical_species.slice(0, 2) : []);
      const cnt = Number(row.catch_count) || 0;
      items.push({
        slug: row.slug,
        name_zh: spot?.name_zh || row.name_zh || row.slug,
        live: true,
        tier,
        catchCount: cnt,
        anglerCount: Number(row.angler_count) || 0,
        goldenWindow: spotTide.shortWindow,
        metaText: buildSpotMetaLine(spot, baseTide, spotTide, userLoc),
        subText: spArr.length ? `主攻：${spArr.join('、')}` : '釣友近期實釣熱點',
        badgeText: cnt >= 20 ? `${cnt} 條` : '熱門實釣'
      });
      return true;
    };

    // 第 1 級：近 30 日真實實釣魚數達標嘅公開釣點
    const live30dSrc = Array.isArray(pulseData?.top_spots_30d) && pulseData.top_spots_30d.length
      ? pulseData.top_spots_30d
      : [pulseData?.hot_spot_30d, pulseData?.hot_spot_yesterday].filter(Boolean);
    let live30dCount = 0;
    for (const row of live30dSrc) {
      if (pushLiveSpot(row, '30d')) live30dCount++;
    }

    // 第 2 級：若近 30 日未滿 3 個點，用釣港歷史累積魚數達標嘅公開釣點補位
    let liveAllTimeCount = 0;
    if (items.length < 3 && Array.isArray(pulseData?.top_spots_all_time)) {
      for (const row of pulseData.top_spots_all_time) {
        if (pushLiveSpot(row, 'all_time')) liveAllTimeCount++;
      }
    }

    // 第 3 級：冷啟動仍未滿 3 個點時，按今日風級＋日期從公開釣點池自動補齊至 3 個
    const bfLevel = forecast?.today?.bf?.level ?? 2;
    const primaryPool = bfLevel >= 4 ? SHELTERED_SLUGS : CALM_OPEN_SLUGS;
    const secondaryPool = bfLevel >= 4 ? CALM_OPEN_SLUGS : SHELTERED_SLUGS;
    const { y, m, d } = hkDateParts(dateStr);
    const seed = y * 372 + m * 31 + d;
    const orderedSlugs = [];
    for (let i = 0; i < primaryPool.length; i++) orderedSlugs.push(primaryPool[(seed + i) % primaryPool.length]);
    for (let i = 0; i < secondaryPool.length; i++) orderedSlugs.push(secondaryPool[(seed + i) % secondaryPool.length]);
    for (const s of list) if (s?.slug) orderedSlugs.push(s.slug);

    const pickTag = bfLevel >= 4 ? '避風推介' : '靚況推介';
    for (const slug of orderedSlugs) {
      if (items.length >= 3) break;
      if (seen.has(slug)) continue;
      const spot = bySlug(slug);
      if (!spot) continue;
      seen.add(slug);
      const spotTide = computeDayTide(dateStr, spot.nearest_tide_station || HK_BASE_STATION.code);
      const spArr = Array.isArray(spot.typical_species) ? spot.typical_species.slice(0, 3) : [];
      items.push({
        slug: spot.slug,
        name_zh: spot.name_zh,
        live: false,
        tier: 'recommended',
        catchCount: 0,
        anglerCount: 0,
        goldenWindow: spotTide.shortWindow,
        metaText: buildSpotMetaLine(spot, baseTide, spotTide, userLoc),
        subText: spArr.length ? `常見：${spArr.join('、')}` : `${spot.district || '香港'}公開釣點`,
        badgeText: pickTag
      });
    }

    const mode = live30dCount > 0 ? 'live' : liveAllTimeCount > 0 ? 'all_time' : 'recommended';
    const title = mode === 'live'
      ? '全港熱門釣點 Top 3'
      : mode === 'all_time'
        ? '釣港熱門釣點 Top 3'
        : '今日靚況推薦釣點 Top 3';
    const note = mode === 'live'
      ? '近 30 日實釣熱度'
      : mode === 'all_time'
        ? '釣港歷史熱點'
        : `按今日 ${bfLevel} 級風勢`;

    return {
      mode,
      liveCount: live30dCount + liveAllTimeCount,
      title,
      note,
      items
    };
  }

  function resolveTopSpecies(pulseData, dateStr) {
    // 第 1 級：近 30 日全港非測試實釣 Top 3（以佔比 % 顯示，免暴露細樣本）
    if (pulseData?.top_species_unlocked && Array.isArray(pulseData.top_species_30d) && pulseData.top_species_30d.length) {
      return {
        mode: 'live',
        title: '全港近 30 日熱門魚獲 Top 3',
        note: '近 30 日實釣佔比',
        items: pulseData.top_species_30d.slice(0, 3)
      };
    }
    // 第 2 級：釣港歷史累積實釣 Top 3
    if (pulseData?.all_time_species_unlocked && Array.isArray(pulseData.top_species_all_time) && pulseData.top_species_all_time.length) {
      return {
        mode: 'all_time',
        title: '釣港歷史熱門魚獲 Top 3',
        note: '歷史實釣佔比',
        items: pulseData.top_species_all_time.slice(0, 3)
      };
    }
    // 第 3 級：當月香港當造魚訊保底
    const { m } = hkDateParts(dateStr);
    const seasonal = SEASONAL_HK_FISH[m] || SEASONAL_HK_FISH[1];
    return {
      mode: 'seasonal',
      title: `${m} 月香港當造魚訊 Top 3`,
      note: '',
      items: seasonal
    };
  }

  async function loadSummary() {
    const [wx, pulse] = await Promise.all([fetchBaseWeather(false), fetchCommunityPulse(false)]);
    const forecast = computeForecast(wx);
    return { forecast, pulse };
  }

  function renderPulsePanel(container, options = {}) {
    if (!container) return;
    container.innerHTML = `<div class="pulse-loading ui-glass-card">正在計算全港今日出釣指數…</div>`;

    Promise.all([
      fetchBaseWeather(false),
      fetchCommunityPulse(false),
      typeof options.getSpots === 'function' ? options.getSpots() : Promise.resolve([])
    ]).then(([wx, pulse, spots]) => {
      if (!container.isConnected) return;
      const fc = computeForecast(wx);
      const topSpots = resolveTopSpots(pulse, spots, fc);
      const topSp = resolveTopSpecies(pulse, fc.today.date);

      const deltaHtml = fc.delta
        ? `<span class="pulse-delta ${fc.delta.cls}">${esc(fc.delta.text)}</span>`
        : '';

      const spotRows = topSpots.items.map((item, idx) => `
        <button type="button" class="pulse-spot-row" data-pulse-spot="${esc(item.slug)}">
          <span class="pulse-sp-rank">#${idx + 1}</span>
          <span class="pulse-spot-main">
            <strong>${esc(item.name_zh)}</strong>
            <span class="pulse-spot-meta">${esc(item.metaText)}</span>
            <span class="pulse-spot-sub">${esc(item.subText)}</span>
          </span>
          <span class="pulse-spot-badge${item.live ? ' is-live' : ''}">${esc(item.badgeText)}</span>
          <span class="pulse-arrow" aria-hidden="true">›</span>
        </button>`).join('');

      const speciesRows = (topSp.mode === 'live' || topSp.mode === 'all_time')
        ? topSp.items.map((item, idx) => `
            <button type="button" class="pulse-sp-row" data-pulse-fish="${esc(item.species)}">
              <span class="pulse-sp-rank">#${idx + 1}</span>
              <span class="pulse-sp-name">${esc(item.species)}</span>
              <span class="pulse-sp-bar"><i style="width:${Math.max(14, Math.min(100, Number(item.share_pct) || 0))}%"></i></span>
              <span class="pulse-sp-pct">${Number(item.share_pct) || 0}%</span>
            </button>`).join('')
        : topSp.items.map((item, idx) => `
            <button type="button" class="pulse-sp-row is-seasonal" data-pulse-fish="${esc(item.species)}">
              <span class="pulse-sp-rank">#${idx + 1}</span>
              <span class="pulse-sp-name">${esc(item.species)}</span>
              <span class="pulse-sp-tag">${esc(item.tag)}</span>
              <span class="pulse-arrow" aria-hidden="true">›</span>
            </button>`).join('');

      container.innerHTML = `<div class="pulse-shell">
        <section class="pulse-hero ui-glass-card">
          <div class="pulse-hero-top">
            <div class="pulse-hero-left">
              <div class="pulse-eyebrow">今日全港基準 · ${esc(fc.station.name_zh)}（${esc(fc.today.shortMd)}）</div>
              <div class="pulse-score-row">
                <strong class="pulse-score-num">${fc.today.score}</strong>
                <span class="pulse-score-unit">/ 100</span>
                <span class="pulse-grade-pill ${fc.today.grade.cls}">${esc(fc.today.grade.label)}</span>
              </div>
              ${deltaHtml}
            </div>
            <div class="pulse-hero-actions">
              <button type="button" class="pulse-best-summary" data-pulse-weather>
                <span>本週最靚日</span>
                <strong>${esc(fc.bestDay.dayLabel)} ${fc.bestDay.score} 分</strong>
              </button>
              <button type="button" class="pulse-wx-btn" data-pulse-weather>天氣潮汐 ›</button>
            </div>
          </div>
          <div class="pulse-hero-sub">今日黃金時段：<strong>${esc(fc.today.windowText)}</strong></div>
        </section>

        ${topSpots.items.length ? `<section class="pulse-card ui-glass-card" id="pulse-top-spots-card">
          <div class="pulse-card-head">
            <h3>${esc(topSpots.title)}</h3>
            ${topSpots.note ? `<span class="pulse-card-note">${esc(topSpots.note)}</span>` : ''}
          </div>
          <div class="pulse-sp-list">${spotRows}</div>
        </section>` : ''}

        <section class="pulse-card ui-glass-card" id="pulse-top-species-card">
          <div class="pulse-card-head">
            <h3>${esc(topSp.title)}</h3>
            ${topSp.note ? `<span class="pulse-card-note">${esc(topSp.note)}</span>` : ''}
          </div>
          <div class="pulse-sp-list">${speciesRows}</div>
        </section>
      </div>`;

      container.querySelectorAll('[data-pulse-weather]').forEach(btn => {
        btn.onclick = () => options.openWeather?.();
      });

      container.querySelectorAll('[data-pulse-spot]').forEach(btn => {
        btn.onclick = () => {
          const slug = btn.dataset.pulseSpot;
          if (slug && typeof options.openSpotBySlug === 'function') options.openSpotBySlug(slug);
        };
      });

      container.querySelectorAll('[data-pulse-fish]').forEach(btn => {
        btn.onclick = () => {
          const sp = btn.dataset.pulseFish;
          if (sp && typeof options.openFishAtlas === 'function') options.openFishAtlas(sp);
        };
      });

      setTimeout(() => {
        if (container.isConnected && !container.hidden) {
          window.pushLib?.promptIfEligible?.('fishing_pulse');
        }
      }, 900);
    });
  }

  window.fishingPulseLib = {
    init(options) { ctx = options || null; },
    HK_BASE_STATION,
    computeForecast,
    computeSpotGoldenWindow,
    resolveHotSpot,
    resolveTopSpots,
    resolveTopSpecies,
    loadSummary,
    renderPulsePanel
  };
})();
