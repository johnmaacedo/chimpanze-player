'use strict';
// Busca de metadados (capas, fundos, sinopses, episódios).
// Fontes: TMDB (com a chave gratuita do usuário), TVmaze (séries), AniList (animes) e Wikipédia/Wikidata (filmes).
// O IMDb bloqueou a consulta direta (HTTP 403); dele usamos só o arquivo oficial de notas (imdb-ratings.js).
const { decide, evaluate, strictTitle, folderIsRelated } = require('./match');

const UA = 'ChimpanzePlayer/1.0 (+local media player)';

// ---------- utilidades HTTP com fila, timeout e retry ----------
const hostState = new Map(); // host -> { last, gap }
const HOST_GAP = {
  'api.tvmaze.com': 550,
  'graphql.anilist.co': 900,
  'itunes.apple.com': 400,
  'api.themoviedb.org': 60,
  'pt.wikipedia.org': 1000,
  'en.wikipedia.org': 1000,
  'www.wikidata.org': 1000,
  'translate.googleapis.com': 300,
};

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function throttle(host) {
  const gap = HOST_GAP[host] || 100;
  const st = hostState.get(host) || { next: 0 };
  const now = Date.now();
  const wait = Math.max(0, st.next - now);
  st.next = Math.max(now, st.next) + gap;
  hostState.set(host, st);
  if (wait) await sleep(wait);
}

