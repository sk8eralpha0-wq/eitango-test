// WebMCP（外部のAIエージェントなどからテストを始める入口）の引数の検査と変換。
// 第24版 reference/app/page.tsx の start_vocabulary_test と同じ引数を受け付ける。
// 出題そのものは通常画面と同じ処理（range.js・quiz.js）を使う。
import { DATASET_IDS, ALL_GRADES, ALL_LEVELS, sectionsOf } from './datasets.js';
import { selectPool, plannedCount, sortedUnique } from './range.js';
import { canMakeQuiz } from './normalize.js';
import { normalizeTestNumber, testKey } from './quiz.js';

export const START_TOOL = {
  name: 'start_vocabulary_test',
  title: '英単語テストを開始',
  description: '小学生基礎640語、SUNSHINE各学年、高校入試必須800、統合英単語、ターゲット1900、TOEIC 1000語から、範囲・問題数・出題方向を指定してテストを開始します。',
  inputSchema: {
    type: 'object',
    properties: {
      dataset: { type: 'string', enum: DATASET_IDS, description: 'base=小学生基礎640語、sunshine1〜3=SUNSHINE各学年、exam800=高校入試必須800（全21ジャンル）、integrated=統合英単語、target1900=ターゲット1900、toeic=TOEIC 1000語。省略すると base。' },
      direction: { type: 'string', enum: ['en-ja', 'ja-en'] },
      range_mode: { type: 'string', enum: ['section', 'number'] },
      question_count: { anyOf: [{ type: 'integer', minimum: 1, maximum: 3420 }, { const: 'all' }] },
      test_number: { anyOf: [{ type: 'string', pattern: '^[0-9]{1,8}$' }, { type: 'integer', minimum: 0, maximum: 99999999 }], description: '同じ条件と番号で同じテストを再現します。省略すると 100001。' },
      show_pronunciation: { type: 'boolean', description: 'カタカナ発音を表示します（日→英では回答後に表示）。' },
      grades: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 5 }, minItems: 1, uniqueItems: true, description: '統合英単語の学年相当（目安）。1=小学6年生、2=中学1年生、3=中学2年生、4=中学3年生、5=高校生以降。省略すると全学年。' },
      levels: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 5 }, minItems: 1, uniqueItems: true, description: '統合英単語のレベル（1入門〜5発展）。省略すると全レベル。' },
      section: { anyOf: [{ type: 'integer', minimum: 1, maximum: 48 }, { const: 'all' }] },
      sections: { description: '複数の区分をまとめて指定します。', anyOf: [{ type: 'array', items: { type: 'integer', minimum: 1, maximum: 48 }, minItems: 1, uniqueItems: true }, { const: 'all' }] },
      start_no: { type: 'integer', minimum: 1, maximum: 3420 },
      end_no: { type: 'integer', minimum: 1, maximum: 3420 },
    },
    required: ['direction', 'range_mode', 'question_count'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false },
};

const isIdList = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => Number.isInteger(x) && x >= 1 && x <= 5);

/** 教材を読み込む前に分かる誤りを調べ、教材IDを返す。 */
export function datasetOfInput(input) {
  if (!input || typeof input !== 'object') throw new Error('引数が正しくありません。');
  if (!['en-ja', 'ja-en'].includes(input.direction) || !['section', 'number'].includes(input.range_mode)) {
    throw new Error('direction または range_mode が正しくありません。');
  }
  const dataset = input.dataset ?? 'base';
  if (!DATASET_IDS.includes(dataset)) throw new Error('dataset が正しくありません。');
  return dataset;
}

/**
 * 引数と教材の語から、通常画面と同じ形の条件を作る。テストを作れない場合は理由を投げる。
 * @returns {{dataset, direction, scope, requested, testNumber, pronunciation, pool, count, key}}
 */
export function planFromInput(input, words) {
  const dataset = datasetOfInput(input);
  const direction = input.direction;
  const allSections = sectionsOf(words).map((s) => s.id);
  const scope = {
    dataset,
    rangeMode: input.range_mode,
    sections: [words[0]?.section ?? 1],
    startNo: 1,
    endNo: Math.min(40, words.length),
    levels: [...ALL_LEVELS],
    grades: [...ALL_GRADES],
  };
  if (input.range_mode === 'section') {
    const requested = input.sections ?? input.section;
    if (requested === undefined) throw new Error('section または sections を指定してください。');
    const ids = requested === 'all' ? allSections : Array.isArray(requested) ? requested : [requested];
    if (!ids.length || ids.some((id) => !Number.isInteger(id))) throw new Error('section・sections は区分の番号で指定してください。');
    scope.sections = sortedUnique(ids);
  } else {
    if (!Number.isInteger(input.start_no) || !Number.isInteger(input.end_no)) throw new Error('start_no と end_no を指定してください。');
    scope.startNo = input.start_no;
    scope.endNo = input.end_no;
  }
  if (input.grades !== undefined) {
    if (!isIdList(input.grades)) throw new Error('grades は1〜5で指定してください。');
    scope.grades = sortedUnique(input.grades);
  }
  if (input.levels !== undefined) {
    if (!isIdList(input.levels)) throw new Error('levels は1〜5で指定してください。');
    scope.levels = sortedUnique(input.levels);
  }
  const pool = selectPool(words, scope);
  const q = input.question_count;
  if (q !== 'all' && (!Number.isInteger(q) || q < 1)) throw new Error('question_count が正しくありません。');
  if (!pool.length) throw new Error('指定範囲に問題がありません。');
  if (!canMakeQuiz(pool, direction)) throw new Error('4択には、異なる答えが4語以上含まれる範囲が必要です。');
  const testNumber = normalizeTestNumber(input.test_number);
  const count = plannedCount(q, pool.length);
  return {
    dataset, direction, scope, requested: q, testNumber,
    pronunciation: input.show_pronunciation === true,
    pool, count, key: testKey(scope, direction, count, testNumber),
  };
}
