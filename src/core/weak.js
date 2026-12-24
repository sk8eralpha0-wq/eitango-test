// 苦手な語。4択でまちがえた語・スキップした語を教材ごとに集め、4択で正解したら外す。
// キーは教材IDと no の組。端末への保存は progress.js が受け持つ。
export class WeakWords {
  #byDataset = new Map();

  /** 4択などの結果を1語ぶん記録する。 */
  note(dataset, no, ok) {
    const set = this.#byDataset.get(dataset) ?? new Set();
    if (ok) set.delete(no); else set.add(no);
    this.#byDataset.set(dataset, set);
  }

  nos(dataset) { return [...(this.#byDataset.get(dataset) ?? [])]; }
  clear() { this.#byDataset.clear(); }

  /** 苦手な語を教材の順番で返す。 */
  list(dataset, words) {
    const set = this.#byDataset.get(dataset);
    return set?.size ? words.filter((w) => set.has(w.no)) : [];
  }
}
