// 第24版 (reference/app/page.tsx) と同じ乱数列・並べ替えを再現する。
// 乱数の消費順は出題順と選択肢の順序に直結するため、変更しないこと。

const STEP = 0x6d2b79f5;

/** FNV-1a 由来の種から mulberry32 系の乱数を作る。skip() で同じ数だけ消費した状態へ進める。 */
export function seededRandom(seedText) {
  let seed = 2166136261;
  for (let index = 0; index < seedText.length; index += 1) {
    seed = Math.imul(seed ^ seedText.charCodeAt(index), 16777619);
  }
  const random = () => {
    seed += STEP;
    let value = seed;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  // 旧版の seed は 32bit に丸めず浮動小数で加算され続けるため、
  // 同じ加算を同じ回数だけ繰り返して状態を一致させる（閉じた式にしない）。
  random.skip = (count) => {
    for (let i = 0; i < count; i += 1) seed += STEP;
  };
  return random;
}

/** Fisher–Yates。source.length - 1 回だけ乱数を消費する。 */
export function shuffle(source, random = Math.random) {
  const next = [...source];
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}