async function httpJson(url, opts = {}, attempt = 0) {
  const host = new URL(url).host;
  await throttle(host);
  let res;
  try {
    res = await fetch(url, {
      ...opts,
      headers: { 'User-Agent': UA, Accept: 'application/json', ...(opts.headers || {}) },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    if (attempt < 2) { await sleep(800 * (attempt + 1)); return httpJson(url, opts, attempt + 1); }
    throw err;
  }
  if (res.status === 429 && attempt < 4 && host !== 'translate.googleapis.com') {
    const ra = Number(res.headers.get('retry-after')) || 2 + attempt * 2;
    await sleep(Math.min(ra, 30) * 1000);
    return httpJson(url, opts, attempt + 1);
  }
  if (res.status >= 500 && attempt < 2) { await sleep(1000); return httpJson(url, opts, attempt + 1); }
  if (res.status === 404) return null;
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} em ${host}`), { status: res.status, host });
  return res.json();
}

function stripHtml(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/\(Source:[^)]*\)/gi, '')
    .replace(/\[Written by[^\]]*\]/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Gêneros das fontes em inglês.
const GENRES = {
  action: 'Ação', adventure: 'Aventura', animation: 'Animação', anime: 'Anime', biography: 'Biografia', children: 'Infantil', comedy: 'Comédia', crime: 'Crime',
  documentary: 'Documentário', drama: 'Drama', ecchi: 'Ecchi', espionage: 'Espionagem', family: 'Família', fantasy: 'Fantasia', food: 'Culinária', history: 'História',
  horror: 'Terror', legal: 'Jurídico', 'mahou shoujo': 'Garota mágica', mecha: 'Mecha', medical: 'Médico', music: 'Música', mystery: 'Mistério', nature: 'Natureza',
  psychological: 'Psicológico', romance: 'Romance', 'science-fiction': 'Ficção científica', 'sci-fi': 'Ficção científica', 'slice of life': 'Cotidiano',
  sports: 'Esportes', supernatural: 'Sobrenatural', thriller: 'Suspense', travel: 'Viagem', war: 'Guerra', western: 'Faroeste',
  'action & adventure': 'Ação e aventura', 'sci-fi & fantasy': 'Ficção científica e fantasia', 'war & politics': 'Guerra e política', kids: 'Infantil', soap: 'Novela', talk: 'Entrevista',
};
const genrePt = (g) => GENRES[String(g).toLowerCase()] || g;

const yearOf = (d) => Number(String(d || '').slice(0, 4)) || null;

// ---------- TMDB ----------
function tmdbFetch(key, pathAndQuery, lang) {
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  const bearer = key && key.length > 40;
  let url = `https://api.themoviedb.org/3${pathAndQuery}${sep}language=${encodeURIComponent(lang || 'pt-BR')}`;
  const headers = {};
  if (bearer) headers.Authorization = `Bearer ${key}`;
  else url += `&api_key=${encodeURIComponent(key)}`;
  return httpJson(url, { headers });
}
const TMDB_IMG = 'https://image.tmdb.org/t/p/';

function tmdbPickLogo(images) {
  const logos = (images && images.logos) || [];
  const pref = ['pt', 'en', null];
  for (const l of pref) {
    const found = logos.filter((x) => (x.iso_639_1 || null) === l && !String(x.file_path).endsWith('.svg'));
    if (found.length) return TMDB_IMG + 'w500' + found[0].file_path;
  }
  return null;
}

async function tmdbSearch(key, lang, kind, title, year) {
  const isMovie = kind === 'movie';
  const q = encodeURIComponent(title);
  const yearParam = year ? (isMovie ? `&year=${year}` : `&first_air_date_year=${year}`) : '';
  let data = await tmdbFetch(key, `/search/${isMovie ? 'movie' : 'tv'}?query=${q}${yearParam}&include_adult=false`, lang);
  let results = (data && data.results) || [];
  if (!results.length && year) {
    data = await tmdbFetch(key, `/search/${isMovie ? 'movie' : 'tv'}?query=${q}&include_adult=false`, lang);
    results = (data && data.results) || [];
  }
  return results.map((r) => ({
    provider: 'tmdb',
    id: r.id,
    kind: isMovie ? 'movie' : 'tv',
    title: isMovie ? r.title : r.name,
    originalTitle: isMovie ? r.original_title : r.original_name,
    year: Number(String(isMovie ? r.release_date : r.first_air_date || '').slice(0, 4)) || null,
    poster: r.poster_path ? TMDB_IMG + 'w500' + r.poster_path : null,
    overview: r.overview || '',
    popularity: r.popularity || 0,
    raw: r,
  }));
}

async function tmdbDetails(key, lang, cand) {
  const isMovie = cand.kind === 'movie';
  const d = await tmdbFetch(key, `/${isMovie ? 'movie' : 'tv'}/${cand.id}?append_to_response=images,external_ids&include_image_language=pt,en,null`, lang);
  if (!d) return null;
  const genres = (d.genres || []).map((g) => g.name);
  const isAnime = (d.genres || []).some((g) => g.id === 16) && ((d.original_language === 'ja') || (d.origin_country || []).includes('JP'));
  let overview = d.overview;
  if (!overview && lang !== 'en-US') {
    const en = await tmdbFetch(key, `/${isMovie ? 'movie' : 'tv'}/${cand.id}`, 'en-US');
    if (en) overview = en.overview;
  }
  return {
    provider: 'tmdb',
    providerId: String(d.id),
    ids: { tmdb: d.id, imdb: d.imdb_id || (d.external_ids && d.external_ids.imdb_id) || null },
    title: isMovie ? d.title : d.name,
    originalTitle: isMovie ? d.original_title : d.original_name,
    year: Number(String(isMovie ? d.release_date : d.first_air_date || '').slice(0, 4)) || null,
    overview: overview || '',
    poster: d.poster_path ? TMDB_IMG + 'w780' + d.poster_path : null,
    backdrop: d.backdrop_path ? TMDB_IMG + 'original' + d.backdrop_path : null,
    logo: tmdbPickLogo(d.images),
    genres: genres.map(genrePt),
    runtime: isMovie ? d.runtime : ((d.episode_run_time || [])[0] || null),
    isAnime,
    seasonsInfo: isMovie ? null : (d.seasons || []).map((s) => ({ season: s.season_number, name: s.name, episodes: s.episode_count, poster: s.poster_path ? TMDB_IMG + 'w342' + s.poster_path : null })),
  };
}

// Provas do TMDB: nomes por país e temporadas com ano e número de episódios.
async function tmdbEvidence(key, lang, c) {
  const isMovie = c.kind === 'movie';
  const d = await tmdbFetch(key, `/${isMovie ? 'movie' : 'tv'}/${c.id}?append_to_response=alternative_titles,external_ids`, lang);
  if (!d) return c;
  const alt = (d.alternative_titles && (d.alternative_titles.results || d.alternative_titles.titles)) || [];
  return {
    ...c,
    imdbId: d.imdb_id || (d.external_ids && d.external_ids.imdb_id) || null,
    akas: [{ name: isMovie ? d.title : d.name, country: 'BR' }, ...alt.map((a) => ({ name: a.title, country: a.iso_3166_1 }))],
    seasons: isMovie ? null : (d.seasons || []).map((s) => ({ n: s.season_number, episodes: s.episode_count || null, year: yearOf(s.air_date) })),
  };
}

async function tmdbByImdb(key, lang, tt) {
  const d = await tmdbFetch(key, `/find/${tt}?external_source=imdb_id`, lang);
  if (!d) return null;
  if (d.tv_results && d.tv_results[0]) return { id: d.tv_results[0].id, kind: 'tv' };
  if (d.movie_results && d.movie_results[0]) return { id: d.movie_results[0].id, kind: 'movie' };
  return null;
}

async function tmdbEpisodes(key, lang, providerId, seasons) {
  const out = {};
  for (const sn of seasons) {
    const d = await tmdbFetch(key, `/tv/${providerId}/season/${sn}`, lang);
    if (!d || !d.episodes) continue;
    for (const e of d.episodes) {
      out[`${sn}x${e.episode_number}`] = {
        title: e.name || '',
        overview: e.overview || '',
        still: e.still_path ? TMDB_IMG + 'w400' + e.still_path : null,
        runtime: e.runtime || null,
        airDate: e.air_date || null,
      };
    }
  }
  return out;
}

// ---------- AniList ----------
const ANILIST_QUERY = `query ($search: String, $id: Int) {
  Page(perPage: 8) {
    media(search: $search, id: $id, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
      id format episodes seasonYear startDate { year }
      title { romaji english native userPreferred }
      synonyms
      description(asHtml: false)
      coverImage { extraLarge large color }
      bannerImage
      genres averageScore duration
      streamingEpisodes { title thumbnail }
    }
  }
}`;

async function anilistQuery(variables) {
  const d = await httpJson('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: ANILIST_QUERY, variables }),
  });
  return (d && d.data && d.data.Page && d.data.Page.media) || [];
}

