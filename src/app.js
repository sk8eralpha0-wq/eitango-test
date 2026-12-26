// 画面。状態を1か所に持ち、変更のたびに今の画面を描き直す。
// 出題・採点・範囲・改ページの規則は src/core/ にあり、ここでは使うだけ。
import { DATASETS, datasetInfo, LEVELS, ALL_LEVELS, SCHOOL_GRADES, ALL_GRADES, sectionsOf, createLibrary, fetchLoader, hasPronunciation, integratedVolumeOf, groupSections, targetParts } from './core/datasets.js';
import { START_TOOL, datasetOfInput, planFromInput } from './core/webmcp.js';
import { defaultScope, selectPool, plannedCount, rangeLabel, sortedUnique } from './core/range.js';
import { canMakeQuiz, promptOf, REQUIRED_CHOICES } from './core/normalize.js';
import { WeakWords } from './core/weak.js';
import { resultText } from './core/result.js';
import { ProgressStore, packCards, unpackCards } from './core/progress.js';
import { makeQuiz, makeFocusedQuiz, testKey, wordbookKey, isCorrectChoice, retryItems, wordBank, normalizeTestNumber, newTestNumber, DEFAULT_TEST_NUMBER } from './core/quiz.js';
import { WordbookSession, BATCH_SIZE, ALL_LIMIT, batchChoices, resolveBatchSize } from './core/wordbook.js';
import { paginateWords, pairColumns, balanceLastPage, paginateTest, pairSheets, faceSheets } from './core/print.js';
import { makeB4Pdf } from './ui/sheet-pdf.js';
import { CHOICE_LEVELS, DEFAULT_CHOICE_LEVEL, choiceLevelInfo } from './core/choices.js';
import { PUBLIC_URL, unpackIds, decodeShare, encodeShare, shareBase, sharedChoiceLevel, sharedDataset } from './core/share.js';
import { qrSvg } from './core/qr.js';
import { esc, nl } from './ui/html.js';
import { tx, fitWords } from './ui/wrap.js';
import { sounds, speak, stopSpeaking, onVoiceReady, hasEnglishVoice } from './ui/feedback.js';
import { CardCheck, canCheck, pointsFor } from './core/check.js';

const weak = new WeakWords(); // 4択でまちがえた語
const progress = new ProgressStore((() => { try { return window.localStorage; } catch { return null; } })());
const library = createLibrary(fetchLoader(document.baseURI));
const QUICK_COUNTS = [10, 20, 30, 50];
const app = document.getElementById('app');
const $print = { test: document.getElementById('print-test'), wordbook: document.getElementById('print-wordbook') };

const state = {
  screen: 'setup', // setup | quiz | result | wordbook | testPreview | share（配る画面）| linked（配られたリンクの入口）
  mode: window.matchMedia('(max-width: 640px)').matches ? 'student' : 'teacher', // 設定画面の使い方。スマホでは生徒向けから始める
  linked: false, // 配られたリンクで開いているか
  recent: null, // 前回の続き（練習する画面の上に出す）
  clearAsk: false, // 記録を消す前の確認
  notice: '', // リンクを開けなかったときのお知らせ
  practiceNumber: newTestNumber(), // 生徒が自分で練習するときの番号（毎回ちがう問題にする）
  dataset: 'base',
  words: [],
  sections: [],
  scope: null,
  direction: 'en-ja',
  requested: 10, // number | 'all'
  testNumber: DEFAULT_TEST_NUMBER,
  pronunciation: false,
  choiceLevel: DEFAULT_CHOICE_LEVEL, // 4択の難易度 easy | normal | hard
  printOutput: 'both', // questions | both | answers
  printHint: 'none', // none | wordbank
  paper: 'A4', // 印刷する用紙。A4 | B4（A4を2枚ずつ並べたPDF）
  pdf: null, // 作ったB4のPDF { working, done, total, blob, url, name, error }
  run: null, // テストの進行
  cardSize: BATCH_SIZE, // 単語カードで1回に覚える語数 number | 'all'（開いている間だけ）
  wordbook: null, // { session, preview, mode, page, pages, pagesReady }
  preview: null, // テスト用紙の確認画面 { items, bank }
  message: '',
};

// ---------- 派生値 ----------
const pool = () => selectPool(state.words, state.scope);
const count = () => plannedCount(state.requested, pool().length);
const isStudent = () => state.linked || state.mode === 'student';
const testNo = () => normalizeTestNumber(state.mode === 'student' && !state.linked ? state.practiceNumber : state.testNumber);
const label = () => rangeLabel(state.scope, state.sections);
const info = () => datasetInfo(state.dataset);
/** 4択の作り方。誤答の選び方は教材と難易度で決まる。 */
const quizOptions = () => ({ distinctPrompts: info().distinctPrompts, choiceLevel: state.choiceLevel, material: state.words });
const weakWords = () => weak.list(state.dataset, state.words);
const showPron = () => state.pronunciation && hasPronunciation(state.dataset);
const dirLabel = (d = state.direction) => (d === 'en-ja' ? '英語 → 日本語' : '日本語 → 英語');

// ---------- 続きから再開（この端末の中だけに記録） ----------
/** 同じ範囲・向きのカードを見分ける名前。 */
const cardsId = () => `cards|${encodeShare({ scope: state.scope, direction: state.direction, requested: 'all' })}`;

/** 端末に残した苦手な語を戻す（教材を開くたびに、その教材ぶんだけ）。 */
function restoreWeak(dataset, words) {
  if (weak.nos(dataset).length) return;
  for (const no of unpackIds(progress.weak[dataset], words.map((w) => w.no))) weak.note(dataset, no, false);
}

function noteWeak(no, ok) {
  weak.note(state.dataset, no, ok);
  progress.setWeak(state.dataset, weak.nos(state.dataset));
}

/** 画面が変わるたびに、途中の進み具合を残す。終わったら記録を消す。 */
function saveProgress() {
  const wb = state.wordbook;
  const run = state.run;
  if (state.screen === 'wordbook' && !wb.weak && !wb.preview) {
    const s = wb.session;
    const done = !!s.reviewWords || (s.complete && (!wb.check || wb.check.complete));
    const saved = packCards(s, done);
    if (saved) progress.put({ id: wb.id, kind: 'cards', hash: wb.hash, total: s.words.length, score: wb.totalScore ?? 0, combo: wb.bestCombo ?? 0, ...saved });
    else if (done) progress.remove(wb.id);
  } else if (state.screen === 'quiz' && run.origin.type === 'test' && !run.origin.retry) {
    const choices = run.results.map((r) => r.choice);
    const answered = choices.filter((c) => c !== null).length;
    if (answered && answered < choices.length) {
      progress.put({ id: run.id, kind: 'test', cards: cardsId(), hash: run.hash, total: choices.length, choices: choices.slice(0, answered), score: run.score ?? 0, combo: run.combo ?? 0, maxCombo: run.maxCombo ?? 0 });
    } else if (answered) progress.remove(run.id);
  } else if (state.screen === 'result' && run.origin.type === 'test' && !run.origin.retry) progress.remove(run.id);
}

/** いま選んでいる範囲・難易度の続き。リンクのテストは、問題まで同じものだけ。 */
function resumable() {
  if (!pool().length) return {};
  const id = cardsId();
  return {
    cards: progress.get(id),
    test: state.linked ? progress.get(`test|${shareHash()}`) : progress.latest((e) => e.kind === 'test' && e.cards === id && sharedChoiceLevel(e.hash) === state.choiceLevel),
  };
}

const resumeText = (e) => (e.kind === 'cards' ? `${Math.min(e.batchStart + e.visited.length, e.total - 1) + 1}語目から・全${e.total}語` : `${e.choices.length + 1}問目から・全${e.total}問`);

/** 前回の続きを1つ選び、教材を読み込んで見出しを用意する。 */
async function findRecent() {
  state.recent = null;
  const entry = progress.latest();
  if (!entry) return;
  try {
    const words = await library.load(sharedDataset(entry.hash));
    const { scope, direction } = decodeShare(entry.hash, words);
    state.recent = { entry, title: `${datasetInfo(scope.dataset).label}・${rangeLabel(scope, sectionsOf(words))}`, direction };
  } catch { progress.remove(entry.id); }
}

/** 記録した条件に戻して、続きを開く。 */
async function resume(entry) {
  if (!entry) return;
  const words = await library.load(sharedDataset(entry.hash));
  const { testNumber, ...saved } = decodeShare(entry.hash, words);
  if (!state.linked) {
    Object.assign(state, { ...saved, dataset: saved.scope.dataset, words, sections: sectionsOf(words) });
    if (state.mode === 'student') state.practiceNumber = testNumber; else state.testNumber = testNumber;
    restoreWeak(state.dataset, words);
  }
  if (entry.kind === 'cards') {
    openWordbook(false, entry);
    return;
  }
  const n = count();
  const key = testKey(state.scope, state.direction, n, testNumber);
  const quiz = makeQuiz(pool(), n, key, state.direction, quizOptions());
  newRun(quiz.items, key, { type: 'test', direction: state.direction }, testNumber);
  const { run } = state;
  entry.choices.slice(0, n - 1).forEach((choice, i) => { Object.assign(run.results[i], { choice, correct: isCorrectChoice(choice, run.results[i].item) }); });
  Object.assign(run, { index: Math.min(entry.choices.length, n - 1), score: entry.score, combo: entry.combo, maxCombo: entry.maxCombo });
  render({ focusMain: true });
}

// ---------- 状態の変更 ----------
async function selectDataset(id) {
  state.message = '読み込み中…';
  render();
  const words = await library.load(id);
  restoreWeak(id, words);
  state.dataset = id;
  state.words = words;
  state.sections = sectionsOf(words);
  // 教材を変えると先頭区分・1〜40・10問、学年・レベルは全選択。方向とテスト番号は保持。
  state.scope = defaultScope(id, words);
  state.requested = 10;
  state.message = '';
  render();
}

/** 配られたリンクを開く。リンクでなければ false。 */
async function openLink() {
  let dataset;
  try {
    dataset = sharedDataset(location.hash);
    if (!dataset) return false;
    const words = await library.load(dataset);
    Object.assign(state, { ...decodeShare(location.hash, words), dataset, words, sections: sectionsOf(words) });
    restoreWeak(dataset, words);
    if (!pool().length) throw new Error('リンクの範囲に単語がありません。');
  } catch (error) {
    state.notice = `${error.message} 先生にリンクを確認するか、下で範囲を選んでください。`;
    Object.assign(state, { linked: false, mode: 'student', screen: 'setup', run: null, wordbook: null, preview: null });
    await selectDataset('base');
    return true;
  }
  state.linked = true;
  state.notice = '';
  goSetup();
  return true;
}

/** 配られたリンクをやめて、自分で範囲を選ぶ。 */
function leaveLink() {
  history.replaceState(null, '', location.pathname + location.search);
  Object.assign(state, { linked: false, mode: 'student' });
  goSetup();
}

function goSetup() {
  // リンクで選んだ語だけの範囲は、設定画面では選べないので、ふつうの範囲に戻す
  if (!state.linked && state.scope?.rangeMode === 'list') state.scope = defaultScope(state.dataset, state.words);
  state.screen = state.linked ? 'linked' : 'setup';
  state.run = null;
  state.wordbook = null; // 設定へ戻ると単語帳の進捗はリセット
  state.preview = null;
  state.clearAsk = false;
  cancelAuto();
  render({ focusMain: true });
  if (!state.linked) findRecent().then(() => { if (state.screen === 'setup') render(); });
}

function newRun(items, seedKey, origin, number = testNo()) {
  lastSpoken = ''; // 開き直したときも、最初の単語を読む
  const hash = shareHash(number); // 続きから再開するときに使う条件
  state.run = {
    id: `test|${hash}`, hash, number, items, seedKey, origin, index: 0, picked: null,
    results: items.map((item) => ({ item, choice: null, correct: null })),
  };
  state.screen = 'quiz';
}

function startTest() {
  const words = pool();
  if (!canMakeQuiz(words, state.direction)) return;
  if (state.mode === 'student' && !state.linked) state.practiceNumber = newTestNumber();
  const n = count();
  const key = testKey(state.scope, state.direction, n, testNo());
  newRun(makeQuiz(words, n, key, state.direction, quizOptions()).items, key, { type: 'test', direction: state.direction });
  render({ focusMain: true });
}

function startWordbookTest() {
  const studied = state.wordbook.session.studied;
  if (!canMakeQuiz(studied, state.direction)) return;
  const key = wordbookKey(state.dataset, state.direction, testNo(), studied);
  newRun(makeQuiz(studied, studied.length, key, state.direction, quizOptions()).items, key, { type: 'wordbook', direction: state.direction, size: studied.length });
  render({ focusMain: true });
}

/** 苦手な語だけのカード。4択の誤答は教材全体から選ぶ。 */
function openWeakCards() {
  const words = weakWords();
  if (!words.length) return;
  const guide = ['setup', 'linked'].includes(state.screen) ? 'start' : null; // カードの続きで開くときは説明を省く
  state.run = null;
  lastSpoken = '';
  state.wordbook = { session: new WordbookSession(words, resolveBatchSize(state.cardSize, words.length)), guide, preview: false, mode: 'list', page: 0, pages: null, weak: true };
  state.screen = 'wordbook';
  render({ focusMain: true });
}

/** 苦手な語だけの4択テスト。毎回ちがう順番にする。 */
function startWeakTest() {
  const words = weakWords();
  if (!words.length) return;
  const key = `weak|${state.dataset}|${state.direction}|${newTestNumber()}`;
  state.wordbook = null;
  newRun(makeFocusedQuiz(words, state.words, key, state.direction, quizOptions()).items, key, { type: 'weak', direction: state.direction });
  render({ focusMain: true });
}

function answer(choice) {
  const run = state.run;
  const result = run.results[run.index];
  if (result.choice !== null) return; // 1回で確定
  result.choice = choice;
  result.correct = isCorrectChoice(choice, result.item);
  noteWeak(result.item.word.no, result.correct);
  if (result.correct) {
    run.combo = (run.combo ?? 0) + 1;
    run.maxCombo = Math.max(run.maxCombo ?? 0, run.combo);
    run.lastPoints = pointsFor(run.combo);
    run.score = (run.score ?? 0) + run.lastPoints;
    sfx('correct', run.combo);
  } else {
    run.combo = 0;
    run.lastPoints = 0;
    sfx('wrong');
  }
  startAuto(result.correct ? AUTO_MS.ok : AUTO_MS.ng, () => { if (state.screen === 'quiz' && state.run === run) next(); });
  render({ focus: 'next' });
}

