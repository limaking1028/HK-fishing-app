/* ============================================================
 * tests/v18-ai-identify.test.js
 * Unit + DOM-like logic tests for V1.8 AI Fish Auto-Identify
 * Run: node --test tests/v18-ai-identify.test.js
 * ============================================================ */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadEdgeFunctionText() {
  return fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-identify-fish/index.ts'), 'utf8');
}

function loadIndexHtml() {
  return fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
}

test('Edge Function 62-species catalog stays 100% synced with index.html FISH_SPECIES', () => {
  const html = loadIndexHtml();
  const start = html.indexOf('const FISH_SPECIES = [');
  const end = html.indexOf('const FISHING_SPOTS =', start);
  assert.ok(start > 0 && end > start, 'FISH_SPECIES block found');
  const block = html.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(block + '\nthis.species = FISH_SPECIES;', sandbox);
  const builtIn = sandbox.species.filter(f => f && !f.custom);
  assert.equal(builtIn.length, 62, 'index.html has 62 built-in HK fish species');

  const edgeSrc = loadEdgeFunctionText();
  for (const sp of builtIn) {
    assert.ok(
      edgeSrc.includes(`name: '${sp.name}'`),
      `Edge Function catalog must include built-in species: ${sp.name}`
    );
  }

  // Every species with explicit risk in index.html must be marked hazard: 'toxic' in Edge Function
  for (const sp of builtIn.filter(f => f.risk)) {
    const re = new RegExp(`name:\\s*'${sp.name}'[^\\n]*hazard:\\s*'toxic'`);
    assert.match(edgeSrc, re, `Risk species ${sp.name} must have hazard: 'toxic' in Edge Function`);
  }

  // Every species with explicit food warning in index.html must be marked hazard: 'food' in Edge Function
  for (const sp of builtIn.filter(f => f.food)) {
    const re = new RegExp(`name:\\s*'${sp.name}'[^\\n]*hazard:\\s*'food'`);
    assert.match(edgeSrc, re, `Food-risk species ${sp.name} must have hazard: 'food' in Edge Function`);
  }
});

test('Edge Function enforces low thinking, store:false, threadfin/mullet guard, and Interactions API JSON schema', () => {
  const edgeSrc = loadEdgeFunctionText();
  assert.match(edgeSrc, /generativelanguage\.googleapis\.com\/v1\/interactions/);
  assert.match(edgeSrc, /store:\s*false/);
  assert.match(edgeSrc, /thinking_level:\s*'low'/);
  assert.match(edgeSrc, /馬友 \(Eleutheronema tetradactylum\) vs 烏頭 \(Mugil cephalus\)/);
  assert.match(edgeSrc, /type:\s*'text'[\s\S]*mime_type:\s*'application\/json'/);
  assert.match(edgeSrc, /ai_identify_consume_quota/);
  assert.match(edgeSrc, /ai_identify_complete_log/);
});

