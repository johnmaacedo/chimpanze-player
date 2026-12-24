'use strict';
// Casos que já deram errado (ou poderiam dar) na identificação. Roda sem internet: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { decide, evaluate, folderIsRelated, compareTitles } = require('../src/main/match');
const { parseMediaName } = require('../src/main/parser');

const tv = (id, title, year, seasons, akas = [], extra = {}) => ({ provider: 'tvmaze', id, kind: 'tv', title, year, akas, seasons: seasons && seasons.map(([n, episodes, y]) => ({ n, episodes, year: y })), ...extra });
const q = (title, extra = {}) => ({ titles: [{ t: title, src: 'file' }, ...(extra.more || [])], year: null, seasons: {}, kind: 'tv', ...extra });
const FROM = tv(54723, 'FROM', 2022, [[1, 10, 2022], [2, 10, 2023], [3, 10, 2024]], [{ name: 'Origem', country: 'BR' }]);
const ORIGIN = tv(32920, 'Origin', 2018, [[1, 10, 2018]]);

test('Origem T2 (2023) é FROM, não Origin (2018)', () => {
  const r = decide(q('Origem', { seasons: { 2: { max: 10, year: 2023 } } }), [ORIGIN, FROM]);
  assert.equal(r.status, 'ok');
  assert.equal(r.best.cand.id, 54723);
});
test('Origin é vetada por não ter temporada 2', () => {
  assert.equal(evaluate(q('Origem', { seasons: { 2: { max: 10 } } }), ORIGIN).veto, true);
});
test('sem FROM na lista, Origem não vira Origin', () => {
  assert.notEqual(decide(q('Origem', { seasons: { 2: { max: 10 } } }), [ORIGIN]).status, 'ok');
  assert.notEqual(decide(q('Origem', { seasons: { 1: { max: 10 } } }), [ORIGIN]).status, 'ok');
});
test('A Origem (filme) não se confunde com Origem', () => {
  assert.equal(compareTitles('A Origem', 'A Origem'), 1);
  assert.ok(compareTitles('A Origem', 'Origem') < 1);
});
test('duas séries com o mesmo nome e sem ano: pergunta', () => {
  const r = decide(q('Brothers', { seasons: { 1: { max: 4 } } }), [tv(1, 'Brothers', 2026, [[1, 8, 2026]]), tv(2, 'Brothers', 2009, [[1, 13, 2009]])]);
  assert.equal(r.status, 'doubt');
  assert.equal(r.works.length, 2);
});
test('o ano resolve o empate', () => {
  const r = decide(q('Brothers', { year: 2026, seasons: { 1: { max: 4 } } }), [tv(2, 'Brothers', 2009, [[1, 13, 2009]]), tv(1, 'Brothers', 2026, [[1, 8, 2026]])]);
  assert.equal(r.status, 'ok');
  assert.equal(r.best.cand.id, 1);
});
test('mais episódios que a temporada tem derruba o candidato', () => {
  const r = decide(q('Dark', { seasons: { 1: { max: 22 } } }), [tv(1, 'Dark', 2017, [[1, 10, 2017]])]);
  assert.notEqual(r.status, 'ok');
});
test('Vox Machina em português, com a pasta em inglês', () => {
  const r = decide(q('A Lenda de Vox Machina', { more: [{ t: 'Vox Machina', src: 'folder' }], seasons: { 4: { max: 6 } } }), [tv(44885, 'The Legend of Vox Machina', 2022, [[1, 12, 2022], [4, 12, 2026]])]);
  assert.equal(r.status, 'ok');
});
test('pasta de outra série não serve de pista', () => {
  assert.equal(folderIsRelated('Mushoku Tensei III - Isekai Ittara Honki Dasu', 'Vox Machina'), false);
  assert.equal(folderIsRelated('A Lenda de Vox Machina', 'Vox Machina'), true);
});
test('nome em outro alfabeto não casa por sobra de letras', () => {
  assert.equal(compareTitles('Vox Machina', 'Легенда о Vox Machina'), 0);
});
test('nomes de arquivo: ano da série e da temporada', () => {
  const a = parseMediaName('Pantheon (2022) - S01E01 - Pantheon (1080p).mkv', ['Pantheon (2022) Season 1 S01']);
  assert.deepEqual([a.title, a.year, a.season, a.episode], ['Pantheon', 2022, 1, 1]);
  const b = parseMediaName('Origem S02E01 WEB-DL 1080p x264.mkv', ['Origem S02 2023 WEB-DL 1080p']);
  assert.deepEqual([b.title, b.year, b.seasonYear], ['Origem', null, 2023]);
  const c = parseMediaName('Blade Runner 2049 (2017).mkv', []);
  assert.deepEqual([c.title, c.year], ['Blade Runner 2049', 2017]);
});
