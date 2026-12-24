'use strict';
// Decide se um resultado da internet é mesmo a obra do arquivo, juntando provas
// (nome no Brasil, temporadas que existem, ano, número de episódios) em vez de só comparar letras.
// Na dúvida NÃO escolhe: devolve os candidatos para a pessoa confirmar.
const { normalizeTitle } = require('./parser');

// Nome exato, mas sem acento/pontuação. Mantém os artigos: "A Origem" (filme) ≠ "Origem" (série).
function strictTitle(t) {
  return String(t || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const WEAK = new Set(['the', 'and', 'for', 'com', 'que', 'dos', 'das', 'uma', 'season', 'temporada', 'part', 'parte', 'serie', 'series', 'movie', 'filme']);
function strongTokens(t) {
  return normalizeTitle(t).split(' ').filter((w) => w.length >= 3 && !WEAK.has(w) && !/^\d+$/.test(w));
}

function bigramSimilarity(a, b) {
  a = normalizeTitle(a); b = normalizeTitle(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = (s) => { const g = new Map(); const t = ` ${s} `; for (let i = 0; i < t.length - 1; i++) { const k = t.slice(i, i + 2); g.set(k, (g.get(k) || 0) + 1); } return g; };
  const ga = grams(a), gb = grams(b);
  let inter = 0, total = 0;
  for (const [k, v] of ga) { inter += Math.min(v, gb.get(k) || 0); total += v; }
  for (const v of gb.values()) total += v;
  return (2 * inter) / total;
}

// 1 = igual; 0,93 = igual sem artigos; 0,8 = um contém o outro; abaixo disso é só "parecido".
function compareTitles(a, b) {
  const sa = strictTitle(a), sb = strictTitle(b);
  if (!sa || !sb) return 0;
  if (sa === sb) return 1;
  // Nomes em outro alfabeto perdem quase tudo ao normalizar (“Легенда о Vox Machina” viraria “vox machina”).
  const foreign = (t) => /[^\u0000-\u024F\u2000-\u206F]/.test(t);
  if (foreign(a) !== foreign(b)) return 0;
  const na = normalizeTitle(a), nb = normalizeTitle(b);
  if (na && na === nb) return 0.93;
  if (na && nb && na.replace(/ /g, '') === nb.replace(/ /g, '')) return 0.93;
  const ta = strongTokens(a), tb = strongTokens(b);
  const [small, big] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (small.length >= 2 && small.every((w) => big.includes(w))) return 0.8;
  return bigramSimilarity(a, b) * 0.75;
}

// O nome da pasta só é pista se tiver algo em comum com o nome do arquivo
// (downloads soltos caem dentro da pasta de outra série).
function folderIsRelated(fileTitle, folderTitle) {
  const a = strongTokens(fileTitle), b = strongTokens(folderTitle);
  if (!a.length) return true;
  return b.some((w) => a.includes(w));
}

const SRC_WEIGHT = { file: 1, folder: 0.97, translated: 0.95 };

/**
 * query: { titles: [{ t, src }], year, seasons: { [n]: { max, year } }, kind: 'tv'|'movie', absolute }
 * cand:  { title, originalTitle, akas: [{ name, country }], year, seasons: [{ n, episodes, year }] | null }
 */
function evaluate(query, cand) {
  const names = [];
  const push = (name, label) => { if (name) names.push({ name, label }); };
  for (const a of cand.akas || []) if (a.country === 'BR') push(a.name, 'nome no Brasil');
  push(cand.title, 'nome');
  push(cand.originalTitle, 'nome original');
  for (const a of cand.akas || []) if (a.country !== 'BR') push(a.name, 'outro nome');

  let title = 0, hit = null;
  for (const q of query.titles) {
    for (const n of names) {
      const s = compareTitles(q.t, n.name) * (SRC_WEIGHT[q.src] || 1);
      if (s > title) { title = s; hit = { ...n, src: q.src, q: q.t }; }
    }
  }
  const pros = [], cons = [];
  let score = title;
  let corroborated = false;
  let veto = false;
  if (hit && title >= 0.9) {
    pros.push(hit.src === 'translated' ? `“${hit.name}” é a tradução de “${query.titles[0].t}”` : hit.label === 'nome no Brasil' ? `No Brasil chama “${hit.name}”` : `Nome igual: “${hit.name}”`);
  } else if (hit && title >= 0.7) pros.push(`Nome parecido: “${hit.name}”`);
  else cons.push('O nome é diferente');

  const list = Array.isArray(cand.seasons) ? cand.seasons.filter((s) => s.n > 0) : [];
  const byYear = list.some((s) => s.n >= 1900); // programas numerados por ano
  const owned = Object.entries(query.seasons || {}).map(([n, v]) => ({ n: Number(n), ...v })).filter((s) => s.n > 0);
  if (query.kind === 'tv' && list.length && !byYear && !query.absolute) {
    const last = Math.max(...list.map((s) => s.n));
    for (const o of owned) {
      const s = list.find((x) => x.n === o.n);
      if (!s) {
        if (o.n > last) { veto = true; cons.push(`Não tem temporada ${o.n} (só ${last})`); }
        continue;
      }
      if (o.n >= 2) { score += 0.12; corroborated = true; pros.push(`Tem a temporada ${o.n}${s.episodes ? ` (${s.episodes} episódios)` : ''}`); }
      if (s.episodes && o.max > s.episodes + 1) { score -= 0.4; cons.push(`A temporada ${o.n} tem ${s.episodes} episódios e você tem o ${o.max}`); }
      if (o.year && s.year) {
        const d = Math.abs(o.year - s.year);
        if (d === 0) { score += 0.2; corroborated = true; pros.push(`A temporada ${o.n} é de ${s.year}`); }
        else if (d > 1) { score -= 0.6; veto = true; cons.push(`A temporada ${o.n} é de ${s.year}, não de ${o.year}`); }
      }
    }
  }
  if (query.year) {
    const years = [cand.year, ...(cand.years || []), ...owned.map((o) => (list.find((s) => s.n === o.n) || {}).year)].filter(Boolean);
    if (years.length) {
      const d = Math.min(...years.map((y) => Math.abs(y - query.year)));
      if (d === 0) { score += 0.25; corroborated = true; pros.push(`Ano ${query.year}`); }
      else if (d === 1) score += 0.05;
      else { score -= 0.6; veto = true; cons.push(`É de ${cand.year}, não de ${query.year}`); }
    }
  }
  return { title, score, veto, corroborated, pros, cons, hit };
}

// Mesma obra vinda de duas fontes?
function sameWork(a, b) {
  if (a.imdbId && b.imdbId) return a.imdbId === b.imdbId;
  if (a.provider === b.provider) return a.id === b.id;
  if (a.kind !== b.kind) return false;
  if (a.year && b.year && Math.abs(a.year - b.year) > 1) return false;
  const na = [a.title, a.originalTitle, ...(a.akas || []).map((x) => x.name)].map(strictTitle).filter(Boolean);
  const nb = new Set([b.title, b.originalTitle, ...(b.akas || []).map((x) => x.name)].map(strictTitle).filter(Boolean));
  return na.some((n) => nb.has(n));
}

/**
 * Junta candidatos da mesma obra, ordena e decide.
 * Retorna { status: 'ok' | 'doubt' | 'none', best, works }
 */
function decide(query, candidates) {
  const works = [];
  for (const c of candidates) {
    const ev = evaluate(query, c);
    const w = works.find((x) => x.members.some((m) => sameWork(m.cand, c)));
    if (w) w.members.push({ cand: c, ev }); else works.push({ members: [{ cand: c, ev }] });
  }
  for (const w of works) {
    // Uma fonte com dados de temporada que desmente vale mais que outra sem dados.
    w.members.sort((a, b) => (a.ev.veto - b.ev.veto) || b.ev.score - a.ev.score);
    w.ev = w.members[0].ev;
    w.cand = w.members[0].cand;
  }
  works.sort((a, b) => (a.ev.veto - b.ev.veto) || b.ev.score - a.ev.score);
  const alive = works.filter((w) => !w.ev.veto && w.ev.title >= 0.45);
  const best = alive[0];
  if (!best) return { status: 'none', best: null, works };
  const strong = best.ev.title >= 0.92 || (best.ev.title >= 0.88 && best.ev.corroborated);
  const rival = alive.slice(1).find((w) => w.ev.title >= 0.88 && best.ev.score - w.ev.score < 0.1);
  if (strong && !rival && best.ev.score >= 0.88) return { status: 'ok', best, works: alive };
  // “A Lenda de Vox Machina” T4 × “The Legend of Vox Machina”: nome parcial, mas a temporada existe e não há outra obra parecida.
  const alone = !alive.slice(1).some((w) => w.ev.title >= 0.5);
  if (alone && best.ev.corroborated && best.ev.title >= 0.75 && best.ev.score >= 0.87) return { status: 'ok', best, works: alive };
  const plausible = alive.filter((w) => w.ev.title >= 0.62 || (w.ev.title >= 0.5 && w.ev.corroborated));
  return { status: plausible.length ? 'doubt' : 'none', best: null, works: plausible };
}

module.exports = { strictTitle, strongTokens, compareTitles, folderIsRelated, evaluate, sameWork, decide, bigramSimilarity };
