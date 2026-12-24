// 範囲抽出。教材の配列順（no 昇順）を保ったまま絞り込む。
import { ALL_GRADES, ALL_LEVELS, SCHOOL_GRADES, LEVELS, datasetInfo } from './datasets.js';

/**
 * @typedef {object} Scope
 * @property {string} dataset
 * @property {'section'|'number'|'list'} rangeMode  list は、リンクで選んだ語だけ（文法プリントの単語など）
 * @property {number[]} sections   昇順
 * @property {number[]} [nos]    list のときの語の番号。昇順
 * @property {number} startNo
 * @property {number} endNo
 * @property {number[]} levels     統合版のみ。昇順
 * @property {number[]} grades     統合版のみ。昇順
 */

export const sortedUnique = (values) => [...new Set(values)].sort((a, b) => a - b);

export function defaultScope(dataset, words) {
  return {
    dataset,
    rangeMode: 'section',
    sections: [], // 意図しない区分が混ざらないよう、はじめは何も選ばない
    startNo: 1,
    endNo: Math.min(40, words.length),
    levels: [...ALL_LEVELS],
    grades: [...ALL_GRADES],
  };
}

export const numberBounds = (scope) => [Math.min(scope.startNo, scope.endNo), Math.max(scope.startNo, scope.endNo)];

/** 範囲・学年・レベルの全条件を満たす語。学年内・レベル内は「いずれか」。 */
export function selectPool(words, scope) {
  if (scope.rangeMode === 'list') {
    const nos = new Set(scope.nos);
    return words.filter((w) => nos.has(w.no));
  }
  const integrated = scope.dataset === 'integrated';
  const levels = new Set(scope.levels);
  const grades = new Set(scope.grades);
  const filtered = integrated ? words.filter((w) => levels.has(w.level) && grades.has(w.schoolGrade)) : words;
  if (scope.rangeMode === 'section') {
    const selected = new Set(scope.sections);
    return filtered.filter((w) => selected.has(w.section));
  }
  const [low, high] = numberBounds(scope);
  return filtered.filter((w) => w.no >= low && w.no <= high);
}

/** 実際の問題数。'all' や範囲超過は対象件数まで。 */
export function plannedCount(requested, poolSize) {
  return requested === 'all' ? poolSize : Math.min(requested, poolSize);
}

/** 画面・印刷に出す範囲の説明。 */
export function rangeLabel(scope, sectionList) {
  if (scope.rangeMode === 'list') return 'プリントの単語';
  const unit = datasetInfo(scope.dataset).unit;
  let label;
  if (scope.rangeMode === 'section') {
    const all = sectionList.length > 0 && scope.sections.length === sectionList.length;
    const pad = (id) => String(id).padStart(2, '0');
    if (all) label = `全${sectionList.length}${unit}`;
    else if (!scope.sections.length) label = `${unit}未選択`;
    else if (scope.sections.length <= 5) {
      label = scope.dataset === 'exam800'
        ? sectionList.filter((s) => scope.sections.includes(s.id)).map((s) => s.labels.join('・')).join('・')
        : `セクション ${scope.sections.map(pad).join('・')}`;
    } else label = `${scope.sections.length}${unit}選択（${scope.sections.slice(0, 3).map(pad).join('・')}…）`;
  } else {
    const [low, high] = numberBounds(scope);
    label = `${low}〜${high}番`;
  }
  if (scope.dataset === 'integrated') {
    label += scope.levels.length === 5 ? '／全レベル' : scope.levels.length ? `／レベル${scope.levels.join('・')}` : '／レベル未選択';
    label += scope.grades.length === 5 ? '／全学年'
      : scope.grades.length ? `／${SCHOOL_GRADES.filter((g) => scope.grades.includes(g.id)).map((g) => g.label).join('・')}相当` : '／学年未選択';
  }
  return label;
}

export { LEVELS };
