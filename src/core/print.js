// 印刷の組版（DOM に依存しない部分）。

export const SHEET_LIMIT = { practice: 20, list: 14 };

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