function anilistToCandidate(m) {
  return {
    provider: 'anilist', id: m.id, kind: m.format === 'MOVIE' ? 'movie' : 'tv',
    title: m.title.english || m.title.romaji || m.title.userPreferred,
    originalTitle: m.title.native || m.title.romaji,
    akas: [m.title.romaji, m.title.english, m.title.userPreferred, ...(m.synonyms || [])].filter(Boolean).map((name) => ({ name, country: null })),
    // Cada temporada é uma página própria no AniList, então só vale para arquivos da temporada 1.
    seasons: m.format === 'MOVIE' ? null : [{ n: 1, episodes: m.episodes || null, year: m.seasonYear || (m.startDate && m.startDate.year) || null }],
    isAnime: true,
    year: m.seasonYear || (m.startDate && m.startDate.year) || null,
    poster: m.coverImage && (m.coverImage.extraLarge || m.coverImage.large),
    overview: stripHtml(m.description),
    raw: m,
  };
}

async function anilistSearch(title) {
  const media = await anilistQuery({ search: title });
  return media.map(anilistToCandidate);
}

function anilistDetails(cand) {
  const m = cand.raw;
  const eps = {};
  (m.streamingEpisodes || []).forEach((se, idx) => {
    const mm = String(se.title || '').match(/(?:Episode|Ep\.?|Epis[oó]dio)\s*(\d+)\s*[-–:]?\s*(.*)$/i);
    const n = mm ? Number(mm[1]) : idx + 1;
    eps[`1x${n}`] = { title: mm ? mm[2] : (se.title || ''), overview: '', still: se.thumbnail || null };
  });
  return {
    provider: 'anilist',
    providerId: String(m.id),
    ids: { anilist: m.id },
    title: m.title.english || m.title.romaji,
    originalTitle: m.title.native || m.title.romaji,
    year: cand.year,
    overview: stripHtml(m.description),
    poster: m.coverImage && (m.coverImage.extraLarge || m.coverImage.large),
    backdrop: m.bannerImage || null,
    logo: null,
    genres: (m.genres || []).map(genrePt),
    runtime: m.duration || null,
    isAnime: true,
    color: m.coverImage && m.coverImage.color,
    episodesMeta: eps,
    totalEpisodes: m.episodes || null,
  };
}

// ---------- TVmaze ----------
async function tvmazeSearch(title) {
  const d = await httpJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(title)}`);
  return (d || []).map((r) => ({
    provider: 'tvmaze', id: r.show.id, kind: 'tv',
    title: r.show.name,
    year: Number(String(r.show.premiered || '').slice(0, 4)) || null,
    poster: r.show.image ? (r.show.image.original || r.show.image.medium) : null,
    overview: stripHtml(r.show.summary),
    raw: r.show,
  }));
}

// Provas do TVmaze: nomes por país, temporadas e código do IMDb.
async function tvmazeEvidence(c) {
  const s = await httpJson(`https://api.tvmaze.com/shows/${c.id}?embed[]=akas&embed[]=seasons`);
  if (!s) return c;
  const emb = s._embedded || {};
  return {
    ...c, raw: s,
    imdbId: (s.externals && s.externals.imdb) || null,
    akas: (emb.akas || []).map((a) => ({ name: a.name, country: a.country ? a.country.code : null })),
    seasons: (emb.seasons || []).map((x) => ({ n: x.number, episodes: x.episodeOrder || null, year: yearOf(x.premiereDate) })),
    isAnime: (s.genres || []).includes('Anime'),
  };
}

