// 出題。第24版と同じキー・乱数消費順で、出題順と選択肢の順序を再現する。
import { seededRandom, shuffle } from './random.js';
import { normalize, answerOf, promptOf } from './normalize.js';
import { numberBounds } from './range.js';
import { ALL_GRADES } from './datasets.js';
import { DEFAULT_CHOICE_LEVEL, leveledChoices } from './choices.js';

export const DEFAULT_TEST_NUMBER = '100001';

/** 数字だけ最大8桁。先頭の0は保つ。空欄は 100001。 */
export function normalizeTestNumber(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '').slice(0, 8);
  return digits || DEFAULT_TEST_NUMBER;
}

/** 新規発行は6桁。 */
export const newTestNumber = (random = Math.random) => String(Math.floor(100000 + random() * 900000));

/** 学年が全選択でない場合だけ grades: 要素を付ける。 */
export function schoolGradeSeed(grades) {
  return ALL_GRADES.every((id) => grades.includes(id)) ? [] : [`grades:${[...grades].sort((a, b) => a - b).join(',')}`];
}

/** 通常テストの出題キー。 */
export function testKey(scope, direction, count, testNumber) {
  const range = scope.rangeMode === 'section'
    ? [...scope.sections].sort((a, b) => a - b).join(',')
    : scope.rangeMode === 'list' ? scope.nos.join(',') : numberBounds(scope).join('-');
  return [
    scope.dataset, direction, scope.rangeMode, range, count, normalizeTestNumber(testNumber),
    ...(scope.dataset === 'integrated'
      ? [[...scope.levels].sort((a, b) => a - b).join(','), ...schoolGradeSeed(scope.grades)]
      : []),
  ].join('|');
}

/** 単語帳の累積テストのキー。words は学習済みの語（番号順）。 */
export function wordbookKey(dataset, direction, testNumber, words) {
  return ['wordbook', dataset, direction, normalizeTestNumber(testNumber), words.map((w) => w.no).join(',')].join('|');
}

/**
 * 同じ章・文字数が近い候補を優先して、重複しない誤答を選び正答と混ぜる。
 * distinctPrompts のときは、問題文が同じ別の語（どちらも正解に見える）を最後に回す。
 * 除外はしないので、小さな範囲でも4択になり、乱数の消費数も変わらない。
 */
export function choicesFor(word, direction, source, random, { count = 4, distinctPrompts = false } = {}) {
  const answer = answerOf(word, direction);
  const seen = new Set([normalize(answer)]);
  const prompt = normalize(promptOf(word, direction));
  const score = (c) => (c.chapter === word.chapter ? 100 : 0)
    - (distinctPrompts && normalize(promptOf(c, direction)) === prompt ? 10000 : 0)
    - Math.abs(c.english.length - word.english.length)
    - Math.abs(c.japanese.length - word.japanese.length) * 0.5;
  const distractors = shuffle(source, random)
    .filter((c) => c.no !== word.no)
    .sort((a, b) => score(b) - score(a))
    .map((c) => answerOf(c, direction))
    .filter((c) => {
      const key = normalize(c);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, count - 1);
  return shuffle([answer, ...distractors], random);
}

/**
 * 難易度に合わせた選択肢。ふつうは source（範囲）から、やさしい・むずかしいは material（教材全体）から誤答を選ぶ。
 * @param {{distinctPrompts?:boolean, choiceLevel?:string, material?:object[]}} options
 */
export function pickChoices(word, direction, source, random, { distinctPrompts = false, choiceLevel = DEFAULT_CHOICE_LEVEL, material = source } = {}) {
  return choiceLevel === DEFAULT_CHOICE_LEVEL
    ? choicesFor(word, direction, source, random, { distinctPrompts })
    : leveledChoices(word, direction, material, random, choiceLevel);
}

/**
 * テストを作る。出題順はすぐ決め、選択肢は必要になった問題だけ作る（全問出題でも重くしない）。
 * 第24版では各問の選択肢生成が「候補数-1 + 3」個の乱数を消費するので、
 * その分だけ乱数を進めれば、途中の問題の選択肢も同じ結果になる。
 * 難易度を変えても出題順は同じ（紙の用紙とも同じ）。ふつう以外の選択肢は、問題ごとの乱数で作る。
 *
 * @returns {{seedKey:string, direction:string, items:{word:object, answer:string, readonly choices:string[]}[]}}
 */
export function makeQuiz(source, count, seedKey, direction, options = {}) {
  const { distinctPrompts = false, choiceLevel = DEFAULT_CHOICE_LEVEL } = options;
  const random = seededRandom(seedKey);
  const order = shuffle(source, random).slice(0, count);
  const perItem = Math.max(0, source.length - 1) + 3;
  let cursor = null; // { random, index } 次に作れる問題の位置
  const cache = new Map();

  const build = (index) => {
    if (choiceLevel !== DEFAULT_CHOICE_LEVEL) {
      const choices = pickChoices(order[index], direction, source, seededRandom(`${seedKey}|${choiceLevel}|${index}`), options);
      if (choices.length !== 4) throw new Error('4択を作れない範囲です。異なる答えが4種類以上必要です。');
      return choices;
    }
    if (!cursor || cursor.index > index) {
      const r = seededRandom(seedKey);
      r.skip(Math.max(0, source.length - 1));
      cursor = { random: r, index: 0 };
    }
    const r = cursor.random;
    r.skip((index - cursor.index) * perItem);
    let used = 0;
    const counted = () => { used += 1; return r(); };
    const choices = choicesFor(order[index], direction, source, counted, { distinctPrompts });
    // 消費数の前提が崩れると以降の再現がずれるため、4択にならない範囲では止める。
    if (choices.length !== 4 || used !== perItem) throw new Error('4択を作れない範囲です。異なる答えが4種類以上必要です。');
    cursor.index = index + 1;
    return choices;
  };

  const items = order.map((word, index) => ({
    word,
    answer: answerOf(word, direction),
    get choices() {
      if (!cache.has(index)) cache.set(index, build(index));
      return cache.get(index);
    },
  }));
  return { seedKey, direction, items };
}

/** 決まった語だけを出し、誤答は source（教材全体など）から選ぶ。苦手な語が1〜3語でも4択にできる。 */
export function makeFocusedQuiz(words, source, seedKey, direction, options = {}) {
  const random = seededRandom(seedKey);
  const items = shuffle(words, random).map((word) => ({
    word, answer: answerOf(word, direction), choices: pickChoices(word, direction, source, random, options),
  }));
  return { seedKey, direction, items };
}

/** 正答は「正解の選択肢そのもの」を選んだときだけ。部分一致は使わない（第24版の them 誤採点の修正）。 */
export const isCorrectChoice = (choice, item) => choice === item.answer;

/** 誤答と未回答だけを並べ替える。選択肢はそのまま使う。 */
export function retryItems(results, seedKey) {
  const missed = results.filter((r) => !r.correct).map((r) => r.item);
  return shuffle(missed, seededRandom(`${seedKey}|retry`));
}

/** 印刷用の語群：解答を重複排除し、キー末尾に |wordbank を付けて並べ替える。 */
export function wordBank(items, seedKey) {
  const answers = items.map((i) => i.answer)
    .filter((a, idx, all) => all.findIndex((c) => normalize(c) === normalize(a)) === idx);
  return shuffle(answers, seededRandom(`${seedKey}|wordbank`));
}
