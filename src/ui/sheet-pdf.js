// 画面の用紙（HTML）をそのまま画像にして、B4横に2枚ずつ並べたPDFを作る。すべて端末の中で行い、外部には送らない。
import { buildPdf, packGray4 } from '../core/pdf.js';
import { A4, B4_LANDSCAPE, HALF_SCALE, halfPosition } from '../core/print.js';

const DPI = 300;
const CSS_PX_PER_MM = 96 / 25.4;

/** 画面の操作を止めないように、いったん手を離す。setTimeout は、ほかのアプリに切り替えている間は大きく遅れるので使わない。 */
const breathe = () => new Promise((next) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); next(); };
  port2.postMessage(null);
});

/** 今のページのスタイル。SVGの中でも同じ見た目にする。 */
const cssText = () => [...document.styleSheets].flatMap((s) => [...s.cssRules]).map((r) => r.cssText).join('\n');

/** A4の用紙1枚のHTMLを、canvas に描く。 */
async function drawPaper(html, css, canvas) {
  const paper = document.createElement('div');
  paper.className = 'paper paper-image';
  // Safari は、SVGの拡大（viewBox）を QRコードなど位置を指定した部分にあてはめない。CSS の zoom で大きくする
  paper.style.zoom = String(canvas.width / (A4.width * CSS_PX_PER_MM));
  paper.innerHTML = html;
  const style = document.createElement('style');
  style.textContent = css;
  paper.prepend(style);
  const xhtml = new XMLSerializer().serializeToString(paper);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.width}" height="${canvas.height}"><foreignObject x="0" y="0" width="${canvas.width}" height="${canvas.height}">${xhtml}</foreignObject></svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return ctx;
}

async function encode(ctx, canvas) {
  const { width, height } = canvas;
  if (typeof CompressionStream === 'function') {
    const gray = packGray4(ctx.getImageData(0, 0, width, height).data, width, height);
    const packed = new Response(new Blob([gray]).stream().pipeThrough(new CompressionStream('deflate')));
    return { width, height, bits: 4, filter: 'FlateDecode', data: new Uint8Array(await packed.arrayBuffer()) };
  }
  // 古いブラウザー：JPEGにする
  const blob = await new Promise((done, fail) => { canvas.toBlob((b) => (b ? done(b) : fail(new Error('画像を作れませんでした。'))), 'image/jpeg', 0.92); });
  return { width, height, bits: 8, color: 'DeviceRGB', filter: 'DCTDecode', data: new Uint8Array(await blob.arrayBuffer()) };
}

/**
 * @param {(string|null)[][]} sheets B4の1枚ごとに [左の用紙, 右の用紙]
 * @param {(done:number, total:number)=>boolean} onProgress false を返すと中止する
 * @returns {Promise<Blob|null>}
 */
export async function makeB4Pdf(sheets, onProgress) {
  const css = cssText();
  const canvas = document.createElement('canvas');
  const px = (mm) => Math.round((mm * HALF_SCALE * DPI) / 25.4);
  Object.assign(canvas, { width: px(A4.width), height: px(A4.height) });
  const images = new Map(); // 左右に同じ用紙を並べるときは、画像を1つにする
  const pages = [];
  for (const [i, sheet] of sheets.entries()) {
    if (!onProgress(i, sheets.length)) return null;
    const items = [];
    for (const [side, html] of sheet.entries()) {
      if (html === null) continue;
      if (!images.has(html)) images.set(html, await encode(await drawPaper(html, css, canvas), canvas));
      items.push({ image: images.get(html), ...halfPosition(side) });
    }
    pages.push({ ...B4_LANDSCAPE, items });
    images.clear();
    await breathe();
  }
  canvas.width = 0; // iPhone では大きな canvas のメモリーが残りやすい
  return onProgress(sheets.length, sheets.length) ? new Blob(buildPdf(pages), { type: 'application/pdf' }) : null;
}
