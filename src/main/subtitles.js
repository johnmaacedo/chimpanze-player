'use strict';
// Aparência das legendas: opções do usuário -> propriedades do mpv.
const DEFAULT_SUB = Object.freeze({
  font: 'Segoe UI', size: 46, bold: false, color: '#FFFFFF',
  outline: 2.5, outlineColor: '#000000', shadow: 1,
  box: 0,              // opacidade do fundo (0 = sem fundo)
  boxColor: '#000000',
  pos: 100,            // 0 (alto) a 100 (embaixo)
  spacing: 0,
  force: false,        // aplicar também a legendas com estilo próprio (ASS, comum em animes)
  noSdh: false,        // esconder [música], (risos)…
  codepage: 'pt',      // como ler acentos de arquivos antigos
  secondTop: true,     // segunda legenda no alto (true) ou logo acima da primeira
});
const SUB_PRESETS = {
  padrao: {}, 
  cinema: { color: '#FFE27A', size: 48, outline: 2, shadow: 2 },
  contraste: { bold: true, size: 50, outline: 0, shadow: 0, box: 0.85 },
  streaming: { font: 'Arial', size: 48, bold: true, outline: 1.2, shadow: 2 },
  grande: { size: 64, bold: true, outline: 3 },
};
// Sem "+": só vale para arquivo que não é UTF-8 válido, então nunca estraga um arquivo certo.
const CODEPAGES = { pt: 'cp1252', auto: 'auto', central: 'cp1250', cirilico: 'cp1251', grego: 'cp1253', turco: 'cp1254', japones: 'shift_jis', coreano: 'cp949', chines: 'gb18030' };
const SUB_EXTS = ['srt', 'ass', 'ssa', 'vtt', 'sub', 'idx', 'sup', 'smi', 'txt', 'lrc'];

const hex = (c, d) => (/^#[0-9a-f]{6}$/i.test(c) ? c.toUpperCase() : d);

function sanitizeSub(v) {
  const o = { ...DEFAULT_SUB, ...(v || {}) };
  const num = (k, a, b) => { const x = Number(o[k]); o[k] = Number.isFinite(x) ? Math.min(b, Math.max(a, x)) : DEFAULT_SUB[k]; };
  num('size', 16, 120); num('outline', 0, 8); num('shadow', 0, 8); num('box', 0, 1); num('pos', 0, 100); num('spacing', -2, 10);
  for (const k of ['color', 'outlineColor', 'boxColor']) o[k] = hex(o[k], DEFAULT_SUB[k]);
  for (const k of ['bold', 'force', 'noSdh', 'secondTop']) o[k] = !!o[k];
  o.font = String(o.font || DEFAULT_SUB.font).replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 60) || DEFAULT_SUB.font;
  if (!(o.codepage in CODEPAGES)) o.codepage = 'pt';
  return o;
}

function subProps(s) {
  const alpha = Math.round(s.box * 255).toString(16).padStart(2, '0').toUpperCase();
  return {
    'sub-font': s.font, 'sub-font-size': s.size, 'sub-bold': s.bold, 'sub-color': s.color,
    'sub-outline-size': s.outline, 'sub-outline-color': s.outlineColor, 'sub-shadow-offset': s.shadow,
    'sub-border-style': s.box > 0 ? 'background-box' : 'outline-and-shadow',
    'sub-back-color': s.box > 0 ? `#${alpha}${s.boxColor.slice(1)}` : '#A0000000',
    'sub-spacing': s.spacing, 'sub-pos': s.pos, 'sub-margin-y': 48,
    'sub-ass-override': s.force ? 'force' : 'scale',
    'sub-filter-sdh': s.noSdh,
    'sub-codepage': CODEPAGES[s.codepage],
    'secondary-sub-pos': s.secondTop ? 0 : Math.max(0, s.pos - 14),
  };
}

module.exports = { DEFAULT_SUB, SUB_PRESETS, CODEPAGES, SUB_EXTS, sanitizeSub, subProps };
