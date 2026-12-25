// 単語カードのあとの「4択で即チェック」。画面から切り離した状態機械。
// まちがえた語は答えを見せたあと列の最後にもう一度入り、全部正解するまで続く。
// 採点は正解の選択肢との完全一致だけ（部分一致では採点しない）。
import { pickChoices } from './quiz.js';
import { seededRandom } from './random.js';
import { answerOf, canMakeQuiz } from './normalize.js';

/** 正解1問の点：10点 + 連続正解のボーナス（2問目から5点ずつ、最大20点）。 */
export const pointsFor = (combo) => 10 + Math.min(20, 5 * Math.max(0, combo - 1));

/** 選択肢を作れるか（範囲全体に、ちがう答えが4つ以上あるか）。 */
export const canCheck = (pool, direction) => canMakeQuiz(pool, direction);

export class CardCheck {
  /**
   * @param {object[]} words  チェックする語（カードで見た順）
   * @param {object[]} pool   選択肢を作る語（範囲全体）
   * @param {'en-ja'|'ja-en'} direction
   * @param {string} seedKey  選択肢の並びを決める種
   * @param {{distinctPrompts?:boolean, choiceLevel?:string, material?:object[]}} options  pickChoices に渡す
   */
  constructor(words, pool, direction, seedKey, options = {}) {
    this.options = options;
    this.direction = direction;
    this.pool = pool;
    this.random = seededRandom(seedKey);
    this.queue = words.map((word) => this.#item(word));
    this.size = words.length; // 最初に出す語の数（やり直しの分は含めない）
    this.index = 0;
    this.picked = null;
    this.firstTry = new Map(); // no -> true（1回目で正解）| false
    this.combo = 0;
    this.maxCombo = 0;
    this.score = 0;
    this.lastPoints = 0;
  }

  #item(word) {
    return { word, answer: answerOf(word, this.direction), choices: pickChoices(word, this.direction, this.pool, this.random, this.options) };
  }

  get current() { return this.queue[this.index]; }
  get answered() { return this.picked !== null; }
  get complete() { return this.index >= this.queue.length; }
  get correct() { return this.answered && this.picked === this.current.answer; }
  get remaining() { return this.queue.length - this.index; }

  /** 選んだ答えを記録する。1回だけ。返り値は正解かどうか。 */
  answer(choice) {
    if (this.complete || this.answered) return false;
    this.picked = choice;
    const { word } = this.current;
    const ok = choice === this.current.answer;
    if (!this.firstTry.has(word.no)) this.firstTry.set(word.no, ok);
    if (ok) {
      this.combo += 1;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      this.lastPoints = pointsFor(this.combo);
      this.score += this.lastPoints;
    } else {
      this.combo = 0;
      this.lastPoints = 0;
      this.queue.push(this.#item(word)); // まちがえた語は最後にもう一度（選択肢は作り直す）
    }
    return ok;
  }

  next() {
    if (!this.answered) return;
    this.index += 1;
    this.picked = null;
  }

  /** 1回目でまちがえた語の番号。 */
  get missedNos() { return [...this.firstTry].filter(([, ok]) => !ok).map(([no]) => no); }
}
