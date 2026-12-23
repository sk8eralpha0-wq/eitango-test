// QRコードを作る（外部サービスもパッケージも使わない）。バイトモード・誤り訂正レベルM・型番1〜12。
// 使い方：qrMatrix('https://…') → true（黒）/ false（白）の正方行列。

// [1ブロックの誤り訂正語数, [ブロック数, データ語数], …]（JIS X 0510 / ISO 18004 のレベルM）
const BLOCKS = [null,
  [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]], [16, [4, 27]],
  [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]],
  [30, [1, 50], [4, 51]], [22, [6, 36], [2, 37]]];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58]];

const EXP = new Uint8Array(510);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** リード・ソロモン符号の誤り訂正語。 */
function errorWords(data, size) {
  let gen = [1];
  for (let i = 0; i < size; i += 1) {
    const g = [...gen, 0];
    gen.forEach((c, j) => { g[j + 1] ^= mul(c, EXP[i]); });
    gen = g;
  }
  const rest = [...data, ...Array(size).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const f = rest[i];
    if (f) gen.forEach((c, j) => { rest[i + j] ^= mul(c, f); });
  }
  return rest.slice(data.length);
}

const groupsOf = (version) => BLOCKS[version].slice(1);
const capacity = (version) => groupsOf(version).reduce((n, [count, size]) => n + count * size, 0);

function codewords(bytes, version) {
  const bits = [];
  const put = (value, length) => { for (let i = length - 1; i >= 0; i -= 1) bits.push((value >> i) & 1); };
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  bytes.forEach((b) => put(b, 8));
  const total = capacity(version) * 8;
  put(0, Math.min(4, total - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity(version); pad ^= 0xec ^ 0x11) data.push(pad);

  const blocks = [];
  let at = 0;
  for (const [count, size] of groupsOf(version)) {
    for (let i = 0; i < count; i += 1) { blocks.push(data.slice(at, at + size)); at += size; }
  }
  const ecc = blocks.map((b) => errorWords(b, BLOCKS[version][0]));
  const interleave = (list) => {
    const out = [];
    for (let i = 0; i < Math.max(...list.map((b) => b.length)); i += 1) for (const b of list) if (i < b.length) out.push(b[i]);
    return out;
  };
  return [...interleave(blocks), ...interleave(ecc)];
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** BCH符号（形式情報・型番情報）。 */
function bch(value, poly, length) {
  const degree = 31 - Math.clz32(poly);
  let rest = value << degree;
  for (let i = length - 1; i >= degree; i -= 1) if ((rest >> i) & 1) rest ^= poly << (i - degree);
  return (value << degree) | rest;
}

function penalty(m) {
  const n = m.length;
  let score = 0;
  let dark = 0;
  for (const get of [(i, j) => m[i][j], (i, j) => m[j][i]]) {
    for (let i = 0; i < n; i += 1) {
      let run = 0;
      let line = '';
      for (let j = 0; j < n; j += 1) {
        run = j && get(i, j) === get(i, j - 1) ? run + 1 : 1;
        if (run === 5) score += 3; else if (run > 5) score += 1;
        line += get(i, j) ? '1' : '0';
      }
      for (let j = 0; j <= n - 11; j += 1) if (['10111010000', '00001011101'].includes(line.slice(j, j + 11))) score += 40;
    }
  }
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (m[r][c]) dark += 1;
      if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  let version = 1;
  while (version < BLOCKS.length && bytes.length + (version < 10 ? 2 : 3) > capacity(version)) version += 1;
  if (version === BLOCKS.length) throw new Error('QRコードにするには長すぎます');

  const n = 17 + version * 4;
  const m = Array.from({ length: n }, () => Array(n).fill(false));
  const fixed = Array.from({ length: n }, () => Array(n).fill(false));
  const set = (r, c, on) => { if (r >= 0 && c >= 0 && r < n && c < n) { m[r][c] = !!on; fixed[r][c] = true; } };

  for (let i = 0; i < n; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [r0, c0] of [[3, 3], [3, n - 4], [n - 4, 3]]) {
    for (let r = -4; r <= 4; r += 1) for (let c = -4; c <= 4; c += 1) { const d = Math.max(Math.abs(r), Math.abs(c)); set(r0 + r, c0 + c, d !== 2 && d !== 4); }
  }
  const spots = ALIGN[version];
  for (const r0 of spots) {
    for (const c0 of spots) {
      if ((r0 === 6 && (c0 === 6 || c0 === n - 7)) || (c0 === 6 && r0 === n - 7)) continue;
      for (let r = -2; r <= 2; r += 1) for (let c = -2; c <= 2; c += 1) set(r0 + r, c0 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    }
  }
  const format = (mask) => {
    const bits = bch(mask, 0x537, 15) ^ 0x5412; // レベルMは上位2ビットが00
    const bit = (i) => (bits >> i) & 1;
    for (let i = 0; i < 6; i += 1) set(i, 8, bit(i));
    set(7, 8, bit(6)); set(8, 8, bit(7)); set(8, 7, bit(8));
    for (let i = 9; i < 15; i += 1) set(8, 14 - i, bit(i));
    for (let i = 0; i < 8; i += 1) set(8, n - 1 - i, bit(i));
    for (let i = 8; i < 15; i += 1) set(n - 15 + i, 8, bit(i));
    set(n - 8, 8, 1);
  };
  format(0); // 場所の確保
  if (version >= 7) {
    const bits = bch(version, 0x1f25, 18);
    for (let i = 0; i < 18; i += 1) {
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, (bits >> i) & 1); set(b, a, (bits >> i) & 1);
    }
  }

  const stream = codewords(bytes, version).flatMap((w) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (w >> i) & 1));
  let at = 0;
  let up = true; // 右端の列の組は下から上へ、以後は交互
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < n; v += 1) {
      const row = up ? n - 1 - v : v;
      for (const c of [right, right - 1]) if (!fixed[row][c]) { m[row][c] = !!stream[at]; at += 1; }
    }
    up = !up;
  }

  const flip = (mask) => { for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (!fixed[r][c] && MASKS[mask](r, c)) m[r][c] = !m[r][c]; };
  let best = 0;
  let least = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    flip(mask); format(mask);
    const p = penalty(m);
    if (p < least) { least = p; best = mask; }
    flip(mask);
  }
  flip(best); format(best);
  return m;
}

/** 行列をSVGにする。まわりに規格どおり4マスの余白を付ける。 */
export function qrSvg(text, title = 'QRコード') {
  const m = qrMatrix(text);
  const size = m.length + 8;
  const d = m.flatMap((row, r) => row.map((on, c) => (on ? `M${c + 4} ${r + 4}h1v1h-1z` : ''))).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${title}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path fill="#000" d="${d}"/></svg>`;
}
