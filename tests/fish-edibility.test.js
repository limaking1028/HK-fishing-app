const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadAtlasData() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
  const speciesMatch = html.match(/const FISH_SPECIES = \[[\s\S]*?\n\];/);
  const atlasMatch = html.match(/const POKEDEX_ALIASES =[\s\S]*?function getPokedexSafety\([\s\S]*?\n\}/);
  assert.ok(speciesMatch, 'FISH_SPECIES definition found');
  assert.ok(atlasMatch, 'POKEDEX atlas definitions found');
  const ctx = {
    escapeHtml: s => String(s ?? ''),
  };
  vm.runInNewContext(
    `${speciesMatch[0]}\n${atlasMatch[0]}\nthis.exported = { FISH_SPECIES, POKEDEX_EDIBILITY_TIERS, POKEDEX_EDIBILITY, POKEDEX_PROFILES, POKEDEX_TOXIC_HOTSPOTS, getPokedexProfile, getPokedexSafety, getPokedexEdibility, renderPokedexEdibilityBadge };`,
    ctx
  );
  return ctx.exported;
}

test('every non-custom fish species has an edibility tier, cooking tips, note, and full profile', () => {
  const {
    FISH_SPECIES,
    POKEDEX_EDIBILITY_TIERS,
    POKEDEX_PROFILES,
    getPokedexProfile,
    getPokedexSafety,
    getPokedexEdibility,
    renderPokedexEdibilityBadge,
  } = loadAtlasData();
  const species = FISH_SPECIES.filter(f => !f.custom);
  assert.equal(species.length, 61);

  for (const fish of species) {
    const safety = getPokedexSafety(fish);
    const edibility = getPokedexEdibility(fish, safety);
    assert.ok(Object.hasOwn(POKEDEX_EDIBILITY_TIERS, String(edibility.rating)), `${fish.name} has valid rating`);
    assert.notEqual(edibility.label, '未評定', `${fish.name} should not be unrated`);
    assert.ok(Array.isArray(edibility.cook) && edibility.cook.length > 0, `${fish.name} has cooking tips`);
    assert.ok(edibility.note.length > 0, `${fish.name} has edibility note`);
    if (safety.food.startsWith('不應食用')) {
      assert.equal(edibility.rating, 0, `${fish.name} do-not-eat must be tier 0`);
      assert.equal(edibility.tone, 'danger');
    }
    const badge = renderPokedexEdibilityBadge(edibility);
    assert.ok(badge.includes(edibility.label), `${fish.name} badge contains label`);

    assert.ok(Object.hasOwn(POKEDEX_PROFILES, fish.name), `${fish.name} has profile entry`);
    const profile = getPokedexProfile(fish);
    assert.ok(profile.habitat.length > 0, `${fish.name} has habitat`);
    assert.ok(profile.season.length > 0, `${fish.name} has season`);
    assert.ok(profile.size.length > 0, `${fish.name} has size`);
    assert.ok(profile.methods.length > 0, `${fish.name} has fishing methods`);
    assert.ok(profile.bait.length > 0, `${fish.name} has bait`);
    assert.ok(profile.tips.length > 0, `${fish.name} has tips`);

    const imgBase = fish.atlasIllustration || fish.photo;
    assert.ok(imgBase, `${fish.name} has an atlas image`);
    assert.ok(fs.existsSync(path.join(__dirname, '..', imgBase + '.webp')), `${fish.name} image file exists: ${imgBase}.webp`);
  }
});

test('all venomous and do-not-eat species have valid toxic hotspot markers', () => {
  const { FISH_SPECIES, POKEDEX_TOXIC_HOTSPOTS, getPokedexSafety } = loadAtlasData();
  const speciesNames = new Set(FISH_SPECIES.filter(f => !f.custom).map(f => f.name));
  const required = ['泥鯭', '星點泥鯭', '石狗公', '石崇', '老虎魚', '石頭魚', '金鼓', '坑鰜', '奄釘', '黑點土鯆', '魔鬼魚', '雞泡', '黑點多紀魨'];
  for (const name of required) {
    assert.ok(speciesNames.has(name), `${name} exists in FISH_SPECIES`);
    const pins = POKEDEX_TOXIC_HOTSPOTS[name];
    assert.ok(Array.isArray(pins) && pins.length > 0, `${name} has hotspot pins`);
    for (const pin of pins) {
      assert.ok(pin.x >= 5 && pin.x <= 95 && pin.y >= 5 && pin.y <= 95, `${name} ${pin.part} anchor in bounds`);
      assert.ok(pin.lx >= 5 && pin.lx <= 95 && pin.ly >= 5 && pin.ly <= 95, `${name} ${pin.part} label in bounds`);
      assert.ok(Math.hypot(pin.lx - pin.x, pin.ly - pin.y) >= 10, `${name} ${pin.part} leader line pulls label off fish`);
      assert.ok(pin.part.length > 0 && pin.warn.length > 0, `${name} pin has part and warn`);
    }
    const fish = FISH_SPECIES.find(f => f.name === name);
    const safety = getPokedexSafety(fish);
    assert.ok(safety.risk || safety.food.startsWith('不應食用'), `${name} has documented risk`);
  }
});

test('every non-custom FISH_SPECIES entry is synced with lib/leaderboard.js LIMITS', () => {
  const { FISH_SPECIES, getPokedexSafety } = loadAtlasData();
  const lbSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'leaderboard.js'), 'utf8');
  const lbCtx = { window: {} };
  vm.runInNewContext(lbSrc, lbCtx);
  const limits = lbCtx.window.lbLib.LIMITS;

  const fishNames = FISH_SPECIES.filter(f => !f.custom).map(f => f.name);
  const limitNames = Object.keys(limits);

  const missingInLimits = fishNames.filter(n => !Object.hasOwn(limits, n));
  const extraInLimits = limitNames.filter(n => !fishNames.includes(n));
  assert.equal(missingInLimits.length, 0, `Missing in lib/leaderboard.js LIMITS: ${missingInLimits.join(', ')}`);
  assert.equal(extraInLimits.length, 0, `Extra in lib/leaderboard.js LIMITS: ${extraInLimits.join(', ')}`);

  for (const name of ['老虎斑', '東星斑', '老鼠斑']) {
    const fish = FISH_SPECIES.find(f => f.name === name);
    const safety = getPokedexSafety(fish);
    assert.ok(safety.food.includes('雪卡毒'), `${name} should display ciguatera warning`);
  }
});
