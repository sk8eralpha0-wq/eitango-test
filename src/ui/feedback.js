// 効果音と英語の読み上げ。音声ファイルは使わず、ブラウザーの機能で作る。
// 読み上げは端末内の声を優先する（ネット経由の声だと、単語の文字が音声サービスに送られるため）。

let ctx = null;
const audio = () => {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC) return null;
  ctx ??= new AC();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
};

/** 短い音を鳴らす。notes は [周波数Hz, 開始秒, 長さ秒] の並び。 */
function play(notes, type = 'sine', volume = 0.18) {
  const ac = audio();
  if (!ac) return;
  const now = ac.currentTime + 0.01;
  for (const [freq, start, length] of notes) {
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now + start);
    gain.gain.setValueAtTime(0, now + start);
    gain.gain.linearRampToValueAtTime(volume, now + start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + start + length);
    osc.connect(gain).connect(ac.destination);
    osc.start(now + start);
    osc.stop(now + start + length + 0.02);
  }
}

export const sounds = {
  /** 正解。コンボが続くほど少し高くなる。 */
  correct(combo = 1) {
    const up = Math.min(combo - 1, 6) * 40;
    play([[880 + up, 0, 0.12], [1320 + up, 0.08, 0.22]].concat(combo >= 3 ? [[1760 + up, 0.17, 0.25]] : []));
  },
  wrong() { play([[220, 0, 0.16], [165, 0.12, 0.26]], 'triangle', 0.22); },
  known() { play([[990, 0, 0.09], [1480, 0.05, 0.12]], 'sine', 0.12); },
  review() { play([[392, 0, 0.12]], 'triangle', 0.14); },
  flip() { play([[660, 0, 0.05]], 'sine', 0.06); },
  finish() { play([[784, 0, 0.14], [988, 0.1, 0.14], [1175, 0.2, 0.14], [1568, 0.3, 0.35]], 'sine', 0.16); },
};

export const canSpeak = typeof globalThis.speechSynthesis !== 'undefined' && typeof globalThis.SpeechSynthesisUtterance !== 'undefined';

function englishVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => /^en(-|_|$)/i.test(v.lang));
  return voices.find((v) => v.localService && /en[-_]US/i.test(v.lang))
    ?? voices.find((v) => v.localService)
    ?? null;
}

let current = null; // 読み上げ中の声。変数に残さないと、途中で消えてしまうブラウザーがある
const RETRY_MS = 1200;

function start(text, voice, again) {
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  u.rate = 0.9;
  let started = false;
  u.onstart = () => { started = true; };
  current = u;
  // 何も鳴っていないときに止める命令を出すと、直後の読み上げまで消えるブラウザーがある
  if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
  speechSynthesis.resume?.();
  speechSynthesis.speak(u);
  // 始まらないまま消えたときだけ、一度やり直す
  if (again) setTimeout(() => { if (current === u && !started && !speechSynthesis.speaking) start(text, voice, false); }, RETRY_MS);
}

/** 英語を読み上げる。端末内の英語の声がなければ（まだ届いていなければ）読み上げず false を返す。 */
export function speak(text) {
  if (!canSpeak || !text) return false;
  const voice = englishVoice();
  if (!voice) return false;
  start(String(text).replace(/\s+/g, ' '), voice, true);
  return true;
}

/** 読み上げを止める（やり直しもしない）。 */
export function stopSpeaking() {
  current = null;
  if (canSpeak) speechSynthesis.cancel();
}

/** 端末内の英語の声があるか（声の一覧は遅れて届くことがある）。 */
export const hasEnglishVoice = () => canSpeak && !!englishVoice();

/** 声の一覧をすぐに取りに行き、あとから使えるようになったら一度だけ知らせる。知らせを出さないブラウザーのため、しばらくは自分でも見に行く。 */
export function onVoiceReady(fn, { every = 300, tries = 20 } = {}) {
  if (!canSpeak || hasEnglishVoice()) return;
  let left = tries;
  let done = false;
  const check = () => {
    if (done || !hasEnglishVoice()) return;
    done = true;
    clearInterval(timer);
    fn();
  };
  const timer = setInterval(() => { left -= 1; check(); if (left <= 0) clearInterval(timer); }, every);
  speechSynthesis.addEventListener?.('voiceschanged', check);
}