test('SQL migration and rollback define balanced tables, RPCs, and security grants', () => {
  const mig = fs.readFileSync(path.join(ROOT, 'supabase/migrations/archive/migration-v235-ai-identify.sql'), 'utf8');
  const rb = fs.readFileSync(path.join(ROOT, 'supabase/migrations/archive/rollback-v235-ai-identify.sql'), 'utf8');

  const requiredTables = ['ai_identify_settings', 'ai_identify_daily_bonus', 'ai_identify_logs', 'business_admin_meta'];
  for (const tbl of requiredTables) {
    assert.match(mig, new RegExp(`create table if not exists public\\.${tbl}`), `migration creates ${tbl}`);
    assert.match(mig, new RegExp(`alter table public\\.${tbl} enable row level security`), `${tbl} enables RLS`);
    assert.match(rb, new RegExp(`drop table if exists public\\.${tbl}`), `rollback drops ${tbl}`);
  }

  // service_role-only RPCs must NOT be granted to anon or authenticated
  assert.match(mig, /revoke all on function public\.ai_identify_consume_quota\(uuid\) from public, anon, authenticated/);
  assert.match(mig, /grant execute on function public\.ai_identify_consume_quota\(uuid\) to service_role/);
  assert.match(mig, /revoke all on function public\.ai_identify_complete_log\(/);
  assert.match(mig, /grant execute on function public\.ai_identify_complete_log\([\s\S]*?to service_role/);

  // Defaults match agreed /grill-me decisions
  assert.match(mig, /daily_user_limit integer not null default 5/);
  assert.match(mig, /bonus_unlock_amount integer not null default 2/);
  assert.match(mig, /global_daily_limit integer not null default 250/);
  assert.match(mig, /model_name text not null default 'gemini-3\.5-flash-lite'/);
  assert.match(mig, /public\.admin_log\(/);

  // Perceptual dHash duplicate-photo blocking, admin workbench, private billing meta & balanced rollback
  assert.match(mig, /add column if not exists image_dhash text/);
  assert.match(mig, /create or replace function public\.dhash_distance\(p_a text, p_b text\)/);
  assert.match(mig, /create or replace function public\.ai_fish_samples_check_duplicates\(p_hashes text\[\]\)/);
  assert.match(mig, /create or replace function public\.ai_fish_samples_submit_v2\(/);
  assert.match(mig, /create or replace function public\.ai_fish_samples_admin_relabel\(/);
  assert.match(mig, /AI_SAMPLE_DUPLICATE/);
  assert.match(mig, /coalesce\(source, 'home_upload'\) = 'home_upload'/);
  assert.match(mig, /input_tokens integer/);
  assert.match(mig, /output_tokens integer/);
  assert.match(mig, /thought_tokens integer/);
  assert.match(mig, /'month_total_calls'/);
  assert.match(mig, /'all_time_calls'/);
  assert.match(mig, /'unclassified_count'/);
  assert.match(mig, /'top_corrections'/);
  assert.match(mig, /revoke all on table public\.business_admin_meta from public, anon, authenticated/);
  assert.match(mig, /business_admin_meta_admin_all/);
  assert.match(rb, /drop function if exists public\.ai_fish_samples_admin_relabel\(uuid, text\)/);
  assert.match(rb, /drop function if exists public\.ai_fish_samples_submit_v2\(text, text\[\], text\[\]\)/);
  assert.match(rb, /drop function if exists public\.ai_fish_samples_check_duplicates\(text\[\]\)/);
  assert.match(rb, /drop function if exists public\.dhash_distance\(text, text\)/);
  assert.match(rb, /drop column if exists image_dhash/);
});

test('lib/ai-identify.js syntax & state machine behavior (toggle, manual-pick protection, out-of-catalog, toxic alert)', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/ai-identify.js'), 'utf8');
  const storage = new Map();
  let appliedCalls = [];
  let openedDialogs = [];
  let mountedHtml = '';

  const barEl = {
    isConnected: true,
    hidden: false,
    _html: '',
    set innerHTML(v) { this._html = v; mountedHtml = v; },
    get innerHTML() { return this._html; },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };

  const fakeDoc = {
    body: { appendChild() {} },
    getElementById(id) {
      if (id === 'ai-identify-bar') return barEl;
      return null;
    },
    createElement() {
      const dlg = {
        id: '',
        className: '',
        open: false,
        innerHTML: '',
        setAttribute() {},
        querySelector() { return { onclick: null, addEventListener() {} }; },
        querySelectorAll() { return []; },
        showModal() { this.open = true; openedDialogs.push(this.id); },
        close() { this.open = false; }
      };
      return dlg;
    }
  };

  let nextFetchResponse = null;
  const fakeWindow = {
    localStorage: {
      getItem: k => storage.has(k) ? storage.get(k) : null,
      setItem: (k, v) => storage.set(k, String(v))
    },
    document: fakeDoc,
    navigator: { vibrate() {} },
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    FileReader: class {
      readAsDataURL() {
        this.result = 'data:image/jpeg;base64,' + 'A'.repeat(120);
        setTimeout(() => this.onload && this.onload(), 0);
      }
    },
    fetch: async () => ({
      ok: nextFetchResponse.status === 200,
      status: nextFetchResponse.status,
      json: async () => nextFetchResponse.body
    })
  };
  fakeWindow.window = fakeWindow;

  vm.runInNewContext(src, fakeWindow);
  assert.ok(fakeWindow.aiIdentifyLib, 'aiIdentifyLib attached to window');

  let hasSelected = false;
  let selectedName = '';
  let aiConsent = true;
  let uploadedTrainingPaths = [];
  let linkCatchCalls = [];
  let bonusCalls = [];
  const speciesList = [
    { name: '黃腳鱲', icon: '🐠' },
    { name: '石頭魚', icon: '🐡', risk: '致命劇毒棘' },
    { name: '東星斑', icon: '🐠', food: '雪卡毒風險' },
    { name: '其他', icon: '🐟', custom: true }
  ];

  fakeWindow.aiIdentifyLib.init({
    sb: {
      auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
      storage: {
        from(bucket) {
          return {
            async upload(p) {
              uploadedTrainingPaths.push({ bucket, path: p });
              return { error: null };
            }
          };
        }
      },
      rpc: async (name, args) => {
        if (name === 'ai_identify_quota_status') {
          return { data: { enabled: true, is_admin: false, daily_limit: 5, bonus_unlock_amount: 2, bonus_claimed: false, used_today: 0, total_limit: 5, remaining: 5, global_exhausted: false } };
        }
        if (name === 'ai_identify_claim_bonus') {
          bonusCalls.push(args);
          return { data: { claimed: true, already_claimed: false, bonus_amount: 2, quota: { enabled: true, is_admin: false, daily_limit: 5, bonus_unlock_amount: 2, bonus_claimed: true, used_today: 5, total_limit: 7, remaining: 2, global_exhausted: false } } };
        }
        if (name === 'ai_identify_link_catch') {
          linkCatchCalls.push(args);
          return { data: { linked: true, sample_saved: !!args.p_submit_training } };
        }
        return { data: {} };
      }
    },
    sbUrl: 'https://example.supabase.co',
    sbKey: 'anon',
    getUser: () => ({ id: 'u-1' }),
    getSpecies: () => speciesList,
    hasSelectedSpecies: () => hasSelected,
    getSelectedSpeciesName: () => selectedName,
    isTutorial: () => false,
    applySpeciesIndex: (idx, customText) => {
      hasSelected = true;
      selectedName = speciesList[idx]?.custom ? String(customText || '') : (speciesList[idx]?.name || '');
      appliedCalls.push({ idx, customText });
    },
    getAiConsent: () => aiConsent,
    setAiConsent: async (v) => { aiConsent = v; },
    stripImageMeta: async (f) => f,
    toast() {}
  });

  // Case 1: Catalog match auto-selects 黃腳鱲 and renders percentage confidence
  nextFetchResponse = {
    status: 200,
    body: {
      ok: true,
      log_id: 'log-1',
      is_fish_photo: true,
      multiple_fish: false,
      hazard_level: 'none',
      candidates: [{ species_name: '黃腳鱲', in_catalog: true, confidence: 'high', confidence_pct: 94, reason_zh_hk: '腹鰭鮮黃' }],
      quota: { remaining: 4, total_limit: 5, daily_limit: 5, bonus_claimed: false, bonus_unlock_amount: 2 }
    }
  };
  fakeWindow.aiIdentifyLib.onCatchPhotoSelected({ type: 'image/jpeg' });
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(appliedCalls[0], { idx: 0, customText: '' });
  assert.match(mountedHtml, /黃腳鱲/);
  assert.match(mountedHtml, /94%/);
  assert.ok(!mountedHtml.includes('高信心') && !mountedHtml.includes('中信心'), 'AI confidence must display % instead of text tiers');
  assert.match(mountedHtml, /今日剩 4\/5/);

  // Case 1b: Pressing 「換一張」 (calls onCatchPhotoCleared() then onCatchPhotoSelected()) MUST auto-update the species below
  fakeWindow.aiIdentifyLib.onCatchPhotoCleared();
  hasSelected = true; // UI still holds the previous AI-filled species (黃腳鱲)
  appliedCalls = [];
  nextFetchResponse = {
    status: 200,
    body: {
      ok: true,
      log_id: 'log-1b',
      is_fish_photo: true,
      multiple_fish: false,
      hazard_level: 'none',
      candidates: [{ species_name: '東星斑', in_catalog: true, confidence: 'high', reason_zh_hk: '換相後辨識新魚種' }],
      quota: { remaining: 4, total_limit: 5, daily_limit: 5, bonus_claimed: false, bonus_unlock_amount: 2 }
    }
  };
  fakeWindow.aiIdentifyLib.onCatchPhotoSelected({ type: 'image/jpeg' });
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(appliedCalls[0], { idx: 2, customText: '' }, 'Photo swap via 換一張 must auto-update previously AI-filled species');

  // Case 1c: WhatsApp share bonus claims +2 quota cleanly
  const shareBonusAmt = await fakeWindow.aiIdentifyLib.claimShareBonus();
  assert.equal(shareBonusAmt, 2, 'claimShareBonus should return 2 on first claim');
  assert.equal(bonusCalls[0]?.p_type, 'whatsapp_share');

  // Case 2: Out-of-catalog species auto-selects 其他 + fills customSpecies
  hasSelected = false;
  selectedName = '';
  appliedCalls = [];
  nextFetchResponse = {
    status: 200,
    body: {
      ok: true,
      log_id: 'log-2',
      is_fish_photo: true,
      multiple_fish: false,
      hazard_level: 'none',
      candidates: [{ species_name: '龍膽石斑', in_catalog: false, confidence: 'medium', reason_zh_hk: '非清單魚種' }],
      quota: { remaining: 3, total_limit: 5, daily_limit: 5, bonus_claimed: false, bonus_unlock_amount: 2 }
    }
  };
  fakeWindow.aiIdentifyLib.onCatchPhotoSelected({ type: 'image/jpeg' });
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(appliedCalls[0], { idx: 3, customText: '龍膽石斑' });

  // Case 3: Toxic fish triggers toxic warning dialog even when user already manually picked
  hasSelected = true;
  fakeWindow.aiIdentifyLib.notifyManualSpeciesPick();
  appliedCalls = [];
  openedDialogs = [];
  nextFetchResponse = {
    status: 200,
    body: {
      ok: true,
      log_id: 'log-3',
      is_fish_photo: true,
      multiple_fish: false,
      hazard_level: 'toxic',
      hazard_species: '石頭魚',
      hazard_label: '致命劇毒棘',
      hazard_advice: '切勿徒手觸碰',
      candidates: [{ species_name: '石頭魚', in_catalog: true, confidence: 'high', reason_zh_hk: '岩石狀劇毒魚', hazard: 'toxic' }],
      quota: { remaining: 2, total_limit: 5, daily_limit: 5, bonus_claimed: false, bonus_unlock_amount: 2 }
    }
  };
  fakeWindow.aiIdentifyLib.onCatchPhotoSelected({ type: 'image/jpeg' });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(appliedCalls.length, 0, 'Must NOT overwrite species already manually selected by user');
  assert.ok(openedDialogs.includes('ai-toxic-alert-dialog'), 'Toxic warning dialog must pop up');

  // Case 4: Food-safety fish shows orange food banner without popup modal
  hasSelected = false;
  openedDialogs = [];
  nextFetchResponse = {
    status: 200,
    body: {
      ok: true,
      log_id: 'log-4',
      is_fish_photo: true,
      multiple_fish: false,
      hazard_level: 'food',
      hazard_species: '東星斑',
      hazard_label: '雪卡毒風險',
      hazard_advice: '野生大型個體有雪卡毒風險',
      candidates: [{ species_name: '東星斑', in_catalog: true, confidence: 'high', reason_zh_hk: '鮮紅身滿佈藍點', hazard: 'food' }],
      quota: { remaining: 1, total_limit: 5, daily_limit: 5, bonus_claimed: false, bonus_unlock_amount: 2 }
    }
  };
  fakeWindow.aiIdentifyLib.onCatchPhotoSelected({ type: 'image/jpeg' });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(openedDialogs.length, 0, 'Food safety must NOT pop up blocking modal');
  assert.match(mountedHtml, /is-food/);
  assert.match(mountedHtml, /雪卡毒風險/);

  // Case 5: User hits 5/5 daily limit -> shows +2 unlock button
  hasSelected = false;
  nextFetchResponse = {
    status: 429,
    body: {
      ok: false,
      error_code: 'AI_USER_LIMIT',
      quota: { remaining: 0, total_limit: 5, daily_limit: 5, bonus_claimed: false, bonus_unlock_amount: 2 }
    }
  };
  fakeWindow.aiIdentifyLib.onCatchPhotoSelected({ type: 'image/jpeg' });
  await new Promise(r => setTimeout(r, 30));
  assert.match(mountedHtml, /免費解鎖今日 \+2 次/);

  // Case 6: Submitting catch with AI consent uploads de-EXIF sample & links catch
  await fakeWindow.aiIdentifyLib.afterCatchSubmitted({
    logId: 'log-1',
    catchId: 'catch-99',
    finalSpecies: '黃腳鱲',
    isCustom: false,
    photoFile: { type: 'image/jpeg' }
  });
  assert.equal(uploadedTrainingPaths.length, 2);
  assert.equal(uploadedTrainingPaths[0].bucket, 'ai-fish-samples');
  assert.equal(uploadedTrainingPaths[1].bucket, 'ai-fish-samples');
  assert.match(uploadedTrainingPaths[1].path, /\/thumbs\//);
  assert.equal(linkCatchCalls[0].p_submit_training, true);
  assert.equal(linkCatchCalls[0].p_final_species, '黃腳鱲');

  // Case 7: Without consent, does NOT upload training photo
  aiConsent = false;
  uploadedTrainingPaths = [];
  linkCatchCalls = [];
  await fakeWindow.aiIdentifyLib.afterCatchSubmitted({
    logId: 'log-2',
    catchId: 'catch-100',
    finalSpecies: '黃腳鱲',
    isCustom: false,
    photoFile: { type: 'image/jpeg' }
  });
  assert.equal(uploadedTrainingPaths.length, 0);
  assert.equal(linkCatchCalls[0].p_submit_training, false);

  // Case 8: With consent + duplicate dHash, skips Storage upload while still linking catch log
  aiConsent = true;
  uploadedTrainingPaths = [];
  linkCatchCalls = [];
  fakeWindow.aiCollectorLib = {
    computeImageDHash: async () => 'a1b2c3d4e5f60789',
    resetCache() {}
  };
  const origRpc = fakeWindow.aiIdentifyLib; // keep ref
  assert.ok(origRpc);
  fakeWindow.aiIdentifyLib.init({
    sb: {
      auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
      storage: {
        from(bucket) {
          return {
            async upload(p) {
              uploadedTrainingPaths.push({ bucket, path: p });
              return { error: null };
            }
          };
        }
      },
      rpc: async (name, args) => {
        if (name === 'ai_fish_samples_check_duplicates') {
          return { data: { duplicate_indices: [0], threshold: 6 }, error: null };
        }
        if (name === 'ai_identify_link_catch') {
          linkCatchCalls.push(args);
          return { data: { linked: true, sample_saved: false, duplicate_skipped: true }, error: null };
        }
        return { data: {}, error: null };
      }
    },
    sbUrl: 'https://example.supabase.co',
    sbKey: 'anon',
    getUser: () => ({ id: 'u-1' }),
    getSpecies: () => speciesList,
    hasSelectedSpecies: () => false,
    isTutorial: () => false,
    applySpeciesIndex: () => {},
    getAiConsent: () => true,
    setAiConsent: async () => {},
    stripImageMeta: async (f) => f,
    toast() {}
  });
  await fakeWindow.aiIdentifyLib.afterCatchSubmitted({
    logId: 'log-dup',
    catchId: 'catch-101',
    finalSpecies: '黃腳鱲',
    isCustom: false,
    photoFile: { type: 'image/jpeg' }
  });
  assert.equal(uploadedTrainingPaths.length, 0, 'Duplicate trip photo must NOT re-upload to Storage');
  assert.equal(linkCatchCalls[0].p_submit_training, false);
  assert.equal(linkCatchCalls[0].p_image_dhash, 'a1b2c3d4e5f60789');
});

test('lib/ai-collector.js 64-bit dHash computation & Hamming distance accuracy', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/ai-collector.js'), 'utf8');
  const sandbox = {
    document: { getElementById: () => null },
    window: {}
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox);

  const { computeDHashFromRgba, hammingDistanceHex } = sandbox.aiCollectorLib;
  assert.equal(typeof computeDHashFromRgba, 'function');
  assert.equal(typeof hammingDistanceHex, 'function');

  // Build a 9x8 synthetic pattern (bright on left -> dark on right alternating by row)
  const makeRgba = (fn) => {
    const arr = new Uint8ClampedArray(9 * 8 * 4);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 9; x++) {
        const v = Math.max(0, Math.min(255, Math.round(fn(x, y))));
        const off = (y * 9 + x) * 4;
        arr[off] = v;
        arr[off + 1] = v;
        arr[off + 2] = v;
        arr[off + 3] = 255;
      }
    }
    return arr;
  };

  const imgA = makeRgba((x, y) => (y % 2 === 0 ? 220 - x * 20 : 40 + x * 20));
  const imgASlightlyDarker = makeRgba((x, y) => (y % 2 === 0 ? 220 - x * 20 : 40 + x * 20) * 0.85 + 5);
  const imgInverted = makeRgba((x, y) => 255 - (y % 2 === 0 ? 220 - x * 20 : 40 + x * 20));

  const hashA = computeDHashFromRgba(imgA);
  const hashA2 = computeDHashFromRgba(imgASlightlyDarker);
  const hashInv = computeDHashFromRgba(imgInverted);

  assert.match(hashA, /^[0-9a-f]{16}$/);
  assert.equal(hammingDistanceHex(hashA, hashA), 0);
  assert.ok(hammingDistanceHex(hashA, hashA2) <= 6, 'Brightness/compression tweak stays within duplicate threshold');
  assert.equal(hammingDistanceHex(hashA, hashInv), 64, 'Completely inverted image has max Hamming distance 64');
  assert.equal(hammingDistanceHex('invalid', hashA), 64, 'Malformed hash safely returns 64');

  // Plan A: species-free photo contribution defaults to 待分類 and omits manual species picker
  assert.ok(src.includes("UNCLASSIFIED_SPECIES = '待分類'"), 'Defaults unclassified uploads to 待分類');
  assert.ok(!src.includes('id="ai-col-pick-fish"'), 'Manual species picker step removed from collector modal');
});