// ---------- 自動で次へ ----------
// 正解は短く、まちがえたときは正解を読む時間をとる。残り時間はバーで見せ、「止める」で待たせられる。
const AUTO_MS = { ok: 1500, ng: 3500, flash: 1500 };
let auto = null; // { timer, start, ms }
function startAuto(ms, fn) {
  cancelAuto();
  auto = { start: performance.now(), ms };
  const mine = auto;
  auto.timer = setTimeout(() => { if (auto === mine) { auto = null; fn(); } }, ms);
}
function cancelAuto() { clearTimeout(auto?.timer); auto = null; }
const holdAuto = cancelAuto;
/** 次へ進むまでの残り時間。描き直しても途中から続く。 */
const autoBar = () => (auto ? `<i class="auto-bar" aria-hidden="true"><i style="animation-duration:${auto.ms}ms;animation-delay:-${Math.round(performance.now() - auto.start)}ms"></i></i>` : '');
/** 「次へ」と「止める」。止めたあとは「次へ」だけになる。 */
const nextButtons = (action, text, key) => `<div class="fc-next-row${auto ? ' has-auto' : ''}">
    ${auto ? btn('hold-auto', '止める', { cls: 'secondary big' }) : ''}
    ${btn(action, text, { cls: 'primary big fc-next', key })}
  </div>`;

function next() {
  cancelAuto();
  const run = state.run;
  if (run.index >= run.items.length - 1) { state.screen = 'result'; sfx('finish'); render({ focusMain: true }); return; }
  run.index += 1;
  render({ focus: 'choice-0' });
}

function skip() {
  const run = state.run;
  const result = run.results[run.index];
  result.choice = '';
  result.correct = false;
  noteWeak(result.item.word.no, false);
  run.combo = 0;
  next();
}

function retry() {
  const run = state.run;
  const items = retryItems(run.results, run.seedKey);
  if (!items.length) return;
  newRun(items, run.seedKey, { ...run.origin, retry: true }, run.number);
  render({ focusMain: true });
}

/** 同じ範囲・向き・問題数で、番号だけを変えた新しい問題。配られた番号や設定の番号は変えない。 */
function startAnother() {
  const words = pool();
  if (!canMakeQuiz(words, state.direction)) return;
  const number = newTestNumber();
  const n = count();
  const key = testKey(state.scope, state.direction, n, number);
  newRun(makeQuiz(words, n, key, state.direction, quizOptions()).items, key, { type: 'test', direction: state.direction }, number);
  render({ focusMain: true });
}

function resultMessage() {
  const run = state.run;
  const { type, retry: again, direction } = run.origin;
  const now = new Date();
  return resultText({
    title: `英単語テストの結果${again ? '（再挑戦）' : ''}`,
    lines: [
      `日付：${now.getMonth() + 1}月${now.getDate()}日`,
      `教材：${info().label}`,
      `範囲：${type === 'weak' ? '苦手な語' : type === 'wordbook' ? `${label()}（カードで見た${run.origin.size}語）` : label()}`,
      `向き：${dirLabel(direction)}`,
      `4択の難易度：${choiceLevelInfo(state.choiceLevel).label}`,
      ...(type === 'test' ? [`テスト番号：${run.number}`] : []),
    ],
    results: run.results,
  });
}

async function copyResult() {
  const box = document.getElementById('result-text');
  const status = document.getElementById('result-status');
  try {
    await navigator.clipboard.writeText(box.value);
    status.textContent = 'コピーしました。LINEなどに貼り付けて、先生に送れます。';
  } catch {
    box.hidden = false;
    box.focus();
    box.select();
    status.textContent = 'コピーできませんでした。選択されている文章を、手動でコピーしてください。';
  }
}

function openWordbook(preview = false, saved = null) {
  const words = pool();
  if (!words.length) return;
  lastSpoken = '';
  const session = new WordbookSession(words, resolveBatchSize(state.cardSize, words.length));
  state.wordbook = { session, guide: preview || saved ? null : 'start', // 新しく始めるときは、語数と使い方の画面から
    id: cardsId(), hash: shareHash(), preview, fromSetup: preview, mode: 'list', page: 0, pages: null };
  if (saved && unpackCards(session, saved)) {
    state.cardSize = session.batchSize;
    Object.assign(state.wordbook, { totalScore: saved.score, bestCombo: saved.combo });
    if (session.complete) startCheck(); // 組を見終えて4択の途中だったときは、4択のはじめから
  }
  state.screen = 'wordbook';
  render({ focusMain: true });
}

function openTestPreview() {
  const words = pool();
  if (!words.length) return;
  const n = count();
  const key = testKey(state.scope, state.direction, n, testNo());
  // 印刷では選択肢を使わないので、出題順だけを作る（1語でも印刷できる）。
  const items = makeQuiz(words, n, key, state.direction, quizOptions()).items;
  state.preview = { items, bank: wordBank(items, key) };
  state.screen = 'testPreview';
  render({ focusMain: true });
}

function printTest() {
  const pv = state.preview;
  if (!pv) return;
  $print.test.innerHTML = renderTestPrint(pv.items, pv.bank);
  printNow('test');
}

/** 印刷の確認画面を開いているか。 */
const previewing = () => state.screen === 'testPreview' || (state.screen === 'wordbook' && !!state.wordbook?.preview);

// ---------- B4（A4を2枚ずつ）のPDF ----------
// スマホのブラウザーは印刷の用紙サイズの指定に従わないことがあるので、大きさの決まったPDFを端末の中で作る。
function clearPdf() {
  if (state.pdf?.url) URL.revokeObjectURL(state.pdf.url);
  state.pdf = null; // 作成中のものは、次のページへ進むところで止まる
}

/** B4の1枚ごとの [左, 右]。いま確認している用紙から作る。 */
function b4Sheets() {
  if (state.screen === 'testPreview') {
    const pv = state.preview;
    const key = `${state.printOutput}|${state.printHint}`;
    if (pv.b4?.key !== key) { // 実測は設定が変わったときだけ
      const pages = testPages(pv.items, pv.bank);
      pv.b4 = { key, sheets: state.printOutput === 'both' ? faceSheets(...pages) : pairSheets(pages) };
    }
    return pv.b4.sheets;
  }
  const wb = state.wordbook;
  return pairSheets([wb.pages.map((p, i) => sheetHtml(p, wb.mode, i, wb.pages.length))]);
}

async function makePdf() {
  clearPdf();
  const kind = state.screen === 'testPreview' ? { questions: 'テスト', both: 'テストと解答', answers: 'テストの解答' }[state.printOutput]
    : state.wordbook.mode === 'list' ? '範囲表' : '練習プリント';
  const job = { working: true, done: 0, total: 0, name: `${`英単語${kind}_${info().label}_${label()}`.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80)}_B4.pdf` };
  state.pdf = job;
  render();
  try {
    const blob = await makeB4Pdf(b4Sheets(), (done, total) => {
      Object.assign(job, { done, total });
      const status = document.getElementById('pdf-status');
      if (state.pdf === job && status) status.textContent = pdfStatus();
      return state.pdf === job;
    });
    if (!blob || state.pdf !== job) return;
    Object.assign(job, { working: false, blob, url: URL.createObjectURL(blob) });
  } catch (error) {
    console.error(error);
    if (state.pdf !== job) return;
    Object.assign(job, { working: false, error: true });
  }
  render({ focus: 'pdf-ready' });
}

const pdfFile = () => new File([state.pdf.blob], state.pdf.name, { type: 'application/pdf' });
const canSharePdf = () => { try { return !!navigator.canShare?.({ files: [pdfFile()] }); } catch { return false; } };

function pdfStatus() {
  const { working, done, total, error, blob } = state.pdf ?? {};
  if (working) return total ? `PDFを作っています… ${Math.min(done + 1, total)} / ${total}枚` : 'PDFを作っています…';
  if (error) return 'PDFを作れませんでした。もう一度押すか、範囲を小さくしてください。';
  return blob ? `B4のPDFができました（${total}枚）。` : '';
}

/** 共有メニュー（iPhone・Android）を開く。その中の「プリント」や印刷アプリで印刷できる。 */
async function sharePdf() {
  try { await navigator.share({ files: [pdfFile()] }); } catch (error) {
    const status = document.getElementById('pdf-status');
    if (error.name !== 'AbortError' && status) status.textContent = '共有メニューを開けませんでした。「PDFを開く」から印刷してください。';
  }
}

/** 用紙の大きさの選択と、B4のときのPDFのボタン。 */
function paperOptions(ready = true) {
  const b4 = state.paper === 'B4';
  const { working, blob, url, name } = state.pdf ?? {};
  const share = blob && canSharePdf();
  return `<div class="opt-row paper-size"><span class="opt-label" id="ps-label">用紙</span>
      <div class="segmented small" role="group" aria-labelledby="ps-label">
        ${btn('paper', 'A4', { value: 'A4', key: 'ps-a4', pressed: !b4 })}
        ${btn('paper', 'B4（A4を2枚ずつ）', { value: 'B4', key: 'ps-b4', pressed: b4 })}
      </div></div>
    ${b4 ? `<div class="pdf-box">
      ${blob ? `<div class="pdf-actions">
          ${share ? btn('share-pdf', '印刷・共有する', { cls: 'primary big', key: 'pdf-ready' }) : ''}
          <a class="button-link${share ? '' : ' is-primary'}" href="${url}" target="_blank" rel="noopener" data-key="${share ? 'pdf-open' : 'pdf-ready'}">PDFを開く</a>
          <a class="button-link" href="${url}" download="${esc(name)}" data-key="pdf-save">PDFを保存</a>
        </div>`
      : btn('make-pdf', working ? '作っています…' : 'B4のPDFを作る', { cls: 'primary big', key: 'pdf-ready', disabled: working || !ready })}
      <p class="note" id="pdf-status" role="status">${pdfStatus()}</p>
      <p class="note">${share ? '「印刷・共有する」を押し、メニューから「プリント」か印刷アプリを選びます。' : ''}用紙は<b>B4・横・倍率100%</b>で印刷してください。B4に対応したプリンターが必要です。</p>
    </div>` : ''}`;
}

const B4_SAMPLES = 6; // テストの見本に出すB4の枚数（全部出すとスマホで重い）
/** B4の見本。印刷と同じ位置・大きさで2枚を並べる。 */
const b4Paper = (sheet) => `<div class="paper-b4">${sheet.map((html) => (html === null ? '<div class="b4-half"></div>' : `<div class="b4-half"><div class="paper">${html}</div></div>`)).join('')}</div>`;

function printNow(kind) {
  document.body.dataset.print = kind;
  // 描画を反映させてから印刷ダイアログを開く
  requestAnimationFrame(() => setTimeout(() => window.print(), 50));
}

// ---------- 描画 ----------
let pendingFocus = null;
function render(opts = {}) {
  const active = document.activeElement?.dataset?.key;
  document.getElementById('header-stat').textContent = state.words.length
    ? `${info().label}・${state.words.length}語・${state.sections.length}${info().unit}` : '';
  if (!state.scope) { app.innerHTML = `<p class="shell loading">${esc(state.message || '読み込み中…')}</p>`; return; }
  if (!previewing()) clearPdf();
  const view = { setup: renderSetup, quiz: renderQuiz, result: renderResult, wordbook: renderWordbook, testPreview: renderTestPreview, share: renderShare, linked: renderLinked }[state.screen];
  if (state.screen === 'wordbook') showMeaning();
  app.innerHTML = view();
  fitWords(app);
  saveProgress();
  if (state.screen === 'wordbook') afterWordbookRender();
  if (state.screen === 'wordbook' || state.screen === 'quiz') autoSpeak();
  if (previewing()) fitPapers();
  const wanted = opts.focus ?? (opts.focusMain ? null : active);
  const key = wanted === 'wb-reveal' && !app.querySelector('[data-key="wb-reveal"]') ? 'mark-known' : wanted;
  if (opts.focusMain) { app.focus({ preventScroll: true }); window.scrollTo({ top: 0 }); }
  if (key) app.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: !opts.focus });
  pendingFocus = null;
}

/** 設定画面の数値入力中は全体を描き直さず、要約だけ更新する（入力中のフォーカスを保つ）。 */
function refreshSummary() {
  const box = app.querySelector('[data-region="summary"]');
  if (box) box.outerHTML = renderSummary();
  const counts = app.querySelector('[data-region="counts"]');
  if (counts) counts.outerHTML = renderCountButtons();
}

const btn = (action, text, { cls = '', disabled = false, key = action, pressed, value, attrs = '' } = {}) =>
  `<button type="button" class="${cls}" data-action="${action}" data-key="${esc(key)}"${value !== undefined ? ` data-value="${esc(value)}"` : ''}${pressed !== undefined ? ` aria-pressed="${pressed}"` : ''}${disabled ? ' disabled' : ''} ${attrs}>${text}</button>`;

function step(no, title, hint, body) {
  return `<section class="step" aria-labelledby="step-${no}">
    <div class="step-head"><span class="step-no" aria-hidden="true">${no}</span><div><h2 id="step-${no}">${title}</h2><p>${hint}</p></div></div>
    ${body}
  </section>`;
}

