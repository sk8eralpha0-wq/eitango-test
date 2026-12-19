// 印刷の組版（DOM に依存しない部分）。

/** 1ページ（範囲表は1段）あたりの上限語数。範囲表は2段組なので1ページに list×2 語まで。 */
export const SHEET_LIMIT = { practice: 20, list: 40 };
export const LIST_COLUMNS = 2;

/**
 * 単語帳プリントの改ページ。1ページの上限語数と、実測した行の高さの両方で区切る。
 * rowHeights を省くと上限語数だけで区切る（実測前の仮のページ数）。
 */
export function paginateWords(words, mode, rowHeights, availableHeight = Infinity) {
  const size = SHEET_LIMIT[mode];
  const pages = [];
  let page = [];
  let height = 0;
  words.forEach((word, i) => {
    const rowHeight = rowHeights?.[i] ?? 0;
    if (page.length && (page.length >= size || height + rowHeight > availableHeight)) {
      pages.push(page);
      page = [];
      height = 0;
    }
    page.push(word);
    height += rowHeight;
  });
  if (page.length) pages.push(page);
  return pages;
}

/** 段ごとに区切った語の並びを、1ページ perPage 段ずつにまとめる（範囲表の2段組）。 */
export function pairColumns(columns, perPage = LIST_COLUMNS) {
  const pages = [];
  for (let i = 0; i < columns.length; i += perPage) pages.push(columns.slice(i, i + perPage));
  return pages;
}

/**
 * 最後のページの左右の段をそろえる。左の段を短くし、右の段が available に収まるところで分ける。
 * heightOf(word) は実測した行の高さ。左の段は元より短くなるだけなので必ず収まる。
 */
export function balanceLastPage(pages, heightOf, available = Infinity) {
  const last = pages.at(-1);
  if (!last) return pages;
  // 1段だけ残ったときは、左右に半分ずつ分ける（どちらも元の段より短いので収まる）
  if (last.length === 1) {
    const [col] = last;
    if (col.length < 2) return pages;
    const k = Math.ceil(col.length / 2);
    return [...pages.slice(0, -1), [col.slice(0, k), col.slice(k)]];
  }
  if (last.length !== 2) return pages;
  const words = [...last[0], ...last[1]];
  const sum = (list) => list.reduce((h, w) => h + heightOf(w), 0);
  for (let k = Math.ceil(words.length / 2); k <= last[0].length; k += 1) {
    const right = words.slice(k);
    if (sum(right) <= available) return [...pages.slice(0, -1), [words.slice(0, k), right]];
  }
  return pages;
}
