// 4択の難易度。「ふつう」は quiz.js の choicesFor（第24版と同じ選択肢）で、ここでは「やさしい」「むずかしい」の誤答を選ぶ。
// 誤答は教材全体から選ぶ。意味が重なる語は、どちらも正解に見えるので使わない。
import { shuffle } from './random.js';
import { normalize, answerOf, promptOf } from './normalize.js';

export const CHOICE_LEVELS = [
  { id: 'easy', label: 'やさしい', note: '意味もつづりも、はっきりちがう語が並びます。' },
  { id: 'normal', label: 'ふつう', note: '同じ分野で、長さが近い語が並びます。' },
  { id: 'hard', label: 'むずかしい', note: 'つづりが似た語など、まぎらわしい語が並びます。' },
];
export const DEFAULT_CHOICE_LEVEL = 'normal';
export const normalizeChoiceLevel = (id) => (CHOICE_LEVELS.some((l) => l.id === id) ? id : DEFAULT_CHOICE_LEVEL);
export const choiceLevelInfo = (id) => CHOICE_LEVELS.find((l) => l.id === normalizeChoiceLevel(id));

const CANDIDATES = 6; // むずかしい：上位からこの数に絞り、その中の3つを使う（毎回同じ誤答にしない）

/** 意味を「、」などで分け、かっこの中・「～」・前の助詞・漢字のあとの送りがなを除いた形にする。 */
function meanings(japanese) {
  return japanese.normalize('NFKC')
    .replace(/\([^()]*\)|\[[^[\]]*\]|【[^】]*】|〈[^〉]*〉|《[^》]*》/g, '')
    .split(/[、,;/・。\n]/)
    .map((part) => part.replace(/[\s~〜…]/g, '').replace(/^[をにがでとはのへ](?=.{2})/, ''))
    .filter(Boolean)
    .map((part) => part.replace(/([^\u3040-\u309F])[\u3040-\u309F]+$/, '$1'));
}

/** 意味の終わり方から、品詞のおおまかな種類を推定する（教材に品詞のデータはない）。 */
function formOf(word) {
  if (/\s/.test(word.english.trim())) return 'phrase';
  const first = word.japanese.normalize('NFKC').replace(/\([^()]*\)|\[[^[\]]*\]/g, '').split(/[、,;/\n]/).find((p) => p.trim())?.trim() ?? '';
  if (/[うくぐすつぬぶむる]$/.test(first)) return 'verb';
  if (/[いなの]$/.test(first)) return 'adjective';
  if (/[にとで]$/.test(first)) return 'adverb';
  return 'noun';
}

const features = new WeakMap();
function featuresOf(word) {
  if (!features.has(word)) features.set(word, { meanings: meanings(word.japanese), form: formOf(word), spelling: word.english.toLowerCase() });
  return features.get(word);
}

/** 意味が重なるか。どちらかがもう一方を含むとき（2文字以上）も重なるとみなす。 */
export function sameMeaning(a, b) {
  return featuresOf(a).meanings.some((x) => featuresOf(b).meanings.some((y) => x === y
    || (Math.min(x.length, y.length) >= 2 && (x.includes(y) || y.includes(x)))));
}

/** つづりの近さ（0〜1）。1文字の追加・削除・置きかえを1と数えた距離から求める。 */
export function spellingSimilarity(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return 1 - row[b.length] / Math.max(a.length, b.length, 1);
}

/** やさしい・むずかしいの選択肢。words は教材全体。 */
export function leveledChoices(word, direction, words, random, level) {
  const answer = answerOf(word, direction);
  const prompt = normalize(promptOf(word, direction));
  const own = featuresOf(word);
  const score = (c) => {
    const f = featuresOf(c);
    const near = spellingSimilarity(own.spelling, f.spelling);
    const chapter = c.chapter === word.chapter;
    const form = f.form === own.form;
    if (level === 'easy') return -(near > 0.3 ? 2 : 0) - (chapter ? 1 : 0) - (form ? 1 : 0);
    return near * 6 + (form ? 1.5 : 0) + (chapter ? 1 : 0) - Math.min(1, Math.abs(c.japanese.length - word.japanese.length) * 0.05);
  };
  const seen = new Set([normalize(answer)]);
  const ranked = shuffle(words, random)
    .filter((c) => c.no !== word.no && normalize(promptOf(c, direction)) !== prompt && !sameMeaning(c, word))
    .map((c) => ({ text: answerOf(c, direction), score: score(c) }))
    .sort((a, b) => b.score - a.score)
    .filter(({ text }) => {
      const key = normalize(text);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, level === 'hard' ? CANDIDATES : 3);
  const distractors = shuffle(ranked, random).slice(0, 3).map((c) => c.text);
  return shuffle([answer, ...distractors], random);
}
