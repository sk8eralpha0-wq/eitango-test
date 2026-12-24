// 苦手な語。4択でまちがえた語・スキップした語を教材ごとに集め、4択で正解したら外す。
// ページを開いている間だけ覚える（端末にもサーバーにも保存しない）。キーは教材IDと no の組。
export class WeakWords {
  #byDataset = new Map();

  /** 4択などの結果を1語ぶん記録する。 */
  note(dataset, no, ok) {
    const set = this.#byDataset.get(dataset) ?? new Set();
    if (ok) set.delete(no); else set.add(no);
    this.#byDataset.set(dataset, set);
  }

  /** 苦手な語を教材の順番で返す。 */
  list(dataset, words) {
    const set = this.#byDataset.get(dataset);
    return set?.size ? words.filter((w) => set.has(w.no)) : [];
  }
}