function renderSetup() {
  const s = state.scope;
  const unit = info().unit;
  const datasets = `<div class="dataset-grid" role="group" aria-label="教材">
    ${DATASETS.map((d) => btn('dataset', `<span class="badge">${esc(d.badge)}</span><b>${softBreaks(d.label)}</b>`, { value: d.id, key: `dataset-${d.id}`, pressed: d.id === state.dataset, cls: 'tile' })).join('')}
  </div>`;

  const integrated = state.dataset === 'integrated' ? `
    <fieldset class="filter">
      <legend>学年で絞り込む（目安）</legend>
      <div class="chips" role="group" aria-label="学年（複数選択）">
        ${SCHOOL_GRADES.map((g) => btn('grade', `${esc(g.label)}<small>${g.count.toLocaleString()}語</small>`, { value: g.id, key: `grade-${g.id}`, pressed: s.grades.includes(g.id), cls: 'chip' })).join('')}
      </div>
      <div class="row-actions">
        ${btn('grades-all', s.grades.length === 5 ? '学年の選択を解除' : '全学年を選ぶ', { cls: 'link' })}
        ${btn('grade-full-range', '選んだ学年の全範囲を使う', { cls: 'link' })}
      </div>
      <p class="note">選んだ学年の語だけが対象です（「中2」だけなら中1以下は含みません）。</p>
      ${s.grades.length ? '' : '<p class="warn" role="status">学年を1つ以上選んでください。</p>'}
    </fieldset>
    <fieldset class="filter">
      <legend>レベルで絞り込む</legend>
      <div class="chips" role="group" aria-label="レベル（複数選択）">
        ${LEVELS.map((l) => btn('level', `${l.id} ${esc(l.label)}`, { value: l.id, key: `level-${l.id}`, pressed: s.levels.includes(l.id), cls: 'chip' })).join('')}
      </div>
      <div class="row-actions">${btn('levels-all', s.levels.length === 5 ? 'レベルの選択を解除' : '全レベルを選ぶ', { cls: 'link' })}</div>
      ${s.levels.length ? '' : '<p class="warn" role="status">レベルを1つ以上選んでください。</p>'}
    </fieldset>` : '';

  const allSelected = s.sections.length === state.sections.length;
  const sectionButton = (sec) => {
    const vol = state.dataset === 'integrated' ? integratedVolumeOf(sec.id) : null;
    return btn('section', `<span class="check" aria-hidden="true"></span><span class="sec-text"><b><span class="sec-no">${String(sec.id).padStart(2, '0')}</span>${esc(sec.labels.join('・'))}</b><small>${sec.first}〜${sec.last}番・${sec.count}語${vol ? `・第${vol.volume}巻` : ''}</small></span>`,
      { value: sec.id, key: `section-${sec.id}`, pressed: s.sections.includes(sec.id), cls: 'section-item' });
  };
  const groups = groupSections(state.sections);
  const grouped = groups.some((g) => g.key);
  const sectionPicker = `
    <div class="section-toolbar">
      <span><b>${s.sections.length}</b> / ${state.sections.length} ${unit}を選択中</span>
      <span class="row-actions">
        ${btn('sections-all', 'すべて選ぶ', { cls: 'link', disabled: allSelected })}
        ${btn('sections-none', 'すべて解除', { cls: 'link', disabled: !s.sections.length })}
      </span>
    </div>
    ${groups.map((g) => {
      if (!g.key) return `<div class="section-list${grouped ? ' is-loose' : ''}" role="group" aria-label="${unit}（複数選択）">${g.sections.map(sectionButton).join('')}</div>`;
      const ids = g.sections.map((sec) => sec.id);
      const picked = ids.filter((id) => s.sections.includes(id)).length;
      const state3 = picked === ids.length ? 'true' : picked ? 'mixed' : 'false';
      return `<div class="section-group" role="group" aria-label="${esc(g.key)}">
        ${btn('section-group', `<span class="check" aria-hidden="true"></span><b>${esc(g.key)}</b><small>${picked ? `${picked}/${ids.length}を選択` : `${ids.length}${unit}をまとめて選ぶ`}</small>`,
          { value: ids.join(','), key: `group-${ids[0]}`, pressed: state3, cls: 'group-head' })}
        <div class="section-list">${g.sections.map(sectionButton).join('')}</div>
      </div>`;
    }).join('')}
    ${s.sections.length ? '' : `<p class="note" role="status">出題する${unit}を選んでください。</p>`}`;
  const max = state.words.at(-1)?.no ?? 1;
  const numberPicker = `<div class="number-range">
    <label><span>はじめの番号</span><input type="number" inputmode="numeric" min="1" max="${max}" value="${s.startNo}" data-input="startNo" data-key="startNo"></label>
    <span aria-hidden="true">〜</span>
    <label><span>おわりの番号</span><input type="number" inputmode="numeric" min="1" max="${max}" value="${s.endNo}" data-input="endNo" data-key="endNo"></label>
  </div><p class="note">1〜${max}番。両端の番号も含みます。</p>`;

  const range = `${state.dataset === 'exam800' ? '<p class="note">全21ジャンル。単語帳と同じジャンル・番号で出題できます。</p>' : ''}
    ${state.dataset === 'integrated' ? '<p class="note">セクションは先頭のジャンルに対応します。学年・レベル・範囲のすべてに当てはまる語が対象です。</p>' : ''}
    ${integrated}
    ${state.dataset === 'target1900' ? renderTargetParts() : ''}
    <div class="segmented" role="group" aria-label="範囲の選び方">
      ${btn('range-mode', `${unit}で選ぶ`, { value: 'section', key: 'mode-section', pressed: s.rangeMode === 'section' })}
      ${btn('range-mode', '番号で選ぶ', { value: 'number', key: 'mode-number', pressed: s.rangeMode === 'number' })}
    </div>
    ${s.rangeMode === 'section' ? sectionPicker : numberPicker}`;

  const direction = `<div class="direction-grid" role="group" aria-label="出題の向き">
    ${btn('direction', '<b>English → 日本語</b><small>英単語を見て、意味を答える</small>', { value: 'en-ja', key: 'dir-en-ja', pressed: state.direction === 'en-ja', cls: 'tile' })}
    ${btn('direction', '<b>日本語 → English</b><small>意味を見て、英単語を答える</small>', { value: 'ja-en', key: 'dir-ja-en', pressed: state.direction === 'ja-en', cls: 'tile' })}
  </div>`;

  const student = state.mode === 'student';
  const pronSwitch = `<label class="switch-row"><input type="checkbox" role="switch" data-input="pronunciation" data-key="pronunciation" ${showPron() ? 'checked' : ''} ${hasPronunciation(state.dataset) ? '' : 'disabled'}>
      <span><b>カタカナ発音を表示</b><small>${hasPronunciation(state.dataset) ? '英→日では問題の英単語に、日→英では答えたあとに表示します。単語カードは常に表示します。' : 'この教材には発音データがありません。'}</small></span></label>`;
  const levelPicker = `<div class="opt-row choice-level"><span class="field-title" id="cl-label">4択の難易度</span>
      <div class="segmented" role="group" aria-labelledby="cl-label" aria-describedby="cl-note">
        ${CHOICE_LEVELS.map((l) => btn('choice-level', l.label, { value: l.id, key: `cl-${l.id}`, pressed: state.choiceLevel === l.id })).join('')}
      </div>
      <p class="note" id="cl-note">${choiceLevelInfo(state.choiceLevel).note}${student ? '' : '印刷する問題は変わりません。'}</p></div>`;
  const options = student ? `<p class="field-title">4択テストの問題数</p>${renderCountButtons()}${levelPicker}${pronSwitch}` : `
    ${renderCountButtons()}
    <div class="field-row">
      <label class="field"><span>問題数を入力</span><span class="with-unit"><input type="number" inputmode="numeric" min="1" value="${count() || ''}" data-input="requested" data-key="requested" aria-describedby="count-note"><b>問</b></span></label>
      <label class="field"><span>テスト番号</span><span class="with-unit"><input type="text" inputmode="numeric" maxlength="8" value="${esc(state.testNumber)}" data-input="testNumber" data-key="testNumber" aria-describedby="number-note">${btn('new-number', '新しい番号', { cls: 'secondary small' })}</span></label>
    </div>
    <p class="note" id="count-note">単語カードと範囲表・練習プリントは、問題数にかかわらず範囲の全語を使います。</p>
    <p class="note" id="number-note">同じ条件と番号なら、紙でも画面でも同じ問題になります。別の問題にしたいときは「新しい番号」を押します。</p>
    ${levelPicker}
${pronSwitch}`;

  return `<div class="shell setup${student ? ' is-student' : ''}">
    <div class="segmented mode-switch" role="group" aria-label="使い方">
      ${btn('mode', '練習する', { value: 'student', key: 'mode-student', pressed: student })}
      ${btn('mode', '印刷する・配る', { value: 'teacher', key: 'mode-teacher', pressed: !student })}
    </div>
    ${state.notice ? `<p class="warn" role="alert">${esc(state.notice)}</p>` : ''}
    <h1 class="page-title">${student ? '単語を練習する' : 'テストを作る'}</h1>
    <p class="lead">${student ? '教材と範囲を選んで、下のボタンで始めます。' : '教材・範囲・出題の形を選ぶと、用紙の印刷と、生徒に配るリンクの作成ができます。'}</p>
    ${student ? recentBox() : ''}
    <div class="setup-grid">
      <div class="steps">
        ${step(1, '教材', '使う単語集', datasets)}
        ${step(2, '範囲', `${unit}か、通し番号で選びます`, range)}
        ${step(3, '出題の形', student ? '向き・問題数・難易度' : '向き・問題数・テスト番号・難易度', direction + options)}
        ${student ? clearBox() : ''}
      </div>
      ${renderSummary()}
    </div>
  </div>`;
}

/** 英数字と日本語の境目にだけ改行の候補を入れる（「SUNSHINE｜中学1年生」のように折れる）。 */
function softBreaks(text) {
  return esc(text).replace(/([A-Za-z0-9])(?=[^\x00-\x7F])|([^\x00-\x7F])(?=[A-Za-z0-9])/g, '$1$2<wbr>');
}

function renderTargetParts() {
  const s = state.scope;
  const parts = targetParts(state.words);
  return `<fieldset class="filter">
    <legend>パート全体を選ぶ</legend>
    <div class="chips" role="group" aria-label="ターゲット1900のパート">
      ${parts.map((p, i) => {
        const selected = s.rangeMode === 'section' && s.sections.length === p.sections.length && p.sections.every((id) => s.sections.includes(id));
        return btn('target-part', `${p.label} 全範囲<small>${p.start}〜${p.end}番・${p.count}語</small>`, { value: i, key: `part-${i}`, pressed: selected, cls: 'chip' });
      }).join('')}
    </div>
    <p class="note">パートの全単語を出題するときは、問題数を「すべて」にしてください。</p>
  </fieldset>`;
}

function renderCountButtons() {
  const size = pool().length;
  return `<div class="count-grid" role="group" aria-label="問題数" data-region="counts">
    ${QUICK_COUNTS.map((n) => btn('count', `${n}<small>問</small>`, { value: n, key: `count-${n}`, pressed: state.requested === n, disabled: n > size })).join('')}
    ${btn('count', 'すべて', { value: 'all', key: 'count-all', pressed: state.requested === 'all' })}
  </div>`;
}

/** 生徒向けの始めるボタン（カードと4択テスト）。 */
function startButtons() {
  const words = pool();
  const canQuiz = canMakeQuiz(words, state.direction);
  const go = resumable();
  const cards = go.cards
    ? `${btn('resume', `カードの続き<small>${resumeText(go.cards)}</small>`, { value: go.cards.id, key: 'resume-cards', cls: 'primary big' })}${btn('open-wordbook', 'カードを最初から', { cls: 'link' })}`
    : btn('open-wordbook', `単語カード<small>${words.length ? `${words.length}語を少しずつ覚える` : '少しずつ覚える'}</small>`, { cls: 'primary big', disabled: !words.length });
  const test = go.test
    ? `${btn('resume', `4択の続き<small>${resumeText(go.test)}</small>`, { value: go.test.id, key: 'resume-test', cls: 'secondary big' })}${btn('start-test', '4択を最初から', { cls: 'link' })}`
    : btn('start-test', `4択テスト<small>${words.length ? `${count()}問` : '覚えたか確かめる'}</small>`, { cls: 'secondary big', disabled: !canQuiz });
  return `<div class="start-buttons"><div>${cards}</div><div>${test}</div></div>
    ${words.length && !canQuiz ? '<p class="note" role="status">この範囲は語が少ないので、4択テストは使えません。</p>' : ''}
    ${weakBox()}`;
}

/** 練習する画面の上に出す「前回の続き」。 */
function recentBox() {
  const r = state.recent;
  if (!r) return '';
  return `<section class="recent-box" aria-labelledby="recent-title">
      <div><h2 id="recent-title">前回の続き</h2>
        <p><b>${esc(r.title)}</b><br>${dirLabel(r.direction)}・${r.entry.kind === 'cards' ? '単語カード' : '4択テスト'} ${resumeText(r.entry)}</p></div>
      ${btn('resume', '続きから', { value: r.entry.id, key: 'resume-recent', cls: 'primary' })}
    </section>`;
}

/** 端末に残した記録を消す（ほかの人と同じ端末を使うとき用）。 */
function clearBox() {
  if (progress.empty) return '';
  return state.clearAsk
    ? `<div class="clear-box" role="alertdialog" aria-label="記録を消す確認"><p>この端末にある、続きと苦手な語の記録をすべて消します。元に戻せません。</p>
        <div>${btn('clear-yes', '記録を消す', { cls: 'secondary small' })}${btn('clear-no', 'やめる', { cls: 'ghost small' })}</div></div>`
    : `<p class="note clear-note">続きと苦手な語は、この端末の中だけに残ります。${btn('clear-ask', '記録を消す', { cls: 'link' })}</p>`;
}

/** 4択でまちがえた語があるときだけ出す入口。 */
function weakBox() {
  const n = weakWords().length;
  if (!n) return '';
  return `<div class="weak-box" role="group" aria-label="苦手な語">
      <p><b>苦手な語 ${n}語</b></p>
      ${btn('weak-cards', 'カード', { cls: 'secondary small' })}
      ${btn('weak-test', '4択', { cls: 'secondary small' })}
    </div>`;
}

/** 選んだ区分の名前（多いときは先頭だけ）。 */
function pickedNames(limit) {
  const names = [...new Set(state.sections.filter((sec) => state.scope.sections.includes(sec.id)).map((sec) => sec.labels.join('・')))];
  return names.slice(0, limit).join('、') + (names.length > limit ? ` ほか${names.length - limit}` : '');
}

function conditionList() {
  const names = state.scope.rangeMode === 'section' && state.dataset !== 'exam800' && state.scope.sections.length < state.sections.length ? pickedNames(4) : '';
  return `<dl class="summary-list">
      <div><dt>教材</dt><dd>${esc(info().label)}</dd></div>
      <div><dt>範囲</dt><dd>${esc(label())}（${pool().length}語）</dd></div>
      ${names ? `<div><dt>内容</dt><dd class="summary-names">${esc(names)}</dd></div>` : ''}
      <div><dt>向き</dt><dd>${dirLabel()}</dd></div>`;
}

/** 配られたリンクを開いた生徒の画面。範囲は決まっているので、始めるだけ。 */
function renderLinked() {
  return `<div class="shell linked">
    <section class="card linked-card" aria-labelledby="linked-title">
      <h1 id="linked-title">今回の範囲</h1>
      ${conditionList()}
        <div><dt>4択の難易度</dt><dd>${choiceLevelInfo(state.choiceLevel).label}</dd></div></dl>
      ${startButtons()}
      <p class="note">${weakWords().length ? '苦手な語は、4択で正解すると減ります。' : 'まず単語カードで覚えて、4択テストで確かめましょう。'}</p>
    </section>
    ${btn('leave-link', '自分で範囲を選んで練習する', { cls: 'link' })}
    ${clearBox()}
  </div>`;
}

const shareHash = (number = testNo()) => `#${encodeShare({ ...state, testNumber: number, pronunciation: showPron() })}`;
const shareUrl = () => shareBase(location) + shareHash();

