// 続きから再開するための記録。この端末のブラウザーの中（localStorage）だけに置き、外部には送らない。
// 残すのは、途中のカード・4択テストの進み具合と苦手な語の番号だけ。名前などは扱わない。
import { packIds, unpackIds } from './share.js';
import { BATCH_SIZE } from './wordbook.js';

const KEY = 'eitango-progress-1';
const LIMIT = 20; // 古い範囲の記録から消す

export class ProgressStore {
  /** @param {Storage|null} storage 使えない環境では null（記録しないだけで、ほかは動く） */
  constructor(storage) { this.storage = storage; }

  #read() {
    try {
      const data = JSON.parse(this.storage?.getItem(KEY) ?? '{}');
      return { entries: Array.isArray(data?.entries) ? data.entries.filter((e) => e && typeof e.id === 'string' && typeof e.hash === 'string') : [], weak: data?.weak && typeof data.weak === 'object' ? data.weak : {} };
    } catch { return { entries: [], weak: {} }; }
  }

  #write(data) {
    try { this.storage?.setItem(KEY, JSON.stringify(data)); } catch { /* 容量不足など。記録できなくても学習は続けられる */ }
  }

  get(id) { return this.#read().entries.find((e) => e.id === id) ?? null; }
  /** いちばん新しい記録。test は条件（省略可）。 */
  latest(test = () => true) { return this.#read().entries.find(test) ?? null; }

  /** 記録を先頭に置く。entry = { id, kind, hash, … }。4択テストは、同じ範囲では新しい1つだけ残す。 */
  put(entry) {
    const data = this.#read();
    data.entries = [entry, ...data.entries.filter((e) => e.id !== entry.id && !(entry.kind === 'test' && e.kind === 'test' && e.cards === entry.cards))].slice(0, LIMIT);
    this.#write(data);
  }

  remove(id) {
    const data = this.#read();
    if (!data.entries.some((e) => e.id === id)) return;
    data.entries = data.entries.filter((e) => e.id !== id);
    this.#write(data);
  }

  get weak() { return this.#read().weak; }
  setWeak(dataset, nos) {
    const data = this.#read();
    if (nos.length) data.weak[dataset] = packIds(nos); else delete data.weak[dataset];
    this.#write(data);
  }

  get empty() { const d = this.#read(); return !d.entries.length && !Object.keys(d.weak).length; }
  clear() { try { this.storage?.removeItem(KEY); } catch { /* 使えない環境 */ } }
}

/**
 * カードの進み具合を記録用にする。まだ何もしていない、または全部終わったときは null。
 * done は、今の組を4択まで終えたか。終えていれば次の組から再開する。1回の語数も、続きの位置の一部として残す。
 */
export function packCards(session, done) {
  const last = done && session.isLastBatch;
  const batchStart = done ? session.batchEnd : session.batchStart;
  const visited = done ? [] : session.visited;
  if (last || (!batchStart && !visited.length)) return null;
  const nos = (status) => session.words.filter((w) => session.marks[w.no] === status).map((w) => w.no);
  return { batchStart, size: session.batchSize, visited, known: packIds(nos('known')), review: packIds(nos('review')) };
}

/** 記録からカードを戻す。範囲に合わない値は使わない。 */
export function unpackCards(session, saved) {
  const nos = session.words.map((w) => w.no);
  const start = Number(saved.batchStart);
  if (!Number.isInteger(start) || start < 0 || start >= nos.length) return false;
  // 語数の記録がないのは、5語ずつに決まっていたころの記録
  session.batchSize = Number.isInteger(saved.size) && saved.size > 0 ? Math.min(saved.size, nos.length) : BATCH_SIZE;
  const marks = {};
  for (const status of ['known', 'review']) for (const no of unpackIds(saved[status], nos)) marks[no] = status;
  session.restore({ batchStart: start, marks, visited: Array.isArray(saved.visited) ? saved.visited : [] });
  return true;
}
