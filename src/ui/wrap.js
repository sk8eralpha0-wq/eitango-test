// 画面で読みやすい位置だけで改行させる。文字そのものは変えない（英語の空白を改行しない空白にするだけ）。
// 日本語：読点・セミコロンのあと、かっこの前でまとまりに分け、まとまりごと次の行へ送る。
//         1つのまとまりが1行より長いときだけ、文節の切れ目（ひらがな → 漢字・カタカナなど）で折る。
// 英語　：単語の途中では折らない。「look at ～」の「～」だけが次の行に残らないようにする。
import { esc } from './html.js';

const JA = /[\u3040-\u30ff\u3400-\u9fff]/;
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('ja', { granularity: 'word' }) : null;

/** 日本語をまとまりに分ける。つなぐと元の文字列に戻る。 */
export function clauses(text) {
  const out = [''];
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    const open = '（〔［('.includes(c);
    if (open || (depth === 0 && /[⇔⇒①-⑳]/.test(c))) {
      const inside = open ? text.slice(i + 1).search(/[）〕］)]/) : 99;
      // 「上手い（く）」「15（の）」のような短い補いは、前の語から離さない
      const joined = out.at(-1).trim();
      const afterSpace = /\s$/.test(out.at(-1)); // 「（動）… （名）…」の2つ目など
      if (joined.length > 1 && (inside > 2 || afterSpace) && !/[（〔［(①-⑳]$/.test(joined) && !/^[①-⑳]?[（〔［(][^）〕］)]{0,2}[）〕］)]$/.test(joined)) out.push('');
    }
    if (open) depth += 1;
    out[out.length - 1] += c;
    if ('）〕］)'.includes(c)) depth = Math.max(0, depth - 1);
    if (depth === 0 && /[、，；;。]/.test(c) && i < text.length - 1 && !/[）〕］)」]/.test(text[i + 1])) out.push('');
  }
  return out.filter(Boolean);
}

/** まとまりの中で折ってよい位置（文字の番号）。 */
export function softBreaks(clause) {
  const words = segmenter ? new Set([...segmenter.segment(clause)].map((s) => s.index)) : null;
  const at = [];
  let last = 0; // 「を」「（名）」のような短い切れ端は作らない
  const add = (i) => { if (i - last > 3 && clause.length - i > 1) { at.push(i); last = i; } };
  for (let i = 1; i < clause.length; i += 1) {
    const a = clause[i - 1];
    const b = clause[i];
    if (/[・／、，；]/.test(a) || (/[（〔［]/.test(b) && !/[（〔［①-⑳]/.test(a))) add(i);
    else if (/[ぁ-ん）〕］]/.test(a) && /[一-龠々ァ-ヴA-Za-z0-9]/.test(b) && !/[おご]/.test(a) && (!words || words.has(i))) add(i);
  }
  return at;
}

function japanese(line) {
  return clauses(line).map((clause) => {
    let html = '';
    let from = 0;
    for (const at of softBreaks(clause)) { html += `${esc(clause.slice(from, at))}<wbr>`; from = at; }
    return `<span class="ph">${html}${esc(clause.slice(from))}</span>`;
  }).join('');
}

const english = (line) => esc(line).replace(/ (?=[~～.…])/g, '\u00a0').replace(/／/g, '／<wbr>');

/** 画面用。教材にある改行はそのまま残す。 */
export const tx = (value) => `<span class="tx">${String(value ?? '').split('\n').map((l) => (JA.test(l) ? japanese(l) : english(l))).join('<br>')}</span>`;

/** 長い英単語が枠に入りきらないとき、折らずに文字を小さくする。 */
export function fitWords(root) {
  for (const el of root.querySelectorAll('[data-fit]')) {
    el.style.fontSize = '';
    for (let size = parseFloat(getComputedStyle(el).fontSize); el.scrollWidth > el.clientWidth && size > 10; size -= 1) el.style.fontSize = `${size - 1}px`;
  }
}