/** 講師が生徒に配るリンクとQRコードの画面。 */
function renderShare() {
  const url = shareUrl();
  const local = location.protocol !== 'https:';
  return `<div class="shell share">
    <div class="toolbar">${btn('home', '← 設定に戻る', { cls: 'ghost' })}</div>
    <h1 class="page-title">生徒に配る</h1>
    <p class="lead">スマホのカメラでQRコードを読み取ると、この範囲の単語カードと4択テストがすぐに始められます。</p>
    <div class="share-grid">
      <div class="share-qr">${qrSvg(url, 'この範囲を開くQRコード')}</div>
      <section class="card share-side" aria-label="配る内容">
        ${conditionList()}
          <div><dt>問題</dt><dd>${count()}問・テスト番号 ${esc(testNo())}</dd></div>
          <div><dt>4択の難易度</dt><dd>${choiceLevelInfo(state.choiceLevel).label}</dd></div></dl>
        <p class="note">4択テストは、同じ条件で印刷した用紙と同じ問題になります。</p>
        <label class="field"><span>リンク</span><input type="text" readonly value="${esc(url)}" data-key="share-url" id="share-url"></label>
        <div class="share-actions">
          ${btn('copy-link', 'リンクをコピー', { cls: 'primary' })}
          ${btn('save-qr', 'QRコードを画像で保存', { cls: 'secondary' })}
          <a class="button-link" href="${esc(shareHash())}" target="_blank" rel="noopener" data-key="open-link">生徒の画面を確認</a>
        </div>
        <p class="note" id="share-status" role="status"></p>
        ${local ? `<p class="note">手元のアプリで作ったリンクも、公開ページ（${esc(PUBLIC_URL)}）を開きます。</p>` : ''}
      </section>
    </div>
  </div>`;
}

const shareStatus = (text) => { const el = document.getElementById('share-status'); if (el) el.textContent = text; };

async function copyLink() {
  const input = document.getElementById('share-url');
  try {
    await navigator.clipboard.writeText(input.value);
    shareStatus('リンクをコピーしました。');
  } catch {
    input.focus();
    input.select();
    shareStatus('コピーできませんでした。選択されているリンクを、手動でコピーしてください。');
  }
}

