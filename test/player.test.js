'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const load = Module._load;
Module._load = (r, ...a) => (r === 'electron' ? { app: { isPackaged: false, getPath: () => require('os').tmpdir() }, net: {} } : load(r, ...a));
const { decideCrop, sanitizeScreen } = require('../src/main/screen-fit');
const { sanitizeSub, subProps, SUB_PRESETS } = require('../src/main/subtitles');
const VP = require('../src/main/video-profile');

const s = (list) => list.map(([w, h, x, y]) => ({ w, h, x, y }));
const rep = (n, c) => Array.from({ length: n }, () => c);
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

const { smoothTarget, madePerSecond, fullDims, fpsChoices, isDeep, gpuLoad, speedAt } = require('../src/main/rtx');
const RTX5070 = { fps: { '1920x1080': 166, '2560x1080': 144, '3440x1440': 69 } };
test('a IA nunca reduz a imagem abaixo do arquivo ou da tela', () => {
  for (const [w, h] of [[1280, 720], [1920, 804], [1920, 1080], [2538, 1080], [2560, 1440], [3440, 1440]]) {
    // Inclusive num monitor menor que o vídeo (o vertical, por exemplo).
    for (const [dw, dh] of [[3440, 1440], [1080, 1920], [0, 0]]) assert.deepEqual(fullDims(w, h, dw, dh, false), { w, h, scaled: false });
  }
  // 4K num monitor 1440p: só até o tamanho em que ele aparece.
  assert.deepEqual(fullDims(3840, 2160, 3440, 1440, false), { w: 2560, h: 1440, scaled: true });
  // 4K num monitor 4K: grande demais, então não liga a IA (em vez de reduzir).
  assert.equal(fullDims(3840, 2160, 3840, 2160, false), null);
  assert.deepEqual(fpsChoices(RTX5070, null, 24, 240), []);
});
test('a escolha não muda com a variação normal da medida', () => {
  for (const k of [0.92, 1, 1.05]) {
    const info = { fps: Object.fromEntries(Object.entries(RTX5070.fps).map(([s, v]) => [s, v * k])) };
    assert.deepEqual(fpsChoices(info, { w: 2538, h: 1080 }, 25, 240), [60]);
    assert.deepEqual(fpsChoices(info, { w: 1920, h: 1080 }, 24, 240), [60, 90]);
    assert.deepEqual(fpsChoices(info, { w: 1920, h: 1080 }, 24, 240, { deep: true }), [60, 90]);
  }
});
test('reconhece vídeo de 10 bits', () => {
  for (const p of ['p010', 'yuv420p10', 'yuv420p10le', 'yuv444p12', 'p016']) assert.equal(isDeep({ pixelformat: p }), true, p);
  for (const p of ['nv12', 'yuv420p', 'nv16', 'yuvj420p']) assert.equal(isDeep({ pixelformat: p }), false, p);
  assert.equal(isDeep({ 'hw-pixelformat': 'p010', pixelformat: 'd3d11' }), true);
  assert.equal(isDeep(null), false);
});
// Cada linha foi conferida com o vídeo tocando em tela cheia: o que está na lista rodou sem perder quadros.
test('só oferece o FPS que a placa sustenta', () => {
  const at = (w, h, src, hz = 240, o = {}) => fpsChoices(RTX5070, { w, h }, src, hz, o);
  assert.deepEqual(at(2538, 1080, 25), [60]); // Lord of Mysteries (sai a 75): 100 perdeu quadros
  assert.deepEqual(at(1920, 1080, 24, 240, { deep: true }), [60, 90]); // 10 bits: 120 às vezes trava ao abrir
  assert.deepEqual(at(1920, 1080, 24), [60, 90]); // Mushoku: 120 perdeu quadros depois de meio minuto
  assert.deepEqual(at(1920, 960, 23.976), [60, 90, 120]); // Origem
  assert.deepEqual(at(1920, 1080, 24, 60), [60]);
  const limit = gpuLoad(RTX5070, { w: 1920, h: 1080 }, 24, 96) * 0.97;
  assert.deepEqual(at(1920, 1080, 24, 240, { limit }), [60], 'limite aprendido');
  assert.deepEqual(fpsChoices({ fps: { '1920x1080': 40 } }, { w: 1920, h: 1080 }, 24, 240), []);
  assert.deepEqual(fpsChoices(null, { w: 1920, h: 1080 }, 24, 240), []);
  assert.ok(speedAt(RTX5070, 2240, 1080) < 166 && speedAt(RTX5070, 2240, 1080) > 144);
});

test('FPS final: múltiplo exato quando cabe no monitor', () => {
  assert.equal(smoothTarget(25, 120, 240), 125);
  assert.equal(smoothTarget(25, 120, 120), 120);
  assert.equal(smoothTarget(25, 60, 240), 75);
  assert.equal(smoothTarget(25, 60, 60), 60);
  assert.equal(smoothTarget(23.976, 120, 120), 119.88);
  assert.equal(smoothTarget(24000 / 1001, 60, 60), 60);
  assert.equal(smoothTarget(undefined, 120, 240), 120);
  assert.equal(smoothTarget(24, 90, 240), 96);
  assert.equal(smoothTarget(25, 90, 240), 100);
  assert.equal(smoothTarget(30, 90, 240), 90);
  assert.equal(madePerSecond(23.976, 60), 48);
  assert.equal(madePerSecond(25, 125), 100);
  assert.equal(madePerSecond(30, 60), 30);
});