async function tvmazeByImdb(tt) {
  const s = await httpJson(`https://api.tvmaze.com/lookup/shows?imdb=${tt}`);
  return s ? { provider: 'tvmaze', id: s.id, kind: 'tv', title: s.name, year: yearOf(s.premiered), poster: s.image ? (s.image.original || s.image.medium) : null, overview: stripHtml(s.summary), raw: s } : null;
}

async function tvmazeDetails(cand) {
  const s = cand.raw;
  const br = (cand.akas || []).find((a) => a.country === 'BR');
  let backdrop = null, logo = null;
  try {
    const imgs = await httpJson(`https://api.tvmaze.com/shows/${s.id}/images`);
    const pick = (type) => {
      const list = (imgs || []).filter((i) => i.type === type);
      const main = list.find((i) => i.main) || list[0];
      if (!main) return null;
      const r = main.resolutions || {};
      return (r.original && r.original.url) || (r.medium && r.medium.url) || null;
    };
    backdrop = pick('background') || pick('banner');
    logo = null; // "typography" do TVmaze nem sempre tem fundo transparente
  } catch (_) { /* opcional */ }
  const eps = {};
  try {
    const list = await httpJson(`https://api.tvmaze.com/shows/${s.id}/episodes?specials=1`);
    for (const e of list || []) {
      const num = e.number == null ? null : e.number;
      if (num == null) continue;
      eps[`${e.season}x${num}`] = {
        title: e.name || '',
        overview: stripHtml(e.summary),
        still: e.image ? (e.image.original || e.image.medium) : null,
        runtime: e.runtime || null,
        airDate: e.airdate || null,
      };
    }
  } catch (_) { /* opcional */ }
  const genres = s.genres || [];
  const isAnime = genres.includes('Anime') || (s.language === 'Japanese' && genres.includes('Anime'));
  return {
    provider: 'tvmaze',
    providerId: String(s.id),
    ids: { tvmaze: s.id, imdb: (s.externals && s.externals.imdb) || null },
    title: br ? br.name : s.name,
    originalTitle: s.name,
    year: cand.year,
    overview: stripHtml(s.summary),
    poster: s.image ? (s.image.original || s.image.medium) : null,
    backdrop,
    logo,
    genres: genres.map(genrePt),
    runtime: s.runtime || s.averageRuntime || null,
    isAnime,
    episodesMeta: eps,
  };
}

// ---------- Wikipédia + Wikidata (filmes: nome no Brasil, ano, código do IMDb e resumo) ----------
const WD_FILM = new Set(['Q11424', 'Q24862', 'Q24869', 'Q202866', 'Q506240', 'Q20650540', 'Q229390', 'Q93204', 'Q29168811', 'Q18011172', 'Q52207399', 'Q17013749']);
const wdVals = (e, p) => ((e.claims && e.claims[p]) || []).map((c) => c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value).filter(Boolean);

function wikidataCandidate(e, page, lang) {
  const tt = wdVals(e, 'P345').find((v) => /^tt\d+$/.test(v));
  const types = wdVals(e, 'P31').map((v) => v.id);
  if (!tt || !types.some((t) => WD_FILM.has(t))) return null;
  const years = [...new Set(wdVals(e, 'P577').map((v) => Number(String(v.time).slice(1, 5))).filter(Boolean))].sort();
  const lab = (l) => e.labels && e.labels[l] && e.labels[l].value;
  const akas = [];
  if (lab('pt-br')) akas.push({ name: lab('pt-br'), country: 'BR' });
  if (lab('pt')) akas.push({ name: lab('pt'), country: 'PT' });
  for (const l of ['pt-br', 'pt', 'en']) for (const a of (e.aliases && e.aliases[l]) || []) akas.push({ name: a.value, country: l === 'pt-br' ? 'BR' : null });
  if (page) akas.push({ name: page.title.replace(/\s*\([^)]*\)$/, ''), country: lang === 'pt' ? 'BR' : null });
  return {
    provider: 'wikidata', id: e.id, kind: 'movie', imdbId: tt,
    title: lab('pt-br') || lab('pt') || (page && page.title.replace(/\s*\([^)]*\)$/, '')) || lab('en'), originalTitle: lab('en') || null,
    akas, year: years[0] || null, years,
    poster: page && page.original ? page.original.source : null,
    overview: page ? (page.extract || '') : '', overviewLang: lang, isAnime: types.some((t) => t === 'Q20650540'),
  };
}

const WD_ENT = 'https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims|labels|aliases|sitelinks&sitefilter=ptwiki|enwiki&languages=pt-br|pt|en&ids=';

