// 単語帳（5語カード）の進み方。画面から切り離した状態機械。
// 指定範囲の全語を番号順に5語ずつ。前後に移動しただけでは完了にしない。

export const BATCH_SIZE = 5;

export class WordbookSession {
  /** @param {object[]} words 番号順の全語 */
  constructor(words) {
    this.words = [...words].sort((a, b) => a.no - b.no);
    this.batchStart = 0;
    this.marks = {}; // no -> 'known' | 'review'（全体で保持）
    this.#resetRound(null);
  }

  #resetRound(reviewWords) {
    this.reviewWords = reviewWords; // null なら通常の組、配列なら要復習の語だけ
    this.index = 0;
    this.revealed = false;
    this.visited = [];
    this.complete = false;
  }

  /** 記録した進み具合に戻す。見終わった語の次から始まる。 */
  restore({ batchStart, marks, visited }) {
    this.batchStart = batchStart;
    this.marks = marks;
    this.#resetRound(null);
    this.visited = this.batch.filter((w) => visited.includes(w.no)).map((w) => w.no);
    const next = this.batch.findIndex((w) => !this.visited.includes(w.no));
    if (next >= 0) this.index = next; else this.complete = true;
  }

  get batchEnd() { return Math.min(this.batchStart + BATCH_SIZE, this.words.length); }
  get batch() { return this.words.slice(this.batchStart, this.batchEnd); }
  get round() { return this.reviewWords ?? this.batch; }
  get current() { return this.round[this.index]; }
  /** 先頭から今の組までの学習済みの語（累積テスト・単語帳印刷の対象）。 */
  get studied() { return this.words.slice(0, this.batchEnd); }
  get missed() { return this.batch.filter((w) => this.marks[w.no] === 'review'); }
  get reviewedCount() { return this.words.filter((w) => this.marks[w.no]).length; }
  get knownCount() { return this.words.filter((w) => this.marks[w.no] === 'known').length; }
  get isLastBatch() { return this.batchEnd >= this.words.length; }

  move(index) {
    if (index < 0 || index >= this.round.length) return;
    this.index = index;
    this.revealed = false;
  }

  reveal() { this.revealed = true; }

  /** 答えを開いたあとだけ記録できる。この組の未確認の語へ進み、全部確認したら完了。 */
  mark(status) {
    const word = this.current;
    if (!this.revealed || !word) return;
    this.marks = { ...this.marks, [word.no]: status };
    this.visited = [...this.visited, word.no];
    const remaining = this.round.findIndex((w, i) => i > this.index && !this.visited.includes(w.no));
    const earlier = this.round.findIndex((w) => !this.visited.includes(w.no));
    if (remaining >= 0) this.move(remaining);
    else if (earlier >= 0) this.move(earlier);
    else this.complete = true;
  }

  /** 今回の全語をもう一度。 */
  repeatBatch() { this.#resetRound(null); }
  /** 今回の要復習語だけ。 */
  reviewMissed() { const missed = this.missed; if (missed.length) this.#resetRound(missed); }
  nextBatch() {
    if (this.isLastBatch) return;
    this.batchStart = this.batchEnd;
    this.#resetRound(null);
  }
  /** 最終組のあと、最初からやり直す。 */
  restartAll() {
    this.batchStart = 0;
    this.marks = {};
    this.#resetRound(null);
  }
}
