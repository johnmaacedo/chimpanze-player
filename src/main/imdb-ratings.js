'use strict';
// Notas do IMDb a partir do arquivo oficial liberado para uso pessoal e não comercial:
// https://developer.imdb.com/non-commercial-datasets/
// O arquivo (≈9 MB) é baixado no computador do usuário e renovado uma vez por dia.
// A nota é sempre lida pelo código do título (tt…), nunca pelo nome.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const URL_RATINGS = 'https://datasets.imdbws.com/title.ratings.tsv.gz';
const MAX_AGE = 24 * 3600e3;

class ImdbRatings {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'title.ratings.tsv.gz');
    this.info = path.join(dir, 'title.ratings.json');
    this.lastError = null;
    this._dl = null;
  }

  meta() { try { return JSON.parse(fs.readFileSync(this.info, 'utf8')); } catch (_) { return {}; } }

  // Data do arquivo publicado pelo IMDb (não a do download).
  date() { return this.meta().published || null; }

  async ensure(force = false) {
    const m = this.meta();
    const have = fs.existsSync(this.file);
    if (have && !force && Date.now() - (m.checkedAt || 0) < MAX_AGE) return true;
    if (!this._dl) this._dl = this._download(m, have).finally(() => { this._dl = null; });
    try { await this._dl; this.lastError = null; } catch (e) { this.lastError = e.message; }
    return fs.existsSync(this.file);
  }

  async _download(m, have) {
    fs.mkdirSync(this.dir, { recursive: true });
    const headers = have && m.etag ? { 'If-None-Match': m.etag } : {};
    const res = await fetch(URL_RATINGS, { headers, signal: AbortSignal.timeout(120000) });
    if (res.status === 304) { fs.writeFileSync(this.info, JSON.stringify({ ...m, checkedAt: Date.now() })); return; }
    if (!res.ok) throw new Error(`HTTP ${res.status} no arquivo de notas do IMDb`);
    const buf = Buffer.from(await res.arrayBuffer());
    // Confere se veio inteiro e no formato esperado antes de trocar o arquivo bom.
    const head = await new Promise((ok, no) => zlib.gunzip(buf, (e, out) => (e ? no(new Error('Arquivo de notas do IMDb veio incompleto')) : ok(out.subarray(0, 64).toString('utf8')))));
    if (!/^tconst\taverageRating\tnumVotes/.test(head)) throw new Error('O arquivo de notas do IMDb mudou de formato');
    fs.writeFileSync(this.file + '.tmp', buf);
    fs.renameSync(this.file + '.tmp', this.file);
    const lm = Date.parse(res.headers.get('last-modified') || '');
    fs.writeFileSync(this.info, JSON.stringify({ etag: res.headers.get('etag') || '', published: Number.isFinite(lm) ? lm : Date.now(), checkedAt: Date.now() }));
  }

  // Lê só os códigos pedidos. Devolve Map(tt → { rating, votes }).
  async lookup(ids) {
    const want = new Set([...ids].filter((i) => /^tt\d+$/.test(i)));
    const out = new Map();
    if (!want.size || !(await this.ensure())) return out;
    await new Promise((resolve, reject) => {
      const src = fs.createReadStream(this.file).on('error', reject);
      const gz = zlib.createGunzip().on('error', reject);
      let rest = '';
      gz.on('data', (chunk) => {
        const lines = (rest + chunk.toString('latin1')).split('\n');
        rest = lines.pop();
        for (const l of lines) {
          const t = l.indexOf('\t');
          if (!want.has(l.slice(0, t))) continue;
          const [id, r, v] = l.trim().split('\t');
          out.set(id, { rating: Number(r), votes: Number(v) });
        }
      });
      gz.on('end', resolve);
      src.pipe(gz);
    });
    return out;
  }
}

module.exports = { ImdbRatings, URL_RATINGS };
