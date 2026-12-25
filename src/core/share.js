// 生徒に配るリンク。条件（教材・範囲・向き・問題数・テスト番号・4択の難易度）を # のうしろの文字だけで表す。
// 端末にもサーバーにも保存しない（# より後ろはサーバーに送られない）。
import { DATASET_IDS, ALL_GRADES, ALL_LEVELS } from './datasets.js';
import { defaultScope, numberBounds, sortedUnique } from './range.js';
import { DEFAULT_TEST_NUMBER, normalizeTestNumber } from './quiz.js';
import { DEFAULT_CHOICE_LEVEL, normalizeChoiceLevel } from './choices.js';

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

// 選んだ語だけのリンク（w=）：語の番号を2文字ずつで表す。区切りを入れないので、100語でもQRコードに入る。
// 文法プリントのアプリ（総合文法）も同じ書き方でリンクを作る。変えると、印刷ずみのQRコードが使えなくなる。
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** [1, 65] → "ABBB" */
export const packNos = (nos) => sortedUnique(nos).map((no) => DIGITS[Math.floor(no / 64)] + DIGITS[no % 64]).join('');
/** "ABBB" のうち、allowed にある番号だけを昇順で返す。書き方が違うときは空。 */
export function unpackNos(text, allowed) {
  if (!/^(?:[\w-]{2})+$/.test(text ?? '')) return [];
  const nos = new Set(text.match(/../g).map((p) => DIGITS.indexOf(p[0]) * 64 + DIGITS.indexOf(p[1])));
  return allowed.filter((no) => nos.has(no));
}

/** 条件 → "d=base&s=1-3&…"（# は付けない）。 */
export function encodeShare({ scope, direction, requested, testNumber, pronunciation, choiceLevel }) {
  const q = [`d=${scope.dataset}`];
  if (scope.rangeMode === 'list') q.push(`w=${packNos(scope.nos)}`);
  else q.push(scope.rangeMode === 'section' ? `s=${packIds(scope.sections)}` : `n=${numberBounds(scope).join('-')}`);
  if (scope.dataset === 'integrated' && scope.rangeMode !== 'list') {
    if (scope.levels.length < ALL_LEVELS.length) q.push(`lv=${packIds(scope.levels)}`);
    if (scope.grades.length < ALL_GRADES.length) q.push(`gr=${packIds(scope.grades)}`);
  }
  q.push(`dir=${direction}`, `q=${requested}`);
  if (normalizeTestNumber(testNumber) !== DEFAULT_TEST_NUMBER) q.push(`t=${normalizeTestNumber(testNumber)}`);
  if (pronunciation) q.push('p=1');
  // ふつうのときは付けない（これまでのリンクと同じ文字になる）
  if (normalizeChoiceLevel(choiceLevel) !== DEFAULT_CHOICE_LEVEL) q.push(`c=${choiceLevel}`);
  return q.join('&');
}

/** リンクの # 部分が指す教材ID。配布リンクでなければ null、教材が正しくなければ例外。 */
export function sharedDataset(hash) {
  const id = new URLSearchParams(String(hash).replace(/^#/, '')).get('d');
  if (id === null) return null;
  if (!DATASET_IDS.includes(id)) throw new Error('リンクの教材が見つかりません。');
  return id;
}

/** リンクの # 部分が指す4択の難易度。書かれていなければ「ふつう」。 */
export const sharedChoiceLevel = (hash) => normalizeChoiceLevel(new URLSearchParams(String(hash).replace(/^#/, '')).get('c'));

/** リンクの # 部分と教材の語から条件を戻す。使えない範囲なら例外。 */
export function decodeShare(hash, words) {
  const q = new URLSearchParams(String(hash).replace(/^#/, ''));
  const scope = defaultScope(sharedDataset(hash), words);
  if (q.has('w')) {
    const nos = unpackNos(q.get('w'), words.map((w) => w.no));
    if (!nos.length) throw new Error('リンクの範囲が正しくありません。');
    Object.assign(scope, { rangeMode: 'list', nos });
  } else if (q.has('n')) {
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
    choiceLevel: sharedChoiceLevel(hash),
  };
}

/** 配るリンクの土台。手元のサーバーで開いているときは、生徒が開ける公開ページにする。 */
export function shareBase(location) {
  return location.protocol === 'https:' ? `${location.origin}${location.pathname.replace(/index\.html$/, '')}` : PUBLIC_URL;
}
