// 教材の文字列をそのまま安全に表示する。
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => MAP[c]);
/** 改行を保つ表示用（CSS の white-space: pre-line と組み合わせる）。 */
export const nl = (value) => `<span class="keep-lines">${esc(value)}</span>`;