async function wikiSearch(lang, title, year) {
  const q = encodeURIComponent(`${title} ${lang === 'en' ? 'film' : 'filme'} ${year || ''}`.trim());
  const d = await httpJson(`https://${lang}.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrlimit=6&gsrsearch=${q}&prop=pageprops|extracts|pageimages&ppprop=wikibase_item&exintro=1&explaintext=1&exlimit=6&piprop=original&pilicense=any`);
  const pages = Object.values((d && d.query && d.query.pages) || {}).filter((p) => p.pageprops && p.pageprops.wikibase_item);
  if (!pages.length) return [];
  const w = await httpJson(WD_ENT + pages.map((p) => p.pageprops.wikibase_item).join('|'));
  return pages.map((p) => { const e = w && w.entities && w.entities[p.pageprops.wikibase_item]; return e ? wikidataCandidate(e, p, lang) : null; }).filter(Boolean);
}

async function wikidataById(id) {
  const w = await httpJson(WD_ENT + id);
  const e = w && w.entities && w.entities[id];
  if (!e) return null;
  let page = null, lang = 'pt';
  for (const l of ['pt', 'en']) {
    const link = e.sitelinks && e.sitelinks[l + 'wiki'];
    if (!link) continue;
    const d = await httpJson(`https://${l}.wikipedia.org/w/api.php?action=query&format=json&titles=${encodeURIComponent(link.title)}&prop=extracts|pageimages&exintro=1&explaintext=1&piprop=original&pilicense=any`);
    const p = Object.values((d && d.query && d.query.pages) || {})[0];
    if (!p) continue;
    if (!page) { page = p; lang = l; } else if (!page.original && p.original) page.original = p.original;
    if (page.original && page.extract) break;
  }
  return wikidataCandidate(e, page, lang);
}

async function wikidataByImdb(tt) {
  const r = await httpJson(`https://www.wikidata.org/w/api.php?action=query&list=search&format=json&srlimit=1&srsearch=haswbstatement:P345=${tt}`);
  const hit = r && r.query && r.query.search && r.query.search[0];
  return hit ? wikidataById(hit.title) : null;
}

function wikidataDetails(c) {
  return {
    provider: 'wikidata', providerId: c.id, ids: { wikidata: c.id, imdb: c.imdbId },
    title: c.title, originalTitle: c.originalTitle, year: c.year,
    overview: c.overview, poster: c.poster, backdrop: null, logo: null, genres: [], runtime: null, isAnime: !!c.isAnime,
  };
}