async function saveQr() {
  const image = new Image();
  image.src = `data:image/svg+xml,${encodeURIComponent(qrSvg(shareUrl()).replace('<svg ', '<svg width="1000" height="1000" '))}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 1000;
  canvas.height = 1000;
  canvas.getContext('2d').drawImage(image, 0, 0, 1000, 1000);
  const link = document.createElement('a');
  link.href = canvas.toDataURL('image/png');
  link.download = `単語QR_${info().label}_${label()}.png`.replace(/[\\/:*?"<>|\s]+/g, '_');
  link.click();
  shareStatus('QRコードの画像を保存しました。');
}

function renderSummary() {
  const words = pool();
  const canQuiz = canMakeQuiz(words, state.direction);
  const noSection = state.scope.rangeMode === 'section' && !state.scope.sections.length;
  const empty = !words.length
    ? (noSection ? `<p class="note" role="status">左の「範囲」で出題する${info().unit}を選んでください。</p>`
      : `<p class="warn" role="status">条件に合う単語がありません。${state.dataset === 'integrated' ? '学年・レベル・範囲' : '範囲'}を選び直してください。</p>`) : '';
  const picked = state.scope.rangeMode === 'section' && state.dataset !== 'exam800'
    ? state.sections.filter((sec) => state.scope.sections.includes(sec.id)) : [];
  const names = picked.length && picked.length < state.sections.length
    ? `<div><dt>内容</dt><dd class="summary-names">${picked.slice(0, 4).map((sec) => esc(sec.labels.join('・'))).join('、')}${picked.length > 4 ? ` ほか${picked.length - 4}` : ''}</dd></div>` : '';
  if (state.mode === 'student') {
    return `<aside class="summary summary-student" aria-label="練習を始める" data-region="summary">
      <p class="summary-line"><b>${words.length ? esc(label()) : `範囲を選んでください`}</b>${words.length ? `<span>${words.length}語</span>` : ''}</p>
      ${startButtons()}
    </aside>`;
  }
  return `<aside class="summary" aria-label="印刷とテストの開始" data-region="summary">
    <div class="summary-head">
      <p class="summary-count"><b>${count()}</b><span>問</span></p>
      <p class="summary-pool">対象 ${words.length}語</p>
    </div>
    <dl class="summary-list">
      <div><dt>教材</dt><dd>${esc(info().label)}</dd></div>
      <div><dt>範囲</dt><dd>${esc(label())}</dd></div>
      ${names}
      <div><dt>向き</dt><dd>${dirLabel()}</dd></div>
      <div><dt>番号</dt><dd>${esc(testNo())}</dd></div>
    </dl>
    ${empty}
    <section class="summary-print" aria-labelledby="print-title">
      <h2 id="print-title">テストを印刷</h2>
      ${renderPrintOptions()}
      ${btn('preview-test', `用紙を確認して印刷（${count()}問）`, { cls: 'primary big', disabled: !words.length })}
      ${btn('open-wordbook-print', `範囲表・練習プリントを作る（${words.length}語）`, { cls: 'secondary', disabled: !words.length })}
    </section>
    <section class="summary-print" aria-labelledby="share-title">
      <h2 id="share-title">生徒に配る</h2>
      ${btn('open-share', 'リンク・QRコードを作る', { cls: 'secondary', disabled: !words.length })}
    </section>
    <section class="summary-screen" aria-labelledby="screen-title">
      <h2 id="screen-title">画面で使う</h2>
      <div class="screen-actions">
        ${btn('start-test', '4択テストを始める', { cls: 'secondary', disabled: !canQuiz })}
        ${btn('open-wordbook', '単語カード', { cls: 'secondary', disabled: !words.length })}
      </div>
      ${words.length && !canQuiz ? `<p class="note" role="status">4択テストには、ちがう答えが${REQUIRED_CHOICES}つ以上ある範囲が必要です（印刷と単語カードは使えます）。</p>` : ''}
    </section>
  </aside>`;
}

/** 印刷する内容と語群の選択（設定画面と用紙の確認画面で共通）。 */
function renderPrintOptions() {
  return `<div class="print-options">
      <div class="opt-row"><span class="opt-label" id="po-label">印刷する内容</span>
        <div class="segmented small" role="group" aria-labelledby="po-label">
          ${btn('print-output', '問題のみ', { value: 'questions', key: 'po-q', pressed: state.printOutput === 'questions' })}
          ${btn('print-output', '問題＋解答', { value: 'both', key: 'po-b', pressed: state.printOutput === 'both' })}
          ${btn('print-output', '解答のみ', { value: 'answers', key: 'po-a', pressed: state.printOutput === 'answers' })}
        </div></div>
      <div class="opt-row"><span class="opt-label" id="ph-label">語群</span>
        <div class="segmented small" role="group" aria-labelledby="ph-label">
          ${btn('print-hint', 'なし', { value: 'none', key: 'ph-n', pressed: state.printHint === 'none', disabled: state.printOutput === 'answers' })}
          ${btn('print-hint', 'あり', { value: 'wordbank', key: 'ph-w', pressed: state.printHint === 'wordbank', disabled: state.printOutput === 'answers' })}
        </div></div>
    </div>`;
}

/** 狭い画面では用紙見本を縮小して、1枚全体が見えるようにする（印刷には影響しない）。 */
function fitPapers() {
  const box = app.querySelector('.test-preview .sheet-scroll, .wb-preview .sheet-scroll');
  if (!box) return;
  for (const paper of box.querySelectorAll(':scope > .paper, :scope > .paper-b4')) {
    paper.style.zoom = '';
    paper.style.zoom = String(Math.min(1, box.clientWidth / paper.offsetWidth));
  }
}
window.addEventListener('resize', () => { if (previewing()) fitPapers(); });

/** B：印刷前に、印刷と同じ組版の用紙を画面で確かめる。 */
function renderTestPreview() {
  const pv = state.preview;
  const b4 = state.paper === 'B4';
  const sheets = b4 ? b4Sheets() : [];
  const papers = b4 ? sheets.slice(0, B4_SAMPLES).map(b4Paper) : testSheets(pv.items, pv.bank).map((html) => `<div class="paper">${html}</div>`);
  return `<div class="shell test-preview">
    <div class="toolbar">
      ${btn('home', '← 設定に戻る', { cls: 'ghost' })}
      ${b4 ? '' : btn('print-test', 'この用紙を印刷', { cls: 'primary' })}
    </div>
    <h1 class="page-title">テスト用紙の確認 <small>${esc(info().label)}・${esc(label())}・${pv.items.length}問・テスト番号 ${esc(testNo())}</small></h1>
    ${renderPrintOptions()}
    ${paperOptions()}
    <p class="note">${b4 ? `${state.printOutput === 'both' ? '左に問題、右にその解答を並べます。' : '1ページだけのときは、左右に同じ用紙を並べます（半分に切ると2人分）。'}全${sheets.length}枚${sheets.length > B4_SAMPLES ? `のうち、見本は${B4_SAMPLES}枚目まで` : ''}です。` : 'A4縦・倍率100%で印刷してください。ブラウザーのヘッダーとフッターはオフにします。問題が多いときは、印刷で自動的にページが分かれます。'}</p>
    <div class="sheet-scroll" tabindex="0" role="region" aria-label="用紙の見本（横にスクロールできます）">
      ${papers.join('')}
    </div>
  </div>`;
}

function renderQuiz() {
  const run = state.run;
  const result = run.results[run.index];
  const item = result.item;
  const dir = run.origin.direction;
  const answered = result.choice !== null;
  const pron = run.origin.type === 'wordbook' || showPron();
  const total = run.items.length;
  const correctCount = run.results.filter((r) => r.correct).length;
  const title = run.origin.type === 'wordbook' ? `単語カード：先頭から${run.origin.size}語の確認テスト` : run.origin.type === 'weak' ? '苦手な語' : esc(label());
  const choices = item.choices.map((choice, i) => {
    const isAnswer = isCorrectChoice(choice, item);
    const cls = answered ? (isAnswer ? ' is-correct' : choice === result.choice ? ' is-wrong' : ' is-dim') : '';
    const mark = answered ? (isAnswer ? '<span class="sr">正解</span>' : choice === result.choice ? '<span class="sr">あなたの答え</span>' : '') : '';
    return `<li><button type="button" class="fc-choice${cls}" data-action="answer" data-value="${esc(choice)}" data-key="choice-${i}" ${answered ? 'disabled' : ''}>
      <span class="fc-choice-key" aria-hidden="true">${i + 1}</span><span class="fc-choice-text" data-fit lang="${dir === 'en-ja' ? 'ja' : 'en'}">${tx(choice)}</span>${mark}</button></li>`;
  }).join('');
  const verdict = !answered ? '' : `<p class="fc-verdict ${result.correct ? 'is-ok' : 'is-ng'}" role="status">${result.correct ? '○ 正解！'
    : `✕ 正解は「<span lang="${dir === 'en-ja' ? 'ja' : 'en'}">${tx(item.answer)}</span>」${pron && dir === 'ja-en' && item.word.pronunciation ? `<small>（${esc(item.word.pronunciation)}）</small>` : ''}`}</p>`;
  return `<div class="shell fc fc-check quiz">
    <div class="fc-top">
      ${btn('quit-quiz', '<span aria-hidden="true">✕</span>', { cls: 'fc-icon', attrs: `aria-label="${run.origin.type === 'wordbook' ? '単語カードに戻る' : 'やめて最初の画面に戻る'}"` })}
      <div class="fc-top-center"><span class="fc-count">${run.index + 1} / ${total} 問目</span>
        <div class="fc-bar" role="progressbar" aria-label="進み具合" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${run.index + 1}"><span style="width:${((run.index + 1) / total) * 100}%"></span></div></div>
      <span class="fc-icon fc-correct" aria-label="${correctCount}問正解"><b>${correctCount}</b><small>正解</small></span>
    </div>
    <p class="fc-range"><span>${title}${run.origin.retry ? '・再挑戦' : ''}</span><span>得点 <b>${run.score ?? 0}</b></span></p>
    ${prefButtons()}
    <section class="fc-card fc-quiz${answered ? (result.correct ? ' is-flash is-ok' : ' is-flash is-ng') : ''}" aria-labelledby="question-word">
      ${run.combo >= 2 && answered && result.correct ? `<p class="fc-combo" aria-live="polite"><b>${run.combo}</b> コンボ！</p>` : ''}
      ${answered && result.correct ? `<p class="fc-points" aria-hidden="true">+${run.lastPoints}</p>` : ''}
      <p class="fc-meta"><span>No. ${item.word.no}</span><span>${dir === 'en-ja' ? '意味はどれ？' : '英単語はどれ？'}</span></p>
      <div class="fc-face">
        <h1 id="question-word" class="fc-word" data-fit lang="${dir === 'en-ja' ? 'en' : 'ja'}">${tx(promptOf(item.word, dir))}</h1>
        ${pron && dir === 'en-ja' && item.word.pronunciation ? `<p class="fc-pron">${esc(item.word.pronunciation)}</p>` : ''}
        ${dir === 'en-ja' || answered ? speakButton() : ''}
      </div>
      ${verdict}
      ${answered ? autoBar() : ''}
    </section>
    <div class="fc-bottom">
      <ol class="fc-choices" aria-label="選択肢">${choices}</ol>
      ${answered
        ? nextButtons('next', run.index === total - 1 ? '結果を見る →' : '次へ →', 'next')
        : `<p class="fc-help">${btn('skip', 'わからない（スキップ）', { cls: 'fc-skip' })}<span class="fc-kbd">キーボード：<kbd>1</kbd>〜<kbd>4</kbd> で選ぶ・<kbd>Enter</kbd> で次へ</span></p>`}
    </div>
  </div>`;
}

function renderResult() {
  const run = state.run;
  const total = run.results.length;
  const score = run.results.filter((r) => r.correct).length;
  const rate = total ? Math.round((score / total) * 100) : 0;
  const dir = run.origin.direction;
  const pron = run.origin.type === 'wordbook' || showPron();
  const missed = total - score;
  const rows = run.results.map((r, i) => `<li class="review ${r.correct ? 'ok' : 'ng'}">
      <span class="review-mark" aria-label="${r.correct ? '正解' : '不正解'}">${r.correct ? '○' : '×'}</span>
      <span class="review-no">${i + 1}</span>
      <div class="review-q"><b lang="${dir === 'en-ja' ? 'en' : 'ja'}">${tx(promptOf(r.item.word, dir))}</b>${pron && dir === 'en-ja' && r.item.word.pronunciation ? `<small>${esc(r.item.word.pronunciation)}</small>` : ''}<small>No. ${r.item.word.no}・${esc(r.item.word.chapter)}</small></div>
      <div class="review-a"><span>正解</span><b>${tx(r.item.answer)}</b>${pron && dir === 'ja-en' && r.item.word.pronunciation ? `<small>${esc(r.item.word.pronunciation)}</small>` : ''}
        ${r.correct ? '' : `<small class="yours">あなた：${r.choice ? tx(r.choice) : '（未回答）'}</small>`}</div>
    </li>`).join('');
  return `<div class="shell result">
    <section class="card result-hero">
      <div class="ring" style="--rate:${rate}" role="img" aria-label="${total}問中${score}問正解"><span><b>${score}</b>/${total}</span></div>
      <div>
        <h1>${rate >= 80 ? 'すばらしい！' : rate >= 50 ? 'いい調子！' : 'ここから伸びます！'}</h1>
        <p class="rate">正答率 <b>${rate}%</b></p>
        <div class="fc-result"><p><span>得点</span><b>${run.score ?? 0}</b></p><p><span>最大コンボ</span><b>${run.maxCombo ?? 0}</b></p><p><span>正解</span><b>${score}/${total}</b></p></div>
        <p>${missed ? `まちがえた・スキップした ${missed}問 をもう一度やってみよう。` : '全問正解です！'}</p>
        <div class="row-actions">
          ${missed ? btn('retry', `まちがえた${missed}問だけ再挑戦`, { cls: 'primary big' }) : ''}
          ${missed ? btn('weak-cards', `苦手な${weakWords().length}語をカードで覚える`, { cls: 'secondary big' }) : ''}
          ${run.origin.type === 'test' ? btn('another', count() < pool().length ? '同じ範囲の新しい問題' : '順番を変えてもう一度', { cls: missed ? 'secondary big' : 'primary big' }) : ''}
          ${run.origin.type === 'wordbook' ? btn('quit-quiz', '単語カードの続きに戻る', { cls: missed ? 'secondary big' : 'primary big' }) : ''}
          ${btn('home', state.linked ? '最初の画面に戻る' : '条件を変える', { cls: 'secondary big' })}
        </div>
        <div class="result-copy">
          ${btn('copy-result', '結果をコピー', { cls: 'secondary small' })}
          <p class="note" id="result-status" role="status">先生に結果を送るときに使います。</p>
          <textarea id="result-text" rows="8" readonly hidden aria-label="結果の文章">${esc(resultMessage())}</textarea>
        </div>
      </div>
    </section>
    <section class="review-section" aria-labelledby="review-title">
      <h2 id="review-title">答え合わせ（${total}問）</h2>
      <ol class="review-list">${rows}</ol>
    </section>
  </div>`;
}

// ---------- 単語カード ----------
// 発音の自動再生と効果音のオン・オフ（このページを開いている間だけ覚える）
const cardPrefs = { autoVoice: true, sound: true, meaning: true };

/** 「意味を表示」がオンなら、カードを最初から答えの見える状態にする。 */
function showMeaning() {
  const wb = state.wordbook;
  if (cardPrefs.meaning && !wb.preview && !wb.session.complete && !wb.session.revealed) wb.session.reveal();
}

const sfx = (name, ...args) => { if (cardPrefs.sound) sounds[name](...args); };
let lastSpoken = '';

/** 今の画面で英語が見えていれば、一度だけ自動で読み上げる。 */
function autoSpeak() {
  if (state.screen === 'quiz') {
    const run = state.run;
    const r = run.results[run.index];
    const dir = run.origin.direction;
    const answered = r.choice !== null;
    const key = dir === 'en-ja' ? `q${run.seedKey}|${run.origin.retry ? 'r' : ''}|${run.index}` : answered ? `q${run.seedKey}|${run.origin.retry ? 'r' : ''}|${run.index}a` : '';
    if (cardPrefs.autoVoice && key && key !== lastSpoken && speak(r.item.word.english)) lastSpoken = key; // 声がまだ届いていなければ、届いたときに読む
    if (!key) lastSpoken = '';
    return;
  }
  const wb = state.wordbook;
  if (!cardPrefs.autoVoice || !wb || wb.preview || wb.guide) return;
  const dir = state.direction;
  let key = '';
  let text = '';
  const check = wb.check && !wb.check.complete ? wb.check : null;
  if (check) {
    const it = check.current;
    if (dir === 'en-ja' && !check.answered) { key = `c${check.index}`; text = it.word.english; }
    if (dir === 'ja-en' && check.answered) { key = `c${check.index}a`; text = it.word.english; }
  } else if (!wb.session.complete) {
    const s = wb.session;
    if (dir === 'en-ja') { key = `w${s.current.no}|${s.batchStart}|${s.visited.length}`; text = s.current.english; }
    else if (s.revealed) { key = `w${s.current.no}|${s.batchStart}|${s.visited.length}r`; text = s.current.english; }
  }
  if (key && key !== lastSpoken && speak(text)) lastSpoken = key;
  if (!key) lastSpoken = '';
}

/** 今の組（または復習の語）を見終わったら、4択の即チェックを始める。選択肢を作れない範囲ではしない。 */
function startCheck() {
  const wb = state.wordbook;
  const s = wb.session;
  const source = wb.weak ? state.words : s.words;
  if (!canCheck(source, state.direction)) return false;
  wb.checkCount = (wb.checkCount ?? 0) + 1;
  wb.check = new CardCheck(s.round, source, state.direction, `${state.dataset}|${state.direction}|${testNo()}|check|${s.round.map((w) => w.no).join(',')}|${wb.checkCount}`, quizOptions());
  return true;
}

/** 即チェックの結果を「覚えた／もう一度」に反映する（1回目で正解した語だけが「覚えた」）。 */
function finishCheck() {
  const wb = state.wordbook;
  const check = wb.check;
  const marks = { ...wb.session.marks };
  for (const [no, ok] of check.firstTry) marks[no] = ok ? 'known' : 'review';
  wb.session.marks = marks;
  wb.totalScore = (wb.totalScore ?? 0) + check.score;
  wb.bestCombo = Math.max(wb.bestCombo ?? 0, check.maxCombo);
  sfx('finish');
}

function checkAnswer(index) {
  const check = state.wordbook?.check;
  if (!check || check.complete || check.answered) return;
  const { no } = check.current.word;
  const first = !check.firstTry.has(no);
  const ok = check.answer(check.current.choices[Number(index)]);
  if (first) noteWeak(no, ok); // やり直しで正解しても、苦手な語には残す
  if (ok) sfx('correct', check.combo); else sfx('wrong');
  startAuto(ok ? AUTO_MS.ok : AUTO_MS.ng, checkNext);
  render({ focus: 'chk-next' });
}
function checkNext() {
  cancelAuto();
  const wb = state.wordbook;
  const check = wb?.check;
  if (!check || !check.answered || state.screen !== 'wordbook') return;
  check.next();
  if (check.complete) finishCheck();
  render(check.complete ? { focusMain: true } : { focus: 'chk-0' });
}

/**
 * 「覚えた／もう一度」。答えを見ないまま「もう一度」を選んだときは、答えを少し見せてから次へ進む
 * （覚えていない語の答えを必ず目にするため）。
 */
function markCard(status, moved = false) {
  const wb = state.wordbook;
  const s = wb?.session;
  if (!s || s.complete || wb.flash || wb.leaving) return;
  const finish = () => {
    wb.flash = null;
    wb.leaving = false;
    if (!s.revealed) s.reveal(); // 記録は「答えを見た」状態でしか受け付けない
    s.mark(status);
    // 選択肢を作れない小さな範囲では、自分で付けた「覚えた／もう一度」を使う
    if (s.complete && !startCheck()) for (const w of s.round) noteWeak(w.no, s.marks[w.no] === 'known');
    render(s.complete ? { focusMain: true } : { focus: 'wb-reveal' });
  };
  sfx(status === 'known' ? 'known' : 'review');
  if (s.revealed || status === 'known') {
    const card = app.querySelector('[data-card]');
    if (moved || !card || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    // ボタンやキーで選んだときも、印を見せてカードを払ってから次へ
    wb.leaving = true;
    card.style.setProperty(status === 'known' ? '--swipe-ok' : '--swipe-ng', '1');
    card.classList.add(status === 'known' ? 'is-leaving-ok' : 'is-leaving-ng');
    setTimeout(() => { if (state.wordbook === wb && wb.leaving) finish(); }, 480);
    return;
  }
  s.reveal();
  wb.flash = status;
  startAuto(AUTO_MS.flash, () => { if (state.wordbook === wb && wb.flash) finish(); });
  render();
}

function prefButtons(card = false) {
  return `<div class="fc-prefs" role="group" aria-label="表示と音の設定">
    ${card ? btn('pref-meaning', `意味 ${cardPrefs.meaning ? '最初から' : 'かくす'}`, { cls: 'fc-chip', pressed: cardPrefs.meaning }) : ''}
    ${hasEnglishVoice() ? btn('pref-voice', `<span aria-hidden="true">🔊</span>自動発音 ${cardPrefs.autoVoice ? 'オン' : 'オフ'}`, { cls: 'fc-chip', pressed: cardPrefs.autoVoice }) : ''}
    ${btn('pref-sound', `<span aria-hidden="true">♪</span>効果音 ${cardPrefs.sound ? 'オン' : 'オフ'}`, { cls: 'fc-chip', pressed: cardPrefs.sound })}
  </div>`;
}

/** 今どこにいるか（カード → 4択 → 結果）。 */
function stages(now) {
  const wb = state.wordbook;
  const names = canCheck(wb.weak ? state.words : wb.session.words, state.direction) ? ['カード', '4択', '結果'] : ['カード', '結果'];
  return `<ol class="fc-stages" aria-label="進み方">${names.map((name) => `<li${name === now ? ' class="is-now" aria-current="step"' : ''}>${name}</li>`).join('')}</ol>`;
}

/** 組の中の進み具合。語数が多いときは1本のバーにする。 */
const roundDots = (items, done) => (items.length > 10
  ? `<div class="fc-bar" aria-hidden="true"><span style="width:${Math.round((done / items.length) * 100)}%"></span></div>`
  : `<ol class="fc-dots" aria-hidden="true">${items.map((cls) => `<li class="${cls}"></li>`).join('')}</ol>`);

/** 1回に覚える語数を選ぶボタン。 */
function sizePicker() {
  const s = state.wordbook.session;
  const total = s.words.length;
  const choices = batchChoices(total);
  const from = s.complete || s.reviewWords ? s.batchEnd : s.batchStart;
  const rest = total - from;
  const times = Math.ceil(rest / s.batchSize);
  const lead = from ? `残り${rest}語` : `${total}語`;
  const text = times > 1 ? `${lead}を${s.batchSize}語ずつ、${times}回に分けて覚えます。` : `${lead}を1回で覚えます。`;
  if (choices.length < 2) return `<p class="cg-plan">${text}</p>`;
  return `<h2 id="cg-size">1回に覚える数</h2>
    <div class="cg-sizes" role="group" aria-labelledby="cg-size" aria-describedby="cg-plan">
      ${choices.map((c) => {
        const n = resolveBatchSize(c, total);
        return btn('card-size', c === 'all' ? 'すべて' : `${n}<small>語</small>`, { value: c, key: `size-${c}`, pressed: s.batchSize === n, disabled: !s.canUseSize(n) });
      }).join('')}
    </div>
    <p class="cg-plan" id="cg-plan" role="status">${text}</p>
    ${!s.complete && !s.reviewWords && s.visited.length ? `<p class="note">もう${s.visited.length}語見たので、それより多い数を選べます。</p>` : ''}
    ${total > ALL_LIMIT ? `<p class="note">「すべて」は、範囲が${ALL_LIMIT}語までのときに選べます。</p>` : ''}`;
}

/** 語数を選び、進み方を読んでから始める画面。カードの途中でも「使い方」から開ける。 */
function renderCardGuide() {
  const wb = state.wordbook;
  const s = wb.session;
  const start = wb.guide === 'start';
  const enJa = state.direction === 'en-ja';
  const checks = canCheck(wb.weak ? state.words : s.words, state.direction);
  const voice = hasEnglishVoice() && cardPrefs.autoVoice;
  const n = Math.min(s.batchSize, s.words.length);
  const look = cardPrefs.meaning
    ? `${enJa ? '英単語と意味' : '意味と英単語'}が並んで出ます。`
    : `${enJa ? '英単語' : '意味'}を見て${enJa ? '意味' : '英単語'}を思い出し、カードをタップして答えを見ます。`;
  const steps = [
    ['カードを見て覚える', `${look}${voice ? '発音も流れるので、' : ''}声に出して読みましょう。`],
    ['ボタンを押して次のカードへ', `<span class="cg-keys"><span class="is-ng"><b>✕ もう一度</b>まだ自信がない<small>左へ払っても同じ</small></span><span class="is-ok"><b>○ 覚えた</b>もう分かる<small>右へ払っても同じ</small></span></span>`],
    checks ? [`${n}語見たら、4択で確かめる`, 'どちらのボタンを押した単語も、全部出ます。まちがえた単語は、正解するまでもう一度出ます。']
      : [`${n}語見たら、結果を見る`, '「もう一度」にした単語だけを復習できます。'],
    ...(wb.weak || n >= s.words.length ? [] : [['次の単語へ進む', '途中でやめても、次に開いたときに続きから始められます。']]),
  ];
  return `<div class="shell fc cg">
    <div class="fc-top">
      ${start ? btn('home', '<span aria-hidden="true">✕</span>', { cls: 'fc-icon', attrs: 'aria-label="やめて最初の画面に戻る"' }) : '<span></span>'}
      <h1 class="cg-title">${start ? '単語カードで覚える' : '単語カードの使い方'}</h1><span></span>
    </div>
    <p class="cg-range">${wb.weak ? `苦手な語・${s.words.length}語` : `${esc(info().label)}<br>${esc(label())}・${s.words.length}語`}<br>${dirLabel()}</p>
    <section class="cg-box">${sizePicker()}</section>
    <section class="cg-box" aria-labelledby="cg-how"><h2 id="cg-how">進み方</h2>
      <ol class="cg-steps">${steps.map(([title, body]) => `<li><b>${title}</b><div>${body}</div></li>`).join('')}</ol>
    </section>
    <div class="fc-bottom">${btn('guide-close', start ? 'カードを始める →' : s.complete ? '結果に戻る' : 'カードに戻る', { cls: 'primary big' })}</div>
  </div>`;
}

/** help は右上のボタンの文字（語数と使い方の画面を開く）。 */
function cardTop(center, help = '') {
  return `<div class="fc-top">
      ${btn('home', '<span aria-hidden="true">✕</span>', { cls: 'fc-icon', attrs: 'aria-label="やめて最初の画面に戻る"' })}
      <div class="fc-top-center">${center}</div>
      <div class="fc-top-right">${isStudent() || state.wordbook.weak ? '' : btn('wb-preview', '印刷', { cls: 'fc-icon fc-print', attrs: 'aria-label="範囲表・練習プリントを印刷"' })}
      ${help ? btn('guide-open', help, { cls: 'fc-icon fc-print', disabled: !!state.wordbook.flash, attrs: `aria-label="${help}（1回に覚える数を変える・使い方を見る）"` }) : ''}</div>
    </div>`;
}

const speakButton = () => (hasEnglishVoice() ? btn('speak', '<span aria-hidden="true">🔊</span>', { cls: 'fc-speak', attrs: 'aria-label="もう一度、発音を聞く"' }) : '');

function renderCheck() {
  const wb = state.wordbook;
  const check = wb.check;
  const dir = state.direction;
  const it = check.current;
  const firstRound = check.index < check.size;
  const dots = check.queue.slice(0, check.size).map((q, i) => {
    const r = check.firstTry.get(q.word.no);
    return `${i === check.index ? 'is-now ' : ''}${r === true ? 'is-ok' : r === false ? 'is-ng' : ''}`;
  });
  const comboBadge = check.combo >= 2 ? `<p class="fc-combo" aria-live="polite"><b>${check.combo}</b> コンボ！</p>` : '';
  return `<div class="shell fc fc-check">
    ${cardTop(`<span class="fc-count">${firstRound ? `チェック ${check.index + 1} / ${check.size}` : `もう一度 あと${check.remaining}問`}</span>${roundDots(dots, Math.min(check.index, check.size))}`)}
    ${stages('4択')}
    <p class="fc-range"><span>覚えたか4択でチェック</span><span>得点 <b>${(wb.totalScore ?? 0) + check.score}</b></span></p>
    ${prefButtons()}
    <section class="fc-card fc-quiz${check.answered ? (check.correct ? ' is-flash is-ok' : ' is-flash is-ng') : ''}" aria-labelledby="chk-word">
      ${comboBadge}
      ${check.answered && check.correct ? `<p class="fc-points" aria-hidden="true">+${check.lastPoints}</p>` : ''}
      <p class="fc-meta"><span>No. ${it.word.no}</span><span>${dir === 'en-ja' ? '意味はどれ？' : '英単語はどれ？'}</span></p>
      <div class="fc-face">
        <h1 id="chk-word" class="fc-word" data-fit lang="${dir === 'en-ja' ? 'en' : 'ja'}">${tx(promptOf(it.word, dir))}</h1>
        ${dir === 'en-ja' && it.word.pronunciation ? `<p class="fc-pron">${esc(it.word.pronunciation)}</p>` : ''}
        ${dir === 'en-ja' || check.answered ? speakButton() : ''}
      </div>
      ${check.answered ? `<p class="fc-verdict ${check.correct ? 'is-ok' : 'is-ng'}" role="status">${check.correct ? '○ 正解！' : `✕ 正解は「${esc(it.answer)}」　あとでもう一度出ます`}</p>${autoBar()}` : ''}
    </section>
    <div class="fc-bottom">
      <ol class="fc-choices">${it.choices.map((c, i) => {
        const cls = !check.answered ? '' : c === it.answer ? ' is-correct' : c === check.picked ? ' is-wrong' : ' is-dim';
        return `<li>${btn('check-answer', `<span class="fc-choice-key" aria-hidden="true">${i + 1}</span><span class="fc-choice-text" data-fit lang="${dir === 'en-ja' ? 'ja' : 'en'}">${tx(c)}</span>`, { value: i, key: `chk-${i}`, cls: `fc-choice${cls}`, disabled: check.answered })}</li>`;
      }).join('')}</ol>
      ${check.answered ? nextButtons('check-next', '次へ →', 'chk-next') : '<p class="fc-help">答えを選ぶと、自動で次へ進みます<span class="fc-kbd">キーボード：<kbd>1</kbd>〜<kbd>4</kbd> で選ぶ</span></p>'}
    </div>
  </div>`;
}

function renderWordbook() {
  const wb = state.wordbook;
  if (wb.preview) return renderWordbookPreview();
  if (wb.guide) return renderCardGuide();
  const s = wb.session;
  const dir = state.direction;
  const total = s.words.length;
  if (wb.check && !wb.check.complete) return renderCheck();
  if (s.complete) {
    const studied = s.studied;
    const canTest = canMakeQuiz(studied, dir);
    const missed = s.missed.length;
    const known = s.batch.length - missed;
  const weakCount = weakWords().length;
    const check = wb.check;
    const perfect = check && check.missedNos.length === 0;
    return `<div class="shell fc fc-done">
      ${cardTop(`<span class="fc-count">${s.batchStart + 1}〜${s.batchEnd}語目</span>`, s.isLastBatch ? '' : '語数')}
      ${stages('結果')}
      <section class="fc-summary" aria-labelledby="wb-done">
        <h1 id="wb-done">${wb.weak && s.isLastBatch && !weakCount ? '苦手な語がなくなりました！' : perfect ? '全問正解！' : s.isLastBatch ? '最後まで確認しました！' : `この${s.batch.length}語が終わりました`}</h1>
        ${check ? `<div class="fc-result"><p><span>今回の得点</span><b>${check.score}</b></p><p><span>最大コンボ</span><b>${check.maxCombo}</b></p><p><span>合計</span><b>${wb.totalScore ?? 0}</b></p></div>` : ''}
        <div class="fc-score"><p class="is-ok"><b>${known}</b><span>覚えた</span></p><p class="is-ng"><b>${missed}</b><span>もう一度</span></p></div>
        <ul class="fc-list">${s.batch.map((w) => {
          const m = s.marks[w.no];
          return `<li class="${m === 'known' ? 'is-ok' : 'is-ng'}"><span class="fc-list-mark" aria-label="${m === 'known' ? '覚えた' : 'もう一度'}">${m === 'known' ? '○' : '✕'}</span><b lang="en" data-fit>${tx(w.english)}</b><span>${tx(w.japanese)}</span></li>`;
        }).join('')}</ul>
        <p class="note">${check ? '4択のチェックで1回目に正解した語が「覚えた」になります。' : ''}${wb.weak ? '苦手な語は、4択で正解すると減ります。' : `ここまでに学習した語：先頭から${s.batchEnd}語（全${total}語）`}</p>
      </section>
      <div class="fc-bottom wb-actions">
        ${s.isLastBatch
          ? (weakCount ? btn('weak-cards', `苦手な${weakCount}語をまとめて練習`, { cls: 'primary big' }) : '')
          : (missed ? btn('wb-review', `「もう一度」の${missed}語を復習`, { cls: 'secondary big' }) : '')}
        ${s.isLastBatch
          ? (wb.weak ? btn('home', '最初の画面に戻る', { key: 'weak-home', cls: weakCount ? 'secondary big' : 'primary big' })
            : btn('wb-restart-all', `全${total}語を最初からやり直す`, { cls: weakCount ? 'secondary big' : 'primary big' }))
          : btn('wb-next', `次の${Math.min(s.batchSize, total - s.batchEnd)}語へ進む →`, { cls: 'primary big' })}
        <div class="fc-split">
          ${wb.weak ? btn('weak-test', '苦手な語を4択で', { cls: 'secondary', disabled: !weakCount }) : btn('wb-test', `${s.batchEnd}語でテスト`, { cls: 'secondary', disabled: !canTest })}
          ${btn('wb-repeat', `この${s.batch.length}語をもう一度`, { cls: 'secondary' })}
        </div>
      </div>
    </div>`;
  }
  const word = s.current;
  const prompt = promptOf(word, dir);
  const mark = s.marks[word.no];
  const flash = wb.flash;
  const enter = wb.lastCard !== `${word.no}|${s.visited.length}|${s.batchStart}`;
  wb.lastCard = `${word.no}|${s.visited.length}|${s.batchStart}`;
  const dots = s.round.map((w, i) => {
    const done = s.visited.includes(w.no);
    const m = done ? s.marks[w.no] : null;
    return `${i === s.index ? 'is-now ' : ''}${m === 'known' ? 'is-ok' : m === 'review' ? 'is-ng' : ''}`;
  });
  const answer = dir === 'en-ja' ? word.japanese : word.english;
  const left = s.round.length - s.visited.length;
  return `<div class="shell fc">
    ${cardTop(`<span class="fc-count">${s.reviewWords ? '復習 ' : ''}${s.index + 1} / ${s.round.length}</span>${roundDots(dots, s.visited.length)}`, '使い方')}
    ${stages('カード')}
    <p class="fc-range"><span>${s.reviewWords ? '「もう一度」の語' : wb.weak ? '苦手な語' : `${s.batchStart + 1}〜${s.batchEnd}語目`}</span><span>得点 <b>${wb.totalScore ?? 0}</b>・覚えた ${s.knownCount} / ${total}</span></p>
    ${prefButtons(true)}
    <div class="fc-stack${left > 1 ? ' has-next' : ''}">
    <section class="fc-card${enter ? ' is-enter' : ''}${s.revealed ? ' is-revealed' : ''}${cardPrefs.meaning ? ' is-together' : ''}${flash ? ` is-flash is-${flash === 'known' ? 'ok' : 'ng'}` : ''}" data-card aria-labelledby="wb-word">
      <p class="fc-meta"><span>No. ${word.no}</span><span>${esc(word.chapter)}</span></p>
      ${mark ? `<p class="fc-prev ${mark === 'known' ? 'is-ok' : 'is-ng'}">前回：${mark === 'known' ? '覚えた' : 'もう一度'}</p>` : ''}
      <div class="fc-face">
        <h1 id="wb-word" class="fc-word" data-fit lang="${dir === 'en-ja' ? 'en' : 'ja'}">${tx(prompt)}</h1>
        ${dir === 'en-ja' && word.pronunciation ? `<p class="fc-pron">${esc(word.pronunciation)}</p>` : ''}
        ${dir === 'en-ja' ? speakButton() : ''}
      </div>
      ${s.revealed ? `<div class="fc-answer" role="status">
          <p class="fc-answer-text" data-fit lang="${dir === 'en-ja' ? 'ja' : 'en'}">${tx(answer)}</p>
          ${dir === 'ja-en' && word.pronunciation ? `<p class="fc-pron">${esc(word.pronunciation)}</p>` : ''}
          ${dir === 'ja-en' ? speakButton() : ''}
        </div>`
        : `<p class="fc-tap">${dir === 'en-ja' ? '意味' : '英単語'}を思い出したら<br><b>タップして答えを見る</b></p>`}
      ${flash ? `${autoBar()}<p class="fc-stamp">${flash === 'known' ? '○ 覚えた' : '✕ もう一度'}</p>` : `<p class="fc-stamp fc-stamp-ok" aria-hidden="true">○ 覚えた</p><p class="fc-stamp fc-stamp-ng" aria-hidden="true">✕ もう一度</p>`}
    </section>
    </div>
    <div class="fc-bottom">
      <div class="fc-actions">
        ${btn('wb-mark', '<b aria-hidden="true">✕</b><span>もう一度</span><small>まだ自信がない</small>', { value: 'review', key: 'mark-review', cls: 'fc-btn fc-ng', disabled: !!flash })}
        ${s.revealed ? btn('wb-move', '<span aria-hidden="true">↶</span><small>1つ前</small>', { value: s.index - 1, key: 'wb-prev', cls: 'fc-btn fc-mid', disabled: s.index === 0 || !!flash, attrs: 'aria-label="1つ前のカード"' })
          : btn('wb-reveal', '<span>答え</span>', { cls: 'fc-btn fc-mid fc-flip', disabled: !!flash })}
        ${btn('wb-mark', '<b aria-hidden="true">○</b><span>覚えた</span><small>もう分かる</small>', { value: 'known', key: 'mark-known', cls: 'fc-btn fc-ok', disabled: !!flash })}
      </div>
      <p class="fc-help">カードを左右に払っても選べます<span class="fc-kbd">キーボード：${cardPrefs.meaning ? '' : '<kbd>Space</kbd> 答え・'}<kbd>←</kbd> もう一度・<kbd>→</kbd> 覚えた</span></p>
    </div>
  </div>`;
}

/** カードを指で左右に払う（払ったカードは画面の外へ飛んでいく）・タップで答えを見る。 */
let swipe = null;
app.addEventListener('pointerdown', (event) => {
  const card = event.target.closest('[data-card]');
  if (!card || event.target.closest('button') || state.wordbook?.flash) return;
  swipe = { card, x: event.clientX, y: event.clientY, dx: 0, id: event.pointerId, moved: false };
  card.style.transition = 'none';
  card.setPointerCapture?.(event.pointerId);
});
app.addEventListener('pointermove', (event) => {
  if (!swipe || event.pointerId !== swipe.id) return;
  const dx = event.clientX - swipe.x;
  const dy = event.clientY - swipe.y;
  if (!swipe.moved && Math.abs(dx) < 8) return;
  if (!swipe.moved && Math.abs(dy) > Math.abs(dx)) { swipe.card.style.transition = ''; swipe = null; return; } // 縦のスクロールを優先
  swipe.moved = true;
  swipe.dx = dx;
  swipe.card.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`;
  swipe.card.style.setProperty('--swipe-ok', String(Math.max(0, Math.min(1, dx / 90))));
  swipe.card.style.setProperty('--swipe-ng', String(Math.max(0, Math.min(1, -dx / 90))));
});
const endSwipe = (event) => {
  if (!swipe || event.pointerId !== swipe.id) return;
  const { card, dx, moved } = swipe;
  swipe = null;
  card.style.transition = '';
  const reset = () => { card.style.transform = ''; card.style.removeProperty('--swipe-ok'); card.style.removeProperty('--swipe-ng'); };
  if (event.type === 'pointercancel') { reset(); return; }
  const s = state.wordbook.session;
  if (moved && Math.abs(dx) > 80) {
    const status = dx > 0 ? 'known' : 'review';
    if (status === 'review' && !s.revealed) { reset(); markCard(status); return; } // 答えを見せてから
    card.style.transition = 'transform .22s ease-in, opacity .22s ease-in';
    card.style.transform = `translateX(${dx > 0 ? 130 : -130}vw) rotate(${dx > 0 ? 28 : -28}deg)`;
    card.style.opacity = '0';
    setTimeout(() => markCard(status, true), 200);
    return;
  }
  reset();
  if (!moved && !s.revealed) { s.reveal(); sfx('flip'); render({ focus: 'mark-known' }); }
};
app.addEventListener('pointerup', endSwipe);
app.addEventListener('pointercancel', endSwipe);
onVoiceReady(() => { if (state.screen === 'quiz' || (state.screen === 'wordbook' && !state.wordbook?.preview)) render(); });

