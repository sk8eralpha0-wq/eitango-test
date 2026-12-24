// 4択テストの結果を、LINEなどに貼り付けられる文章にする。送るのは生徒自身で、アプリからは送信しない。
const LIMIT = 30; // 長くなりすぎないよう、まちがえた語はここまで並べる
const oneLine = (text) => String(text).replace(/\s*\n\s*/g, ' ');

/**
 * @param {{title: string, lines: string[], results: {item: {word: object}, correct: boolean}[]}} input
 * title = 見出し、lines = 教材・範囲など条件の行
 */
export function resultText({ title, lines, results }) {
  const total = results.length;
  const missed = results.filter((r) => !r.correct).map((r) => r.item.word);
  const score = total - missed.length;
  const out = [`【${title}】`, ...lines, `正解：${score} / ${total}問（${total ? Math.round((score / total) * 100) : 0}%）`];
  if (missed.length) {
    out.push('', `まちがえた語（${missed.length}語）`);
    for (const w of missed.slice(0, LIMIT)) out.push(`・No.${w.no} ${oneLine(w.english)}：${oneLine(w.japanese)}`);
    if (missed.length > LIMIT) out.push(`・ほか${missed.length - LIMIT}語`);
  } else if (total) out.push('全問正解');
  return out.join('\n');
}
