// 答えの重複判定に使う正規化（第24版と同じ規則）。
// 採点には使わない。採点は grading.js の「正解選択肢との一致」で行う。
export function normalize(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[\s・。．.,，、!！?？'"“”‘’（）()\[\]【】]/g, '');
}

export const answerOf = (word, direction) => (direction === 'en-ja' ? word.japanese : word.english);
export const promptOf = (word, direction) => (direction === 'en-ja' ? word.english : word.japanese);

/** 正規化後に異なる答えの数。4択が作れるかの判定に使う。 */
export function distinctAnswerCount(words, direction) {
  return new Set(words.map((word) => normalize(answerOf(word, direction)))).size;
}

export const REQUIRED_CHOICES = 4;
export const canMakeQuiz = (words, direction) => distinctAnswerCount(words, direction) >= REQUIRED_CHOICES;
