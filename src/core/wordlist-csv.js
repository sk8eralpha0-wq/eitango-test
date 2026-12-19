// 講師が入力した単語表（CSV）と、data/ と同じ形の教材JSONとの相互変換・検査。
// 入力された表記はそのまま使い、前後の空白なども勝手に直さない（気づいた点は警告で知らせる）。

/** CSVの列見出し。区分・単元内番号は空欄なら自動で振る。メモは取り込まない。 */
/** 単元内番号の欄にこれを書くと、番号なし（null）として取り込む。 */
export const NO_NUMBER = 'なし';
export const CSV_COLUMNS = ['区分', '単元', '単元内番号', '英語', '意味', '読み', 'メモ'];
const REQUIRED = ['単元', '英語', '意味'];

/** n番目（1始まり）の単元内番号。SUNSHINEと同じく1〜50は丸数字、51以降は「-51」。 */
export function circled(n) {
  if (n >= 1 && n <= 20) return String.fromCodePoint(0x245f + n);
  if (n <= 35) return String.fromCodePoint(0x3250 + n - 20);
  if (n <= 50) return String.fromCodePoint(0x32b0 + n - 35);
  return `-${n}`;
}

/** RFC 4180 形式のCSVを行の配列にする。引用符内の改行・カンマ・"" に対応。BOMは除く。 */
export function parseCsv(text) {
  const src = text.replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i += 1; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (quoted) throw new Error('CSVの引用符（"）が閉じていません');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((v) => v !== ''));
}

const quote = (v) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

/** 行の配列をCSV文字列にする（Excelで文字化けしないようBOM付き、改行はCRLF）。 */
export function toCsv(rows) {
  return '﻿' + rows.map((r) => r.map((v) => quote(String(v ?? ''))).join(',')).join('\r\n') + '\r\n';
}

/** 教材JSON（語の配列）を入力用CSVにする。既存教材の書き出しや往復の確認に使う。 */
export function wordsToCsv(words) {
  return toCsv([
    CSV_COLUMNS,
    ...words.map((w) => [w.section, w.chapter, w.chapterNo ?? NO_NUMBER, w.english, w.japanese, w.pronunciation, '']),
  ]);
}

/**
 * 入力用CSVを教材JSON（語の配列）にする。
 * 返り値 { words, errors, warnings }。errors が1件でもあれば words は使わないこと。
 * 番号 no は行の順に1から振る。区分が空欄なら単元が変わるたびに1増やす。
 */
export function csvToWords(text) {
  const errors = [];
  const warnings = [];
  const rows = parseCsv(text);
  if (!rows.length) return { words: [], errors: ['CSVが空です'], warnings };

  const header = rows[0].map((h) => h.trim());
  const col = Object.fromEntries(CSV_COLUMNS.map((name) => [name, header.indexOf(name)]));
  for (const name of REQUIRED) if (col[name] < 0) errors.push(`見出し「${name}」の列がありません`);
  const unknown = header.filter((h) => h && !CSV_COLUMNS.includes(h));
  if (unknown.length) warnings.push(`使わない列があります: ${unknown.join('、')}`);
  if (errors.length) return { words: [], errors, warnings };

  const words = [];
  const seenEnglish = new Map();
  let section = 0;
  let prevChapter = null;
  let prevSection = 0;
  let countInChapter = 0;

  rows.slice(1).forEach((r, index) => {
    const line = index + 2; // 表計算ソフトの行番号（見出しが1行目）
    const get = (name) => (col[name] >= 0 ? r[col[name]] ?? '' : '');
    for (const name of REQUIRED) if (get(name).trim() === '') errors.push(`${line}行目: 「${name}」が空です`);

    const chapter = get('単元');
    const sectionText = get('区分').trim();
    if (sectionText === '') {
      if (chapter !== prevChapter) section += 1;
    } else if (!/^\d+$/.test(sectionText) || Number(sectionText) < 1) {
      errors.push(`${line}行目: 区分「${sectionText}」は1以上の整数にしてください`);
    } else {
      section = Number(sectionText);
      if (section < prevSection) errors.push(`${line}行目: 区分が前の行（${prevSection}）より小さくなっています`);
    }
    countInChapter = chapter === prevChapter && section === prevSection ? countInChapter + 1 : 1;
    prevChapter = chapter;
    prevSection = section;

    const numberText = get('単元内番号');
    const english = get('英語');
    const japanese = get('意味');
    const pronunciation = get('読み');
    if (pronunciation.trim() === '') warnings.push(`${line}行目: 読みが空です（${english}）`);
    for (const [name, v] of [['単元', chapter], ['英語', english], ['意味', japanese], ['読み', pronunciation]]) {
      if (v !== v.trim()) warnings.push(`${line}行目: 「${name}」の前後に空白があります（そのまま取り込みます）`);
    }
    if (/[Ａ-Ｚａ-ｚ０-９　]/.test(english)) warnings.push(`${line}行目: 英語に全角の英数字か空白があります（${english}）`);
    const key = english.trim().toLowerCase();
    if (key && seenEnglish.has(key)) warnings.push(`${line}行目: 「${english}」は${seenEnglish.get(key)}行目にもあります`);
    else if (key) seenEnglish.set(key, line);

    words.push({
      section,
      no: words.length + 1,
      chapter,
      chapterNo: numberText === NO_NUMBER ? null : numberText || circled(countInChapter),
      english,
      japanese,
      pronunciation,
    });
  });

  if (!words.length) errors.push('単語の行がありません');
  return { words, errors, warnings };
}
