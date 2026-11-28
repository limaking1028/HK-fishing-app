/* ============================================================
 *  lib/trips.js — Route H 釣魚行程
 *  純前端計時器 + 格式化函式
 *  全域：window.tripsLib
 * ============================================================ */
(function() {
  'use strict';

  const TRIP_AUTO_END_H = 12;
  const SUPPLEMENT_H = 5;
  const HOUR_MS = 3600000;

  function autoEndMs(trip) {
    return Date.parse(trip.startedAt || trip.started_at) + TRIP_AUTO_END_H * HOUR_MS;
  }

  function supplementDeadlineMs(catchItem, trip) {
    const created = Date.parse(catchItem.createdAt || catchItem.created_at);
    const cap = trip ? autoEndMs(trip) : NaN;
    const ended = trip ? Date.parse(trip.endedAt || trip.ended_at) : NaN;
    const actualEnd = Number.isFinite(ended) ? Math.min(ended, cap) : cap;
    if (!Number.isFinite(actualEnd)) return created + SUPPLEMENT_H * HOUR_MS;
    return Math.max(actualEnd, Number.isFinite(created) ? created : actualEnd) + SUPPLEMENT_H * HOUR_MS;
  }

  function supplementUrgency(ms) {
    if (ms < 0) return 'closed';
    return ms < HOUR_MS ? 'soon' : 'open';
  }

  function supplementLeftText(ms) {
    if (ms < 0) return '已截止';
    const minutes = Math.floor(ms / 60000);
    const hours = Math.floor(minutes / 60);
    return '補資料剩 ' + (hours ? hours + ' 小時 ' : '') + minutes % 60 + ' 分';
  }

  // 格式化 秒數 → "HH:MM:SS"
  function formatTimerDisplay(totalSec) {
    const s = Math.max(0, Math.floor(totalSec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const pad = n => String(n).padStart(2, '0');
    return pad(h) + ':' + pad(m) + ':' + pad(sec);
  }

  // 格式化 時長（給行程列表/詳情用，可省略秒）
  function formatDuration(totalSec, withSeconds) {
    if (!totalSec || totalSec < 0) return withSeconds ? '00:00:00' : '0分鐘';
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (withSeconds) return formatTimerDisplay(totalSec);
    if (h === 0) return m + '分鐘';
    if (m === 0) return h + '小時';
    return h + '小時' + m + '分';
  }

  // 行程狀態文字
  function tripStatusText(trip, now) {
    // 兼容 snake_case 與 camelCase
    const endedAt = trip.endedAt || trip.ended_at;
    if (!endedAt) return '進行中';
    const diff = (now || Date.now()) - new Date(endedAt).getTime();
    const min = Math.floor(diff / 60000);
    if (min < 1) return '剛結束';
    if (min < 60) return min + '分鐘前結束';
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + '小時前結束';
    const day = Math.floor(hr / 24);
    if (day < 30) return day + '天前結束';
    return new Date(endedAt).toLocaleDateString('zh-HK');
  }

  // 計算行程時長（秒）
  function tripDurationSec(trip, now) {
    // 兼容 snake_case 與 camelCase
    const startedAt = trip.startedAt || trip.started_at;
    const endedAt = trip.endedAt || trip.ended_at;
    if (!startedAt) return 0;
    const start = new Date(startedAt).getTime();
    const end = endedAt ? new Date(endedAt).getTime() : (now || Date.now());
    return Math.max(0, Math.floor((end - start) / 1000));
  }

  // 總釣魚時間（秒）：只計「已結束」嘅行程 + 目前正在進行嘅行程（activeId）。
  // 示範行程（isDemo）同未結束嘅舊行程唔計入，同行程列表嘅內容一致；
  // 未結束嘅舊行程數目會以 orphans 回傳，畀 UI 提示用戶去結束佢。
  function totalTripStats(trips, activeId, now) {
    const nowMs = now || Date.now();
    let sec = 0, orphans = 0;
    (trips || []).forEach(t => {
      if (!t || t.isDemo) return;
      const endedAt = t.endedAt || t.ended_at;
      if (endedAt) {
        sec += tripDurationSec(t);
      } else if (activeId && t.id === activeId) {
        sec += tripDurationSec(t, nowMs);
      } else {
        orphans++;
      }
    });
    return { sec: sec, orphans: orphans };
  }

  // 計算行程內魚獲統計
  function summarizeTripCatches(trip, allCatches) {
    // 兼容 snake_case 與 camelCase（fresh catch 用 trip_id，DB 載入用 tripId）
    const list = allCatches.filter(c => (c.tripId || c.trip_id) === trip.id);
    let totalWeight = null;
    const speciesSet = new Set();
    list.forEach(c => {
      if (Number.isFinite(c.weight)) totalWeight = (totalWeight ?? 0) + c.weight;
      if (c.species) speciesSet.add(c.species);
    });
    return {
      count: list.length,
      totalWeight: totalWeight == null && list.length ? null : Math.round((totalWeight ?? 0) * 1000) / 1000,
      speciesCount: speciesSet.size,
      catches: list
    };
  }

  // localStorage key
  const ACTIVE_KEY = 'hk_fishing_active_trip';

  // 儲存 active trip 到 localStorage（跨 reload 不丟計時）
  function saveActiveTrip(trip) {
    if (!trip) {
      localStorage.removeItem(ACTIVE_KEY);
      return;
    }
    try {
      const startedAt = trip.startedAt || trip.started_at;  // 兼容兩種命名
      localStorage.setItem(ACTIVE_KEY, JSON.stringify({
        id: trip.id,
        startedAt: startedAt,
        spot: trip.spot || ''
      }));
    } catch (e) {}
  }

  function loadActiveTrip() {
    try {
      const raw = localStorage.getItem(ACTIVE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) { return null; }
  }

  function clearActiveTrip() {
    localStorage.removeItem(ACTIVE_KEY);
  }

  // 計時器（外部傳入 tick 函式，回傳 interval id）
  let _timerHandle = null;
  function startTimer(tickFn, intervalMs) {
    stopTimer();
    const ms = intervalMs || 1000;
    _timerHandle = setInterval(() => {
      try { tickFn(); } catch (e) { console.warn('trip timer tick failed', e); }
    }, ms);
    // 立即觸發一次
    try { tickFn(); } catch (e) {}
    return _timerHandle;
  }
  function stopTimer() {
    if (_timerHandle) {
      clearInterval(_timerHandle);
      _timerHandle = null;
    }
  }

  function catchMissingFields(c) {
    const fields = [];
    if (!Number.isFinite(c.weight)) fields.push('重量');
    if (!c.length) fields.push('長度');
    if (!c.proofPath) fields.push('磅相');
    return fields;
  }

  function catchReviewStatus(c) {
    if (!Number.isFinite(c.weight) || !c.proofPath) return 'supplement';
    if (c.eligible === false && c.eligibleReason === 'admin_excluded') return 'rejected';
    // Reserved for a future per-catch approval field. Eligibility alone is not approval.
    if (c.lbApproved === true) return 'approved';
    return c.eligible === true ? 'pending' : null;
  }

  // 匯出
  const api = {
    TRIP_AUTO_END_H,
    SUPPLEMENT_H,
    autoEndMs,
    supplementDeadlineMs,
    supplementLeftText,
    supplementUrgency,
    catchReviewStatus,
    catchMissingFields,
    formatTimerDisplay: formatTimerDisplay,
    formatDuration: formatDuration,
    tripStatusText: tripStatusText,
    tripDurationSec: tripDurationSec,
    totalTripStats: totalTripStats,
    summarizeTripCatches: summarizeTripCatches,
    saveActiveTrip: saveActiveTrip,
    loadActiveTrip: loadActiveTrip,
    clearActiveTrip: clearActiveTrip,
    startTimer: startTimer,
    stopTimer: stopTimer
  };
  if (typeof window !== 'undefined') window.tripsLib = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