// ---------- 紙からスマホへ ----------
/** 範囲表・練習プリント・解答用紙の右上に置くQRコード。問題用紙には、テスト中に同じ問題を開けてしまうので載せない。 */
function printQr() {
  try { return `<div class="pr-qr">${qrSvg(shareUrl(), 'この範囲をスマホで練習するQRコード')}<span>スマホで練習</span></div>`; } catch { return ''; } // 長すぎてQRコードにできない範囲
}

// ---------- 単語帳プリント ----------
function sheetHtml(words, mode, page, pageCount) {
  return mode === 'practice' ? practiceSheetHtml(words, page, pageCount) : listSheetHtml(words, page, pageCount);
}

/** 範囲表：練習欄なしの2段組。columns は [左の段の語, 右の段の語]。 */
function listSheetHtml(columns, page, pageCount) {
  const total = state.wordbook.session.words.length;
  const pron = hasPronunciation(state.dataset);
  const table = (words) => `<table class="rl-table">
      <colgroup><col class="r-no"><col class="r-en"><col class="r-ja"></colgroup>
      <thead><tr><th scope="col">No.</th><th scope="col">英単語${pron ? '・発音' : ''}</th><th scope="col">日本語の意味</th></tr></thead>
      <tbody>${words.map((w) => `<tr><td class="no"><span>□</span>${w.no}</td><td><strong>${nl(w.english)}</strong>${pron && w.pronunciation ? `<small>${esc(w.pronunciation)}</small>` : ''}</td><td>${nl(w.japanese)}</td></tr>`).join('')}</tbody>
    </table>`;
  const qr = printQr();
  return `<article class="wb-sheet wb-sheet-list has-qr">
    ${qr}
    <header class="pr-header">
      <div class="pr-title">
        <h2>英単語テスト 範囲表</h2>
        <p>${esc(info().label)}　テスト範囲：${esc(label())}　${total}語　テスト番号 ${esc(testNo())}</p>
      </div>
      <p class="pr-name">名前<i></i></p>
    </header>
    <p class="rl-note">テストに出る単語の一覧です（左の段 → 右の段の順）。覚えた単語の□に印を付けましょう。${qr ? '<b>スマホで練習 →</b>' : ''}</p>
    <div class="rl-cols">${columns.map(table).join('')}</div>
    <footer class="wb-sheet-footer">${page + 1} / ${pageCount} ページ</footer>
  </article>`;
}

