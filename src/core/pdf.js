// 画像だけを置いたPDFを作る（DOM に依存しない部分。追加ライブラリなし）。
const PT_PER_MM = 72 / 25.4;
const num = (v) => String(Math.round(v * 1000) / 1000);

/**
 * @param {{width:number, height:number, items:{image:object, x:number, y:number, width:number, height:number}[]}[]} pages
 *   寸法は mm、x・y は左上から。image = { data: Uint8Array, width, height, bits, filter }（灰色。同じ image は1回だけ入れる）
 * @returns {Uint8Array[]} つなげるとPDFになる（Blob にそのまま渡せる）
 */
export function buildPdf(pages) {
  const encoder = new TextEncoder();
  const parts = [];
  const offsets = [];
  let size = 0;
  const write = (chunk) => { const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk; parts.push(bytes); size += bytes.length; };
  const object = (id, dict, stream) => {
    offsets[id] = size;
    write(`${id} 0 obj\n${stream ? dict.replace(/>>$/, `/Length ${stream.length} >>`) : dict}\n`);
    if (stream) { write('stream\n'); write(stream); write('\nendstream\n'); }
    write('endobj\n');
  };

  write('%PDF-1.4\n');
  write(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // 中身が文字だけではないことを示す行
  const images = [...new Set(pages.flatMap((p) => p.items.map((i) => i.image)))];
  const imageId = (image) => 3 + images.indexOf(image);
  const pageId = (i) => 3 + images.length + i * 2;
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`);
  for (const im of images) {
    object(imageId(im), `<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /${im.color ?? 'DeviceGray'} /BitsPerComponent ${im.bits} /Filter /${im.filter} >>`, im.data);
  }
  pages.forEach((p, i) => {
    const names = p.items.map(({ image }) => `/I${imageId(image)} ${imageId(image)} 0 R`);
    object(pageId(i), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(p.width * PT_PER_MM)} ${num(p.height * PT_PER_MM)}] /Resources << /XObject << ${[...new Set(names)].join(' ')} >> >> /Contents ${pageId(i) + 1} 0 R >>`);
    const draw = p.items.map((it) => `q ${num(it.width * PT_PER_MM)} 0 0 ${num(it.height * PT_PER_MM)} ${num(it.x * PT_PER_MM)} ${num((p.height - it.y - it.height) * PT_PER_MM)} cm /I${imageId(it.image)} Do Q`).join('\n');
    object(pageId(i) + 1, '<< >>', encoder.encode(draw));
  });
  const start = size;
  const count = offsets.length;
  write(`xref\n0 ${count}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  write(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return parts;
}

/** RGBA を16段階の灰色にし、2画素を1バイトに詰める（文字と罫線には十分で、小さくなる）。 */
export function packGray4(rgba, width, height) {
  const stride = Math.ceil(width / 2);
  const out = new Uint8Array(stride * height);
  for (let y = 0, i = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1, i += 4) {
      const gray = Math.round((rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114) / 17);
      out[y * stride + (x >> 1)] |= x & 1 ? gray : gray << 4;
    }
  }
  return out;
}
