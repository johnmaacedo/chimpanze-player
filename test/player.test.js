'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const load = Module._load;
Module._load = (r, ...a) => (r === 'electron' ? { app: { isPackaged: false, getPath: () => require('os').tmpdir() }, net: {} } : load(r, ...a));
const { decideCrop, sanitizeScreen } = require('../src/main/screen-fit');
const { sanitizeSub, subProps, SUB_PRESETS } = require('../src/main/subtitles');
const { budgetMP, processDims } = require('../src/main/rtx');
const VP = require('../src/main/video-profile');

const s = (list) => list.map(([w, h, x, y]) => ({ w, h, x, y }));
const rep = (n, c) => Array.from({ length: n }, () => c);
// Medidas reais nesta placa (RTX 5070).
const BAL = { fps: { '1920x1080': 131.8, '1280x720': 201.3 } };
const QUA = { fps: { '1920x1080': 98.4, '1280x720': 165.8 } };

test('tarjas de Origem: 1920x960, ignorando cenas escuras', () => {
  const r = decideCrop(s([...rep(13, [1920, 960, 0, 60]), [1904, 960, 16, 60], [440, 436, 110, 390], [106, -1078, 1032, 1080], [896, 324, 106, 628]]), 1920, 1080);
  assert.deepEqual(r.crop, { x: 0, y: 60, w: 1920, h: 960 });
});
test('sem tarjas: não corta nada, mesmo com cenas escuras', () => {
  assert.equal(decideCrop(s([...rep(10, [1920, 1080, 0, 0]), [1740, 1080, 90, 0], ...rep(5, [1920, 800, 0, 140])]), 1920, 1080).crop, null);
});
test('filme que muda de formato: mantém a imagem inteira e avisa', () => {
  const r = decideCrop(s([...rep(14, [1920, 800, 0, 140]), ...rep(4, [1920, 1080, 0, 0])]), 1920, 1080);
  assert.equal(r.crop, null);
  assert.equal(r.mixed, true);
});
test('poucas amostras boas: não arrisca', () => {
  assert.equal(decideCrop(s(rep(3, [1920, 800, 0, 140])), 1920, 1080).crop, null);
});
test('corte sempre em número par (exigência do vídeo 4:2:0)', () => {
  const { crop } = decideCrop(s(rep(8, [1920, 803, 0, 139])), 1920, 1080);
  assert.equal(crop.y % 2 + crop.h % 2, 0);
});
test('60 FPS: 1080p inteiro em qualquer modelo', () => {
  assert.equal(processDims(1920, 1080, 'auto', 'rtx', { budget: budgetMP(BAL, 60) }).scaled, false);
  assert.equal(processDims(1920, 1080, 'auto', 'rtx', { budget: budgetMP(QUA, 60) }).scaled, false);
});
test('120 FPS: reduz a área só o necessário e mantém a proporção', () => {
  const d = processDims(1920, 1080, 'auto', 'rtx', { budget: budgetMP(BAL, 120) });
  assert.ok(d.scaled && d.h >= 780 && d.h <= 960, JSON.stringify(d));
  assert.ok(Math.abs(d.w / d.h - 16 / 9) < 0.02);
});
test('sem medida da placa: não limita', () => {
  assert.equal(processDims(1920, 1080, 'auto', 'rtx', { budget: budgetMP({}, 120) }).scaled, false);
});
test('ultrawide: motor comum reduz para 1920, o motor largo mantém 2538', () => {
  assert.equal(processDims(2538, 1080, 'auto', 'rtx', { budget: Infinity }).w, 1920);
  assert.deepEqual(processDims(2538, 1080, 'auto', 'rtx', { budget: Infinity, wide: true }), { w: 2538, h: 1080, scaled: false });
});
test('nenhuma combinação passa do limite do motor', () => {
  for (const [w, h] of [[3840, 2160], [2538, 1080], [1440, 1080], [1080, 1920], [4096, 1716], [1920, 1088]]) for (const res of ['auto', 'native', '1080', '720']) for (const wide of [false, true]) {
    const d = processDims(w, h, res, 'rtx', { wide, budget: 1.5 });
    assert.ok(d.w <= (wide ? 2560 : 1920) && d.h <= (wide ? 1440 : 1088), `${w}x${h} ${res} ${wide} -> ${d.w}x${d.h}`);
  }
});
test('escala do RTX VSR no ultrawide respeita largura e altura', () => {
  const v = VP.sanitizeVideo({ upscaler: 'rtx', motion: 'off' });
  const c = { videoW: 1920, videoH: 1080, displayW: 3440, displayH: 1440 };
  const f = (cover, x) => VP.buildFilters(v, { ...c, ...x, cover, rife: null }, '').vsr;
  if (process.platform === 'win32') {
    assert.equal(f(false), 1.333); assert.equal(f(true), 1.792);
    assert.equal(f(false, { videoH: 804 }), 1.791);
  }
});
test('FPS: aceita só as opções oferecidas', () => {
  assert.equal(VP.sanitizeVideo({ targetFps: 120 }).targetFps, 120);
  assert.equal(VP.sanitizeVideo({ targetFps: 999 }).targetFps, 60);
});
test('legendas: valores inválidos voltam ao padrão', () => {
  const x = sanitizeSub({ color: 'red', size: 999, font: 'Arial"; --x', codepage: 'zz' });
  assert.equal(x.color, '#FFFFFF'); assert.equal(x.size, 120); assert.ok(!/["';]/.test(x.font)); assert.equal(x.codepage, 'pt');
  for (const p of Object.values(SUB_PRESETS)) assert.deepEqual(sanitizeSub(sanitizeSub(p)), sanitizeSub(p));
  assert.equal(subProps(sanitizeSub({ box: 0.5 }))['sub-back-color'], '#80000000');
});
test('encaixe: valores inválidos voltam ao padrão', () => {
  assert.deepEqual(sanitizeScreen({ mode: 'x', zoom: 'a', aspect: 1 }), sanitizeScreen());
});

test('motor ultrawide só entra quando sustenta a resolução cheia', () => {
  const { wideFits } = require('../src/main/rtx');
  const info = { fps: { '2560x1080': 96, '1920x1080': 102 } };
  assert.equal(wideFits(info, 2538, 1080, 60), true);
  assert.equal(wideFits(info, 2538, 1080, 120), false);
  assert.equal(wideFits(info, 2560, 1440, 60), false);
  assert.equal(wideFits(info, 3840, 1600, 60), false);
  assert.equal(wideFits(null, 2538, 1080, 60), false);
});

test('FPS final: múltiplo exato quando cabe no monitor', () => {
  const { smoothTarget, aiLoad } = require('../src/main/rtx');
  assert.equal(smoothTarget(25, 120, 240), 125);
  assert.equal(smoothTarget(25, 120, 120), 120);
  assert.equal(smoothTarget(25, 60, 240), 60);
  assert.equal(smoothTarget(23.976, 120, 120), 119.88);
  assert.equal(smoothTarget(24000 / 1001, 60, 60), 60);
  assert.equal(smoothTarget(undefined, 120, 240), 120);
  assert.equal(aiLoad(23.976, 60), 1);
  assert.ok(aiLoad(25, 120) > 1.15 && aiLoad(30, 60) < 0.7);
});