/**
 * 練習プリント：No.｜問題｜①②見て書く｜③かくして書く ┊ 答え。
 * 答えは右端に置き、折り線で裏へ折ると隠れる。向きはテストと同じ。行を詰め、少ない枚数でたくさん書ける。
 */
function practiceSheetHtml(words, page, pageCount) {
  const total = state.wordbook.session.words.length;
  const pron = hasPronunciation(state.dataset);
  const jaEn = state.direction === 'ja-en';
  const en = (w) => `<strong>${nl(w.english)}</strong>${pron && w.pronunciation ? `<small>${esc(w.pronunciation)}</small>` : ''}`;
  const ja = (w) => `<strong>${nl(w.japanese)}</strong>`;
  const [question, answer] = jaEn ? [ja, en] : [en, ja];
  const what = jaEn ? '英単語' : '意味';
  return `<article class="wb-sheet wb-sheet-practice${jaEn ? ' is-ja-en' : ''} has-qr">
    ${printQr()}
    <header class="pr-header">
      <div class="pr-title">
        <h2>英単語 練習プリント <span>${dirLabel()}</span></h2>
        <p>${esc(info().label)}　テスト範囲：${esc(label())}　${total}語　テスト番号 ${esc(testNo())}</p>
      </div>
      <p class="pr-name">名前<i></i></p>
    </header>
    <ol class="pr-steps">
      <li><b>①②</b>右の答えを見ながら${what}を書く</li>
      <li><b>③</b>答えを折り線で裏へ折ってかくし、何も見ずに書く</li>
      <li><b>✓</b>開いて答え合わせ。まちがえたら□に印</li>
    </ol>
    <table class="pr-table">
      <colgroup><col class="p-no"><col class="p-q"><col class="p-w"><col class="p-w"><col class="p-w p-test"><col class="p-a"></colgroup>
      <thead><tr><th scope="col">No.</th><th scope="col">${jaEn ? '日本語の意味' : `英単語${pron ? '・発音' : ''}`}</th><th scope="col">① 見て書く</th><th scope="col">② 見て書く</th><th scope="col" class="p-test">③ かくして書く</th><th scope="col" class="p-a">答え <span>✂ 山折り</span></th></tr></thead>
      <tbody>${words.map((w) => `<tr><td class="no">${w.no}<span>□</span></td><td class="q">${question(w)}</td><td></td><td></td><td class="p-test"></td><td class="a">${answer(w)}</td></tr>`).join('')}</tbody>
    </table>
    <footer class="wb-sheet-footer">${page + 1} / ${pageCount} ページ</footer>
  </article>`;
}

/** 印刷と同じ幅・文字で全行を描き、行高を実測して改ページを決める。 */
function measurePages() {
  const wb = state.wordbook;
  const words = wb.session.words;
  const box = document.getElementById('measure');
  box.innerHTML = sheetHtml(wb.mode === 'list' ? [words] : words, wb.mode, 0, 1);
  const sheet = box.querySelector('.wb-sheet');
  const rows = [...sheet.querySelectorAll('tbody tr')];
  const footer = sheet.querySelector('.wb-sheet-footer');
  const rect = sheet.getBoundingClientRect();
  const pxPerMm = rect.width / 182; // 印刷領域の幅 = 210 - 14×2 mm
  const prefix = rows[0].getBoundingClientRect().top - rect.top;
  const footerH = footer.getBoundingClientRect().height + parseFloat(getComputedStyle(footer).marginTop);
  // 印刷領域の高さ 297 - 13×2 = 271mm。端数の丸めに 3mm の余裕を取る（文字を切らない）。
  const available = (271 - 3) * pxPerMm - prefix - footerH;
  const split = paginateWords(words, wb.mode, rows.map((r) => r.getBoundingClientRect().height), available);
  const heights = new Map(words.map((w, i) => [w, rows[i].getBoundingClientRect().height]));
  const pages = wb.mode === 'list' ? balanceLastPage(pairColumns(split), (w) => heights.get(w), available) : split;
  box.innerHTML = '';
  return pages;
}

function renderWordbookPreview() {
  const wb = state.wordbook;
  const pages = wb.pages ?? (wb.mode === 'list' ? pairColumns(paginateWords(wb.session.words, 'list')) : paginateWords(wb.session.words, wb.mode));
  const b4 = state.paper === 'B4';
  const papers = b4 ? pairSheets([pages.map((p, i) => () => sheetHtml(p, wb.mode, i, pages.length))]) : pages;
  const page = Math.min(wb.page, papers.length - 1);
  const paper = b4 ? b4Paper(papers[page].map((html) => html && html())) : `<div class="paper">${sheetHtml(pages[page], wb.mode, page, pages.length)}</div>`;
  const unit = b4 ? '枚' : 'ページ';
  return `<div class="shell wb-preview">
    <div class="toolbar">${wb.fromSetup ? btn('home', '← 設定に戻る', { cls: 'ghost' }) : btn('wb-close-preview', '← カード学習へ', { cls: 'ghost' })}${b4 ? '' : btn('wb-print', `全${pages.length}ページを印刷`, { cls: 'primary', disabled: !wb.pages })}</div>
    <h1 class="page-title">範囲表・練習プリント <small>${esc(info().label)}・${esc(label())}・${wb.session.words.length}語</small></h1>
    <div class="segmented" role="group" aria-label="プリントの種類">
      ${btn('wb-mode', '範囲表（2段組・1ページ80語まで）', { value: 'list', key: 'wbm-l', pressed: wb.mode === 'list' })}
      ${btn('wb-mode', '練習プリント（1ページ20語まで）', { value: 'practice', key: 'wbm-p', pressed: wb.mode === 'practice' })}
    </div>
    ${wb.mode === 'practice' ? `<div class="opt-row wb-direction"><span class="opt-label" id="wbd-label">練習の向き（テストと同じ）</span>
      <div class="segmented small" role="group" aria-labelledby="wbd-label">
        ${btn('wb-direction', '英語 → 日本語（意味を書く）', { value: 'en-ja', key: 'wbd-en', pressed: state.direction === 'en-ja' })}
        ${btn('wb-direction', '日本語 → 英語（英単語を書く）', { value: 'ja-en', key: 'wbd-ja', pressed: state.direction === 'ja-en' })}
      </div></div>` : ''}
    ${paperOptions(!!wb.pages)}
    <p class="note">${b4 ? `A4 ${pages.length}ページを、B4 ${papers.length}枚にまとめます。${pages.length === 1 ? '左右に同じ用紙を並べます（半分に切ると2人分）。' : ''}` : 'A4縦・倍率100%で印刷してください。ブラウザーのヘッダーとフッターはオフにします。「PDFに保存」も選べます。'}</p>
    <nav class="page-nav" aria-label="ページ">
      ${btn('wb-page', `← 前の${unit === '枚' ? '1枚' : unit}`, { value: page - 1, key: 'pg-prev', cls: 'ghost', disabled: page === 0 })}
      <span aria-live="polite">${page + 1} / ${papers.length} ${unit}</span>
      ${btn('wb-page', `次の${unit === '枚' ? '1枚' : unit} →`, { value: page + 1, key: 'pg-next', cls: 'ghost', disabled: page >= papers.length - 1 })}
    </nav>
    <div class="sheet-scroll" tabindex="0" role="region" aria-label="プリントの見本（横にスクロールできます）">${paper}</div>
  </div>`;
}

function afterWordbookRender() {
  const wb = state.wordbook;
  if (!wb.preview || wb.pages) return;
  // 文字の読み込み後に実測して描き直す
  document.fonts.ready.then(() => {
    if (state.wordbook !== wb || wb.pages) return;
    wb.pages = measurePages();
    render();
  });
}

function printWordbook() {
  const wb = state.wordbook;
  if (!wb.pages) return;
  $print.wordbook.innerHTML = wb.pages.map((p, i) => sheetHtml(p, wb.mode, i, wb.pages.length)).join('');
  printNow('wordbook');
}

// ---------- テスト印刷 ----------
/** テストの用紙（問題用紙・解答用紙）の部品。A4の印刷（testSheets）とB4のページ分け（testPages）で共通。 */
function testParts(items, bank) {
  const dir = state.direction;
  const pron = showPron();
  const total = items.length;
  const bankOn = state.printHint === 'wordbank';
  const instruction = (dir === 'en-ja' ? '次の英単語の意味を日本語で書きなさい。' : '次の日本語を英語で書きなさい。')
    + (bankOn ? '（下の語群から選んで書くこと）' : '');
  const meta = `<p><span>${esc(info().label)}</span>　<span>テスト範囲：${esc(label())}</span>　<span>${total}問</span>　<span>テスト番号 ${esc(testNo())}</span></p>`;
  const title = (text) => `<div class="pr-title"><h2>${text} <span>${dirLabel()}</span></h2>${meta}</div>`;
  // 日→英の解答欄は英語ノートの4本線（3本目が基線）。英→日は大きめの空欄。
  const blank = () => (dir === 'ja-en' ? '<i class="eng-lines" aria-hidden="true"></i>' : '');
  const prompt = (it) => `<span class="pt-word">${nl(promptOf(it.word, dir))}</span>${pron && dir === 'en-ja' && it.word.pronunciation ? `<small>${esc(it.word.pronunciation)}</small>` : ''}`;
  const row = (cell) => (it, i) => `<li><span class="pt-n">${i + 1}</span><span class="pt-q">${prompt(it)}</span><span class="pt-a">${cell(it)}</span></li>`;
  const listCls = `pt-table${dir === 'ja-en' ? ' is-ja-en' : ''}`;
  const qr = printQr();
  const questions = {
    cls: '', listCls, rows: items.map(row(blank)), bank: bankOn ? bank.map((a) => `<li>${nl(a)}</li>`) : [],
    head: `<header class="pr-header pt-header">
        ${title('英単語テスト')}
        <p class="pr-name">名前<i></i></p>
        <div class="pt-score" aria-label="得点"><span>得点</span><em>／ ${total}</em></div>
      </header>
      <p class="pt-instruction">${instruction}</p>`,
  };
  const answers = {
    cls: ` pt-answers-sheet ${state.printOutput === 'answers' ? 'first' : ''} has-qr`, listCls, bank: [],
    rows: items.map(row((it) => `<span class="keep-lines">${esc(it.answer)}</span>${pron && dir === 'ja-en' && it.word.pronunciation ? `<small>${esc(it.word.pronunciation)}</small>` : ''}<small class="pt-src">No.${it.word.no}</small>`)),
    head: `${qr}
      <header class="pr-header pt-header">
        ${title('英単語テスト　解答')}
        <div class="pt-score is-key"><span>満点</span><em>${total}点</em></div>
      </header>
      <p class="pt-instruction">各1点。答えの下の「No.」は単語帳の番号です（復習用）。${qr ? '右上のQRコードから、スマホで復習できます。' : ''}</p>`,
  };
  return { questions: [questions], both: [questions, answers], answers: [answers] }[state.printOutput];
}

const bankHtml = (rows) => (rows.length ? `<aside class="pt-bank"><p><b>語群</b></p><ul>${rows.join('')}</ul></aside>` : '');

/** 問題用紙・解答用紙を、それぞれ1続きのHTMLで返す。罫線の表は2段に流し込み、ページの分かれ目は印刷するブラウザーが決める。 */
const testSheets = (items, bank) => testParts(items, bank).map((part) => `
    <div class="pt-sheet${part.cls}">
      ${part.head}
      <ol class="${part.listCls}">${part.rows.join('')}</ol>
      ${bankHtml(part.bank)}
    </div>`);

/**
 * B4用に、問題用紙・解答用紙をA4の1ページずつに分ける。行の高さは実測する。
 * 両方を出すときは、左右に並べて見比べられるように、同じページに同じ問題を載せる（高いほうの行に合わせて分ける）。
 */
