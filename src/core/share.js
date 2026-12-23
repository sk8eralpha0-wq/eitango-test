// 生徒に配るリンク。条件（教材・範囲・向き・問題数・テスト番号）を # のうしろの文字だけで表す。
// 端末にもサーバーにも保存しない（# より後ろはサーバーに送られない）。
import { DATASET_IDS, ALL_GRADES, ALL_LEVELS } from './datasets.js';
import { defaultScope, numberBounds, sortedUnique } from './range.js';
import { DEFAULT_TEST_NUMBER, normalizeTestNumber } from './quiz.js';

export const PUBLIC_URL = 'https://sk8eralpha0-wq.github.io/eitango-test/';

/** [1,2,3,5] → "1-3,5" */
export function packIds(ids) {
  const runs = [];
  for (const id of sortedUnique(ids)) {
    const last = runs.at(-1);
    if (last && last[1] === id - 1) last[1] = id; else runs.push([id, id]);
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',');
}

const isRanges = (text) => /^\d{1,4}(-\d{1,4})?(,\d{1,4}(-\d{1,4})?)*$/.test(text ?? '');
/** "1-3,5" のうち、allowed にある番号だけを返す。 */
export function unpackIds(text, allowed) {
  if (!isRanges(text)) return [];
  const runs = text.split(',').map((part) => { const [a, b = a] = part.split('-').map(Number); return [a, b]; });
  return allowed.filter((id) => runs.some(([a, b]) => id >= a && id <= b));
}

/** 条件 → "d=base&s=1-3&…"（# は付けない）。 */
export function encodeShare({ scope, direction, requested, testNumber, pronunciation }) {
  const q = [`d=${scope.dataset}`];
  q.push(scope.rangeMode === 'section' ? `s=${packIds(scope.sections)}` : `n=${numberBounds(scope).join('-')}`);
  if (scope.dataset === 'integrated') {
    if (scope.levels.length < ALL_LEVELS.length) q.push(`lv=${packIds(scope.levels)}`);
    if (scope.grades.length < ALL_GRADES.length) q.push(`gr=${packIds(scope.grades)}`);
  }
  q.push(`dir=${direction}`, `q=${requested}`);
  if (normalizeTestNumber(testNumber) !== DEFAULT_TEST_NUMBER) q.push(`t=${normalizeTestNumber(testNumber)}`);
  if (pronunciation) q.push('p=1');
  return q.join('&');
}

/** リンクの # 部分が指す教材ID。配布リンクでなければ null、教材が正しくなければ例外。 */
export function sharedDataset(hash) {
  const id = new URLSearchParams(String(hash).replace(/^#/, '')).get('d');
  if (id === null) return null;
  if (!DATASET_IDS.includes(id)) throw new Error('リンクの教材が見つかりません。');
  return id;
}

/** リンクの # 部分と教材の語から条件を戻す。使えない範囲なら例外。 */
export function decodeShare(hash, words) {
  const q = new URLSearchParams(String(hash).replace(/^#/, ''));
  const scope = defaultScope(sharedDataset(hash), words);
  if (q.has('n')) {
    const max = words.at(-1).no;
    const m = /^(\d{1,4})-(\d{1,4})$/.exec(q.get('n'));
    if (!m || Number(m[1]) < 1 || Number(m[1]) > max) throw new Error('リンクの範囲が正しくありません。');
    Object.assign(scope, { rangeMode: 'number', startNo: Number(m[1]), endNo: Math.min(max, Math.max(1, Number(m[2]))) });
  } else {
    scope.sections = unpackIds(q.get('s'), sortedUnique(words.map((w) => w.section)));
    if (!scope.sections.length) throw new Error('リンクの範囲が正しくありません。');
  }
  if (q.has('lv')) scope.levels = unpackIds(q.get('lv'), ALL_LEVELS);
  if (q.has('gr')) scope.grades = unpackIds(q.get('gr'), ALL_GRADES);
  const n = Number(q.get('q'));
  return {
    scope,
    direction: q.get('dir') === 'ja-en' ? 'ja-en' : 'en-ja',
    requested: q.get('q') === 'all' ? 'all' : Number.isInteger(n) && n > 0 ? n : 10,
    testNumber: normalizeTestNumber(q.get('t')),
    pronunciation: q.get('p') === '1',
  };
}

/** 配るリンクの土台。手元のサーバーで開いているときは、生徒が開ける公開ページにする。 */
export function shareBase(location) {
  return location.protocol === 'https:' ? `${location.origin}${location.pathname.replace(/index\.html$/, '')}` : PUBLIC_URL;
}