// ---------- tradução dos textos que só existem em inglês ----------
const trCache = new Map();
let trBlockedUntil = 0; // o tradutor recusou: espera 6 horas em vez de insistir
async function translate(text, to) {
  if (!text) return text;
  const k = to + '|' + text;
  if (trCache.has(k)) return trCache.get(k);
  if (Date.now() < trBlockedUntil) return text;
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${to}&dt=t&q=${encodeURIComponent(text.slice(0, 4500))}`;
    const d = await httpJson(url);
    const out = ((d && d[0]) || []).map((x) => x && x[0]).filter(Boolean).join('') || text;
    trCache.set(k, out);
    return out;
  } catch (e) {
    if (e.status) trBlockedUntil = Date.now() + 6 * 3600e3;
    return text;
  }
}
const translatePt = (t) => translate(t, 'pt-BR');

// ---------- Orquestração ----------
const SOURCE_NAME = { 'api.tvmaze.com': 'TVmaze', 'graphql.anilist.co': 'AniList', 'api.themoviedb.org': 'TMDB', 'pt.wikipedia.org': 'Wikipédia', 'en.wikipedia.org': 'Wikipédia', 'www.wikidata.org': 'Wikidata' };
const isNet = (e) => !e.status && /fetch|network|timeout|abort|ENOTFOUND|ECONN/i.test(String(e && (e.message || e)));

function publicCandidate(c, ev) {
  return {
    provider: c.provider, id: c.id, kind: c.kind, title: c.title, originalTitle: c.originalTitle || null, year: c.year, poster: c.poster,
    overview: (c.overview || '').slice(0, 300), imdbId: c.imdbId || null,
    pros: ev ? ev.pros : [], cons: ev ? ev.cons : [], score: ev ? ev.score : 0,
  };
}

class MetadataService {
  constructor(getSettings) {
    this.getSettings = getSettings;
    this.issues = new Map(); // fonte -> motivo da última falha
  }

  _tmdb() {
    const s = this.getSettings();
    const key = (s.metadata && s.metadata.tmdbKey || '').trim();
    return key ? { key, lang: (s.metadata && s.metadata.language) || 'pt-BR' } : null;
  }

  hasTmdb() { return !!this._tmdb(); }

  // Testa a chave antes de salvar (assim um erro de digitação aparece na hora).
  async testTmdb(key) {
    try { return !!(await tmdbFetch(String(key).trim(), '/configuration', 'pt-BR')); } catch (e) {
      if (e.status === 401) return false;
      throw e;
    }
  }

  // Executa uma consulta sem derrubar as outras, mas guardando a falha para mostrar na tela.
  async _try(fn, errors, fallback) {
    try {
      const r = await fn();
      return r;
    } catch (e) {
      const name = SOURCE_NAME[e.host] || null;
      if (name) this.issues.set(name, e.status === 401 ? 'chave inválida' : e.status === 403 ? 'bloqueou o acesso' : e.status === 429 ? 'muitos pedidos, tente mais tarde' : `erro ${e.status}`);
      if (errors) errors.push(e);
      return fallback;
    }
  }

  async _collect(title, { kind, year, animeHint }, errors, seen) {
    const tmdb = this._tmdb();
    const jobs = [];
    const add = (list, evidence) => Promise.all(list.filter((c) => { const k = c.provider + c.id; if (seen.has(k)) return false; seen.add(k); return true; })
      .map((c) => (evidence ? this._try(() => evidence(c), errors, c) : c)));
    if (tmdb) {
      jobs.push(this._try(async () => add((await tmdbSearch(tmdb.key, tmdb.lang, kind, title)).slice(0, 6), (c) => tmdbEvidence(tmdb.key, tmdb.lang, c)), errors, []));
      if (kind === 'movie' && year) jobs.push(this._try(async () => add((await tmdbSearch(tmdb.key, tmdb.lang, kind, title, year)).slice(0, 4), (c) => tmdbEvidence(tmdb.key, tmdb.lang, c)), errors, []));
    }
    if (kind === 'tv') jobs.push(this._try(async () => add((await tvmazeSearch(title)).slice(0, 5), tvmazeEvidence), errors, []));
    if (kind === 'movie' && !tmdb) {
      jobs.push(this._try(async () => {
        const pt = await wikiSearch('pt', title, year);
        const l = pt.length ? pt : await wikiSearch('en', title, year);
        return add(l);
      }, errors, []));
    }
    if (animeHint || kind === 'tv') {
      jobs.push(this._try(async () => add((await anilistSearch(title)).filter((c) => (kind === 'movie') === (c.kind === 'movie')).slice(0, 5)), errors, []));
    }
    return (await Promise.all(jobs)).flat();
  }

  /**
   * Identifica uma mídia reunindo provas de todas as fontes.
   * q: { title, folderTitle, year, kind, animeHint, seasons: { n: { max, count, year } }, absolute }
   * Retorna { status: 'ok', meta, episodes, evidence } | { status: 'doubt', candidates } | { status: 'none' }
   */
  async identify(q) {
    const errors = [];
    const seen = new Set();
    const query = { titles: [{ t: q.title, src: 'file' }], year: q.year || null, seasons: q.seasons || {}, kind: q.kind, absolute: !!q.absolute };
    let cands = await this._collect(q.title, q, errors, seen);
    let r = decide(query, cands);
    const more = async (t, src) => {
      if (r.status === 'ok' || !t || query.titles.some((x) => strictTitle(x.t) === strictTitle(t))) return;
      query.titles.push({ t, src });
      cands = cands.concat(await this._collect(t, q, errors, seen));
      r = decide(query, cands);
    };
    // "A Origem" também pode estar cadastrada como "Origem".
    if (/^(the|a|an|o|os|as)\s+\S/i.test(q.title)) {
      const bare = q.title.replace(/^(the|a|an|o|os|as)\s+/i, '');
      if (r.status !== 'ok') { cands = cands.concat(await this._collect(bare, q, errors, seen)); r = decide(query, cands); }
    }
    if (q.folderTitle && folderIsRelated(q.title, q.folderTitle)) await more(q.folderTitle, 'folder');
    // Nome em português sem registro nas fontes: procura pela tradução (exige outra prova junto).
    if (r.status !== 'ok') {
      const en = await translate(q.title, 'en');
      if (en && strictTitle(en) !== strictTitle(q.title)) await more(en, 'translated');
    }
    if (r.status === 'ok') {
      const full = await this._details(r.best, q, errors);
      if (full) return { status: 'ok', ...full, evidence: r.best.ev.pros };
    }
    if (errors.length && !cands.length && errors.every(isNet)) throw Object.assign(new Error('offline'), { offline: true });
    if (r.works.length) {
      return { status: 'doubt', candidates: r.works.slice(0, 6).map((w) => publicCandidate(w.cand, w.ev)) };
    }
    if (errors.length && !cands.length) throw errors[0];
    return { status: 'none' };
  }

  // Monta as informações finais a partir da obra escolhida.
  async _details(work, q, errors) {
    const members = work.members.filter((m) => !m.ev.veto).map((m) => m.cand);
    const by = (p) => members.find((c) => c.provider === p);
    const imdbId = (members.find((c) => c.imdbId) || {}).imdbId || null;
    const tmdb = this._tmdb();
    let tm = by('tmdb');
    if (tmdb && !tm && imdbId) tm = await this._try(() => tmdbByImdb(tmdb.key, tmdb.lang, imdbId), errors, null);
    let out = null;
    if (tmdb && tm) out = await this._try(() => this._load('tmdb', tm, q), errors, null);
    if (!out && by('anilist') && (q.animeHint || !by('tvmaze'))) out = await this._load('anilist', by('anilist'), q);
    if (!out && by('tvmaze')) out = await this._try(() => this._load('tvmaze', by('tvmaze'), q), errors, null);
    if (!out && by('wikidata')) out = await this._load('wikidata', by('wikidata'), q);
    if (!out) return null;
    const ids = {};
    for (const m of members) ids[m.provider] = m.id;
    out.meta.ids = { ...ids, ...out.meta.ids, imdb: (out.meta.ids && out.meta.ids.imdb) || imdbId };
    // Nome em português confirmado pela tradução: mantém o do arquivo, que é o que a pessoa conhece.
    const hit = work.ev.hit;
    if (hit && (hit.src === 'translated' || (hit.src === 'folder' && strictTitle(hit.q) !== strictTitle(q.title))) && !members.some((c) => (c.akas || []).some((a) => a.country === 'BR')) && out.meta.provider !== 'tmdb') {
      out.meta.originalTitle = out.meta.originalTitle || out.meta.title;
      out.meta.title = q.title;
    }
    return out;
  }

  async _load(provider, c, q = {}) {
    let meta, episodes = {};
    const owned = q.seasons ? Object.keys(q.seasons).map(Number) : [1];
    if (provider === 'tmdb') {
      const t = this._tmdb();
      meta = await tmdbDetails(t.key, t.lang, c);
      if (!meta) return null;
      if (c.kind !== 'movie') episodes = await this._try(() => tmdbEpisodes(t.key, t.lang, meta.providerId, owned), null, {});
    } else if (provider === 'anilist') {
      meta = anilistDetails(c);
      episodes = meta.episodesMeta || {};
      // Cada temporada tem página própria: os episódios valem para a temporada do arquivo (ex.: "S00").
      if (owned.length === 1 && owned[0] !== 1) episodes = Object.fromEntries(Object.entries(episodes).map(([k, v]) => [k.replace(/^1x/, owned[0] + 'x'), v]));
      await this._linkAnime(meta, c);
    } else if (provider === 'tvmaze') {
      meta = await tvmazeDetails(c);
      episodes = meta.episodesMeta || {};
    } else if (provider === 'wikidata') {
      meta = wikidataDetails(c);
      if (c.overviewLang === 'pt') meta.overviewPt = true;
    }
    delete meta.episodesMeta;
    if (provider !== 'tmdb') await this._translateTexts(meta);
    return { meta, episodes };
  }

  // O AniList não informa o código do IMDb. Liga pela série no TVmaze, só com nome idêntico.
  async _linkAnime(meta, c) {
    const base = (t) => String(t || '').replace(/\s*[:\-–]?\s*(?:season|part|cour)\s*\d+.*$/i, '').replace(/\s+(?:II|III|IV|V|VI|\d)\b(?=\s*(?:[:\-–]|$))/, '').trim();
    const names = [...new Set([c.title, ...(c.akas || []).map((a) => a.name)].map(base).filter((n) => n && /[a-z]/i.test(n)))].slice(0, 2);
    for (const n of names) {
      const list = await this._try(() => tvmazeSearch(n), null, []);
      for (const s of list.slice(0, 2)) {
        const full = await this._try(() => tvmazeEvidence(s), null, null);
        if (!full || !full.imdbId || !full.isAnime) continue;
        if (c.year && full.year && full.year > c.year) continue;
        const same = [full.title, ...full.akas.map((a) => a.name)].some((t) => names.some((x) => strictTitle(x) === strictTitle(t)));
        if (!same) continue;
        meta.ids.imdb = full.imdbId;
        meta.ids.tvmaze = full.id;
        const br = full.akas.find((a) => a.country === 'BR');
        if (br) meta.brTitle = br.name;
        return;
      }
    }
  }

  // Só a sinopse principal: traduzir dezenas de episódios faria o tradutor gratuito recusar os pedidos.
  async _translateTexts(meta) {
    const lang = this.getSettings().metadata.language || 'pt-BR';
    if (!/^pt/i.test(lang) || !meta.overview || meta.overviewPt) return;
    const pt = await translatePt(meta.overview);
    if (pt !== meta.overview) { meta.overview = pt; meta.translated = true; } else meta.needsTranslation = true;
  }

  // Tenta de novo a tradução que ficou pendente. Devolve true se mudou.
  async retryTranslation(meta) {
    if (!meta || !meta.needsTranslation || Date.now() < trBlockedUntil) return false;
    delete meta.needsTranslation;
    await this._translateTexts(meta);
    return !!meta.translated;
  }

  // Busca manual (tela "Corrigir identificação"). Aceita também o link ou código do IMDb.
  async searchCandidates(text, kind, item) {
    const tt = (String(text).match(/tt\d{6,}/) || [])[0];
    if (tt) return this._byImdb(tt);
    const errors = [];
    const q = { title: text, kind, year: null, animeHint: true };
    const seen = new Set();
    let list = await this._collect(text, q, errors, seen);
    const translated = list.length < 3 ? await translate(text, 'en') : null;
    if (translated && strictTitle(translated) !== strictTitle(text)) list = list.concat(await this._collect(translated, q, errors, seen));
    if (!list.length && errors.length) throw new Error('As fontes não responderam: ' + [...this.issues].map(([k, v]) => `${k} (${v})`).join(', '));
    const query = { titles: [{ t: text, src: 'file' }], year: (item && item.year) || null, seasons: (item && item.seasons) || {}, kind, absolute: !!(item && item.absolute) };
    if (translated) query.titles.push({ t: translated, src: 'translated' });
    return decideAll(query, list);
  }

  async _byImdb(tt) {
    const out = [];
    const tmdb = this._tmdb();
    if (tmdb) {
      const f = await this._try(() => tmdbByImdb(tmdb.key, tmdb.lang, tt), null, null);
      const d = f && await this._try(() => tmdbDetails(tmdb.key, tmdb.lang, f), null, null);
      if (d) out.push({ provider: 'tmdb', id: f.id, kind: f.kind, title: d.title, originalTitle: d.originalTitle, year: d.year, poster: d.poster, overview: d.overview, imdbId: tt });
    }
    if (!out.length) {
      const s = await this._try(() => tvmazeByImdb(tt), null, null);
      if (s) out.push({ ...s, imdbId: tt });
    }
    if (!out.length) {
      const w = await this._try(() => wikidataByImdb(tt), null, null);
      if (w) out.push(w);
    }
    return out.map((c) => publicCandidate(c, { pros: [`Código ${tt} do IMDb`], cons: [], score: 1 }));
  }

  // Aplica uma escolha manual (provider + id).
  async fetchById(provider, id, kind, q = {}) {
    if (provider === 'imdb') { // escolhas feitas nas versões antigas
      const c = (await this._byImdb(String(id)))[0];
      return c ? this.fetchById(c.provider, c.id, c.kind, q) : null;
    }
    if (provider === 'tmdb') {
      if (!this._tmdb()) throw new Error('Chave do TMDB não configurada.');
      return this._load('tmdb', { id, kind }, q);
    }
    let c = null;
    if (provider === 'anilist') { const m = await anilistQuery({ id: Number(id) }); c = m[0] ? anilistToCandidate(m[0]) : null; }
    if (provider === 'tvmaze') c = await tvmazeEvidence({ provider, id, kind: 'tv' });
    if (provider === 'tvmaze' && c && !c.raw) c = null;
    if (provider === 'wikidata') c = await wikidataById(id);
    if (!c) return null;
    if (provider === 'tvmaze') c.year = yearOf(c.raw.premiered);
    // Com a chave do TMDB, usa os textos e imagens em português da mesma obra (ligada pelo código do IMDb).
    if (this._tmdb() && c.imdbId) {
      const t = this._tmdb();
      const f = await this._try(() => tmdbByImdb(t.key, t.lang, c.imdbId), null, null);
      const r = f && await this._try(() => this._load('tmdb', f, q), null, null);
      if (r) { r.meta.ids = { ...r.meta.ids, [provider]: c.id, imdb: r.meta.ids.imdb || c.imdbId }; return r; }
    }
    return this._load(provider, c, q);
  }
}

// Ordena os resultados da busca manual com as provas de cada um (sem esconder os improváveis).
function decideAll(query, list) {
  return list.map((c) => ({ c, ev: evaluate(query, c) }))
    .sort((a, b) => (a.ev.veto - b.ev.veto) || b.ev.score - a.ev.score)
    .slice(0, 18).map(({ c, ev }) => publicCandidate(c, ev));
}

module.exports = { MetadataService, stripHtml, httpJson, genrePt };