function testPages(items, bank) {
  const box = document.getElementById('measure');
  const measured = testParts(items, bank).map((part) => {
    const cols = (columns) => `<div class="pt-cols">${columns.map((rows) => `<ol class="${part.listCls}">${rows.join('')}</ol>`).join('')}</div>`;
    const page = (head, body) => `<div class="pt-sheet${part.cls}">${head}${body}</div>`;
    box.innerHTML = page(part.head, cols([part.rows]) + bankHtml(part.bank));
    const top = box.getBoundingClientRect().top;
    const full = (271 - 3) * (box.getBoundingClientRect().width / 182); // 印刷領域の高さから、丸めの余裕を引く
    const head = box.querySelector('.pt-cols').getBoundingClientRect().top - top;
    const heights = [...box.querySelectorAll('.pt-table > li')].map((li) => li.getBoundingClientRect().height - 1);
    const aside = box.querySelector('.pt-bank');
    const gap = aside ? parseFloat(getComputedStyle(aside).marginTop) : 0;
    const bankTop = aside?.getBoundingClientRect().top;
    const bankSpace = aside ? aside.getBoundingClientRect().bottom - aside.querySelector('ul').getBoundingClientRect().bottom : 0;
    const bankRows = [...box.querySelectorAll('.pt-bank li')].map((li, i) => ({ html: part.bank[i], top: li.offsetTop, bottom: li.getBoundingClientRect().bottom - bankTop + bankSpace }));
    box.innerHTML = '';
    return { part, cols, page, full, head, heights, gap, bankRows };
  });
  const full = Math.min(...measured.map((m) => m.full));
  const head = Math.max(...measured.map((m) => m.head));
  const heightOf = (i) => Math.max(...measured.map((m) => m.heights[i]));
  const availableOf = (i) => (i ? full : full - head);
  const pages = paginateTest(items.map((_, i) => i), heightOf, availableOf);

  return measured.map(({ part, cols, page, gap, bankRows }) => {
    const bodies = pages.map((columns) => cols(columns.map((column) => column.map((i) => part.rows[i]))));
    if (bankRows.length) {
      const used = Math.max(...pages.at(-1).map((column) => column.reduce((h, i) => h + heightOf(i), 1)));
      if (used + gap + bankRows.at(-1).bottom <= availableOf(pages.length - 1)) bodies[bodies.length - 1] += bankHtml(part.bank);
      else {
        // 入りきらない語群は次のページへ。1ページより長いときは、行の切れ目で分ける
        let start = null;
        let chunk = [];
        const flush = () => { if (chunk.length) bodies.push(bankHtml(chunk)); chunk = []; };
        for (const row of bankRows) {
          start ??= row.top;
          if (chunk.length && row.top !== chunk.lastTop && row.bottom - (start - bankRows[0].top) > full - gap) { flush(); start = row.top; }
          chunk.push(row.html);
          chunk.lastTop = row.top;
        }
        flush();
      }
    }
    return bodies.map((body, i) => page(i ? '' : part.head, body + (bodies.length > 1 ? `<p class="pt-page">${i + 1} / ${bodies.length} ページ</p>` : '')));
  });
}

const renderTestPrint = (items, bank) => testSheets(items, bank).join('');

// ---------- 操作 ----------
const toggle = (list, id) => sortedUnique(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

const actions = {
  home: goSetup,
  mode: (v) => { state.mode = v; state.notice = ''; },
  'open-share': () => { state.screen = 'share'; return { focusMain: true }; },
  'leave-link': leaveLink,
  'copy-link': () => { copyLink(); },
  'copy-result': () => { copyResult(); },
  another: startAnother,
  'save-qr': () => { saveQr().catch(() => shareStatus('画像を保存できませんでした。')); },
  dataset: (v) => selectDataset(v),
  grade: (v) => { state.scope.grades = toggle(state.scope.grades, Number(v)); },
  'grades-all': () => { state.scope.grades = state.scope.grades.length === 5 ? [] : [...ALL_GRADES]; },
  'grade-full-range': () => { Object.assign(state.scope, { rangeMode: 'section', sections: state.sections.map((s) => s.id), levels: [...ALL_LEVELS] }); },
  'target-part': (v) => { Object.assign(state.scope, { rangeMode: 'section', sections: [...targetParts(state.words)[Number(v)].sections] }); },
  level: (v) => { state.scope.levels = toggle(state.scope.levels, Number(v)); },
  'levels-all': () => { state.scope.levels = state.scope.levels.length === 5 ? [] : [...ALL_LEVELS]; },
  'range-mode': (v) => { state.scope.rangeMode = v; },
  section: (v) => { state.scope.sections = toggle(state.scope.sections, Number(v)); },
  'sections-all': () => { state.scope.sections = state.sections.map((s) => s.id); },
  'sections-none': () => { state.scope.sections = []; },
  'section-group': (value) => {
    const ids = value.split(',').map(Number);
    const all = ids.every((id) => state.scope.sections.includes(id));
    state.scope.sections = all ? state.scope.sections.filter((id) => !ids.includes(id)) : sortedUnique([...state.scope.sections, ...ids]);
  },
  direction: (v) => { state.direction = v; },
  'choice-level': (v) => { state.choiceLevel = v; },
  count: (v) => { state.requested = v === 'all' ? 'all' : Number(v); },
  'new-number': () => { state.testNumber = newTestNumber(); },
  'print-output': (v) => { state.printOutput = v; clearPdf(); },
  'print-hint': (v) => { state.printHint = v; clearPdf(); },
  paper: (v) => { if (state.paper !== v) { state.paper = v; clearPdf(); if (state.wordbook) state.wordbook.page = 0; } },
  'make-pdf': () => { makePdf(); },
  'share-pdf': () => { sharePdf(); },
  'preview-test': openTestPreview,
  'print-test': printTest,
  'start-test': startTest,
  'open-wordbook': () => openWordbook(false),
  'open-wordbook-print': () => openWordbook(true),
  resume: (id) => { resume(progress.get(id)).catch(() => { progress.remove(id); goSetup(); }); },
  'clear-ask': () => { state.clearAsk = true; return { focus: 'clear-no' }; },
  'clear-no': () => { state.clearAsk = false; },
  'clear-yes': () => { progress.clear(); weak.clear(); Object.assign(state, { clearAsk: false, recent: null }); return { focusMain: true }; },
  'hold-auto': () => { holdAuto(); return { focus: state.screen === 'quiz' ? 'next' : 'chk-next' }; },
  'weak-cards': openWeakCards,
  'weak-test': startWeakTest,
  answer: (v) => answer(v),
  next, skip, retry,
  'quit-quiz': () => {
    if (state.run?.origin.type === 'wordbook' && state.wordbook) { state.run = null; state.screen = 'wordbook'; render({ focusMain: true }); }
    else goSetup();
  },
  'wb-reveal': () => { state.wordbook.session.reveal(); sfx('flip'); return { focus: 'mark-known' }; },
  'wb-mark': (v) => markCard(v),
  speak: () => {
    const wb = state.wordbook;
    const word = state.screen === 'quiz' ? state.run.results[state.run.index].item.word
      : wb?.check && !wb.check.complete ? wb.check.current.word : wb?.session.current;
    if (word) speak(word.english);
  },
  'check-answer': (v) => checkAnswer(v),
  'check-next': () => checkNext(),
  'pref-voice': () => { cardPrefs.autoVoice = !cardPrefs.autoVoice; if (!cardPrefs.autoVoice) stopSpeaking(); lastSpoken = ''; },
  // オフにしたときは、今のカードの意味もかくす
  'pref-meaning': () => { cardPrefs.meaning = !cardPrefs.meaning; if (!cardPrefs.meaning) state.wordbook.session.revealed = false; },
  'pref-sound': () => { cardPrefs.sound = !cardPrefs.sound; },
  'card-size': (v) => {
    const s = state.wordbook.session;
    const wanted = v === 'all' ? 'all' : Number(v);
    if (s.setBatchSize(resolveBatchSize(wanted, s.words.length))) state.cardSize = wanted;
  },
  'guide-open': () => { state.wordbook.guide = 'help'; stopSpeaking(); return { focusMain: true }; },
  'guide-close': () => { state.wordbook.guide = null; return { focusMain: true }; },
  'wb-move': (v) => { state.wordbook.session.move(Number(v)); },
  'wb-next': () => { state.wordbook.check = null; state.wordbook.session.nextBatch(); return { focus: 'wb-reveal' }; },
  'wb-repeat': () => { state.wordbook.check = null; state.wordbook.session.repeatBatch(); return { focus: 'wb-reveal' }; },
  'wb-review': () => { state.wordbook.check = null; state.wordbook.session.reviewMissed(); return { focus: 'wb-reveal' }; },
  'wb-restart-all': () => { state.wordbook.check = null; state.wordbook.session.restartAll(); return { focus: 'wb-reveal' }; },
  'wb-test': startWordbookTest,
  'wb-preview': () => { Object.assign(state.wordbook, { preview: true, page: 0 }); return { focusMain: true }; },
  'wb-close-preview': () => { state.wordbook.preview = false; return { focusMain: true }; },
  'wb-mode': (v) => { clearPdf(); if (state.wordbook.mode !== v) Object.assign(state.wordbook, { mode: v, page: 0, pages: null }); },
  // 練習の向きはテストの向きと共通（設定画面の「出題の形」も変わる）
  'wb-direction': (v) => { if (state.direction !== v) { clearPdf(); state.direction = v; Object.assign(state.wordbook, { page: 0, pages: null }); } },
  'wb-page': (v) => { state.wordbook.page = Number(v); },
  'wb-print': printWordbook,
};
// 自分で描画する操作（非同期・画面遷移を含む）
const selfRendering = new Set(['home', 'resume', 'weak-cards', 'weak-test', 'leave-link', 'copy-link', 'copy-result', 'another', 'save-qr', 'make-pdf', 'share-pdf', 'dataset', 'print-test', 'preview-test', 'start-test', 'open-wordbook', 'open-wordbook-print', 'answer', 'next', 'skip', 'retry', 'quit-quiz', 'wb-test', 'wb-print', 'wb-mark', 'speak', 'check-answer', 'check-next']);

document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const name = el.dataset.action;
  const fn = actions[name];
  if (!fn) return;
  const opts = fn(el.dataset.value);
  if (!selfRendering.has(name)) render(opts ?? {});
});

app.addEventListener('input', (event) => {
  const el = event.target;
  const field = el.dataset.input;
  if (!field) return;
  if (field === 'testNumber') {
    const digits = el.value.replace(/\D/g, '').slice(0, 8);
    if (digits !== el.value) el.value = digits;
    state.testNumber = digits;
  } else if (field === 'startNo' || field === 'endNo') {
    const n = Number(el.value);
    if (Number.isInteger(n) && n > 0) state.scope[field] = n;
  } else if (field === 'requested') {
    const n = Number(el.value);
    if (Number.isInteger(n) && n > 0) state.requested = n;
  } else if (field === 'pronunciation') {
    state.pronunciation = el.checked;
    return render();
  }
  refreshSummary();
});

// 押している間は描き直しを待ち、クリックが届いてから描き直す。
let pointerHeld = false;
let pendingRender = false;
document.addEventListener('pointerdown', () => { pointerHeld = true; }, true);
const releasePointer = () => {
  pointerHeld = false;
  if (!pendingRender) return;
  pendingRender = false;
  setTimeout(() => { if (state.screen === 'setup') render(); }, 0); // click の処理のあと
};
document.addEventListener('pointerup', releasePointer, true);
document.addEventListener('pointercancel', releasePointer, true);

app.addEventListener('change', (event) => {
  const field = event.target.dataset.input;
  if (field === 'testNumber' && !state.testNumber) state.testNumber = DEFAULT_TEST_NUMBER;
  if (field === 'requested') state.requested = Math.max(1, Math.min(Number(state.requested) || 1, Math.max(1, pool().length)));
  if (field === 'startNo' || field === 'endNo') {
    const max = state.words.at(-1)?.no ?? 1;
    state.scope[field] = Math.max(1, Math.min(state.scope[field], max));
  }
  if (!field || field === 'pronunciation') return;
  if (pointerHeld) {
    // 値だけ先にそろえ、画面の描き直しはクリックのあと
    if (field === 'requested') event.target.value = state.requested;
    if (field === 'startNo' || field === 'endNo') event.target.value = state.scope[field];
    if (field === 'testNumber') event.target.value = state.testNumber;
    pendingRender = true;
    return;
  }
  render();
});

document.addEventListener('keydown', (event) => {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.matches?.('input, textarea, select')) return;
  if (state.screen === 'quiz') {
    const run = state.run;
    const answered = run.results[run.index].choice !== null;
    const n = '1234'.indexOf(event.key);
    if (!answered && n >= 0) { event.preventDefault(); answer(run.results[run.index].item.choices[n]); }
    else if (answered && event.key === 'Enter' && !event.target.matches?.('button')) { event.preventDefault(); next(); }
  } else if (state.screen === 'wordbook' && state.wordbook.guide) {
    // 使い方の画面では、カードのキー操作を受け付けない
  } else if (state.screen === 'wordbook' && !state.wordbook.preview && state.wordbook.check && !state.wordbook.check.complete) {
    const check = state.wordbook.check;
    const n = '1234'.indexOf(event.key);
    if (!check.answered && n >= 0) { event.preventDefault(); checkAnswer(n); }
    else if (check.answered && event.key === 'Enter' && !event.target.matches?.('button')) { event.preventDefault(); checkNext(); }
  } else if (state.screen === 'wordbook' && !state.wordbook.preview && !state.wordbook.session.complete) {
    const s = state.wordbook.session;
    if ((event.key === ' ' || event.key === 'Enter') && !s.revealed && !event.target.matches?.('button')) { event.preventDefault(); s.reveal(); render({ focus: 'mark-known' }); }
    else if (['1', 'ArrowLeft'].includes(event.key)) { event.preventDefault(); markCard('review'); }
    else if (['2', 'ArrowRight'].includes(event.key)) { event.preventDefault(); markCard('known'); }
  }
});

// ---------- WebMCP（対応ブラウザーだけ） ----------
// 外部から start_vocabulary_test で条件を受け取り、設定画面と同じ状態にしてから通常の startTest で始める。
function registerWebMcp() {
  const context = document.modelContext;
  if (!context?.registerTool) return;
  const execute = async (input) => {
    const dataset = datasetOfInput(input);
    const words = await library.load(dataset);
    const plan = planFromInput(input, words);
    Object.assign(state, {
      dataset, words, sections: sectionsOf(words), scope: plan.scope, direction: plan.direction,
      requested: plan.requested, testNumber: plan.testNumber, pronunciation: plan.pronunciation, choiceLevel: DEFAULT_CHOICE_LEVEL, wordbook: null, linked: false, mode: 'teacher',
    });
    startTest();
    return { status: 'started', questions: state.run.items.length, direction: plan.direction, test_number: plan.testNumber };
  };
  try {
    Promise.resolve(context.registerTool({ ...START_TOOL, execute }))
      .catch((error) => console.warn('WebMCP registration failed', error));
  } catch (error) {
    console.warn('WebMCP registration failed', error);
  }
}
registerWebMcp();

window.addEventListener('afterprint', () => { delete document.body.dataset.print; });

// 同じタブで別の配布リンクを開いたとき
window.addEventListener('hashchange', () => { openLink(); });

openLink().then(async (opened) => {
  if (opened) return;
  await selectDataset('base');
  await findRecent();
  if (state.recent && state.screen === 'setup') render();
}).catch((error) => {
  app.innerHTML = `<div class="shell"><p class="warn" role="alert">教材を読み込めませんでした。rebuild フォルダで <code>npm start</code> を実行し、表示されたアドレスを開いてください。</p><p class="note">${esc(error.message)}</p></div>`;
});
