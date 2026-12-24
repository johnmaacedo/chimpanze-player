'use strict';
// Encaixe do vídeo na tela: acha as tarjas pretas gravadas no arquivo e decide corte/preenchimento.
const { spawn } = require('child_process');
const fs = require('fs');

const DEFAULT_SCREEN = Object.freeze({
  mode: 'auto',   // original | auto (sem tarjas) | balanced | fill
  zoom: 0,        // -0.5 a 1 (escala log2 do mpv)
  posY: 0,        // -1 (cima) a 1 (baixo): que parte aparece quando a imagem é cortada
  aspect: 'auto', // auto | 16:9 | 4:3 | 2.35:1 | 21:9
});
const MODES = { original: 0, auto: 0, balanced: 0.5, fill: 1 };
const ASPECTS = { auto: 'no', '16:9': '16:9', '4:3': '4:3', '2.35:1': '2.35', '21:9': '21:9' };

function sanitizeScreen(v) {
  const o = { ...DEFAULT_SCREEN, ...(v || {}) };
  const num = (x, a, b) => { x = Number(x); return Number.isFinite(x) ? Math.min(b, Math.max(a, x)) : 0; };
  if (!(o.mode in MODES)) o.mode = 'auto';
  if (!(o.aspect in ASPECTS)) o.aspect = 'auto';
  o.zoom = num(o.zoom, -0.5, 1);
  o.posY = num(o.posY, -1, 1);
  return o;
}

// Propriedades do mpv para o encaixe (o corte das tarjas é tratado à parte).
function screenProps(s) {
  return { panscan: MODES[s.mode], 'video-zoom': s.zoom, 'video-align-y': s.posY, 'video-aspect-override': ASPECTS[s.aspect] };
}

/**
 * Decide o corte a partir de amostras "w:h:x:y" do filme inteiro.
 * Cena escura parece ter tarjas maiores do que tem, nunca menores: vale a MAIOR área vista. Assim, num
 * filme que muda de formato (cenas IMAX), nenhum pedaço da imagem é perdido.
 */
function decideCrop(samples, w, h) {
  const ok = samples.filter((c) => c.w >= w * 0.98 && c.h > h * 0.5 && c.h <= h && Math.abs(c.y - (h - c.h - c.y)) <= Math.max(4, h * 0.012));
  if (ok.length < 4) return { crop: null, mixed: false };
  const max = Math.max(...ok.map((c) => c.h));
  const near = ok.filter((c) => c.h >= max - 4);
  // Fundo de escala: a maior área apareceu em poucas amostras e a maioria concorda numa menor.
  const counts = new Map();
  for (const c of ok) { const k = Math.round(c.h / 8) * 8; counts.set(k, (counts.get(k) || 0) + 1); }
  const [commonH, commonN] = [...counts].sort((a, b) => b[1] - a[1])[0];
  const mixed = commonH < max - 12 && commonN >= ok.length * 0.4;
  if (h - max < h * 0.02) return { crop: null, mixed };
  if (near.length < 2) return { crop: null, mixed };
  const top = Math.max(...near.map((c) => c.y)) & ~1;
  const ch = Math.min(h - top, max) & ~1;
  return { crop: { x: 0, y: top, w: w & ~1, h: ch }, mixed };
}

const cache = new Map();

// Passa rápido pelo arquivo (cerca de 1 s): um quadro-chave a cada 1/24 da duração.
function detectBars(mpv, file, w, h, duration) {
  if (!w || !h || !duration || duration < 60 || /^[a-z]+:\/\//i.test(file)) return Promise.resolve({ crop: null, mixed: false });
  let key = file;
  try { const st = fs.statSync(file); key = `${file}|${st.size}|${st.mtimeMs}`; } catch (_) { return Promise.resolve({ crop: null, mixed: false }); }
  if (cache.has(key)) return cache.get(key);
  const p = new Promise((resolve) => {
    const child = spawn(mpv, ['--no-config', '--vo=null', '--ao=null', '--no-audio', '--no-sub', '--untimed', '--hr-seek=no', '--load-scripts=no',
      '--start=5%', `--sstep=${(duration * 0.86 / 24).toFixed(1)}`, '--frames=24', '--hwdec=no', '--vd-lavc-threads=4',
      '--msg-level=all=no,ffmpeg=v', '--vf=lavfi=[cropdetect=limit=24/255:round=2:skip=0:reset=1]', '--', file], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const add = (d) => { out += d; };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const timer = setTimeout(() => { try { child.kill(); } catch (_) { /* ok */ } }, 20000);
    child.on('error', () => { clearTimeout(timer); resolve({ crop: null, mixed: false }); });
    child.on('close', () => {
      clearTimeout(timer);
      const samples = [...out.matchAll(/crop=(\d+):(-?\d+):(\d+):(\d+)/g)].map((m) => ({ w: +m[1], h: +m[2], x: +m[3], y: +m[4] }));
      resolve(decideCrop(samples, w, h));
    });
  });
  cache.set(key, p);
  return p;
}

module.exports = { DEFAULT_SCREEN, sanitizeScreen, screenProps, decideCrop, detectBars };
