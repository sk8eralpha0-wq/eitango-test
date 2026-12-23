// 教材の定義と読込。教材データ本体は data/ の確定コピーを読むだけで、書き換えない。
// あとから足した教材は wordlists/ に置く（dir で指定）。
// 語のキーは「教材ID + no」。語句で結合しない。

export const DATASETS = [
  { id: 'base', label: '小学生基礎640語', badge: '640', unit: 'セクション' },
  { id: 'sunshine1', label: 'SUNSHINE中学1年生', badge: 'S1', unit: 'セクション' },
  { id: 'sunshine2', label: 'SUNSHINE中学2年生', badge: 'S2', unit: 'セクション' },
  { id: 'sunshine3', label: 'SUNSHINE中学3年生', badge: 'S3', unit: 'セクション' },
  { id: 'exam800', label: '高校入試必須800', badge: '入試', unit: 'ジャンル' },
  { id: 'integrated', label: '統合英単語', badge: '統合', unit: 'セクション' },
  { id: 'target1900', label: 'ターゲット1900', badge: '1900', unit: 'セクション', noPronunciation: true },
  // distinctPrompts：日→英で、意味が同じ別の語（得る＝gain・obtain など）を誤答の選択肢に選ばない
  { id: 'toeic', label: 'TOEIC 1000語', badge: 'TOEIC', unit: 'セクション', dir: 'wordlists', noPronunciation: true, distinctPrompts: true },
];

export const DATASET_IDS = DATASETS.map((d) => d.id);
export const datasetInfo = (id) => DATASETS.find((d) => d.id === id);
/** 教材ファイルの場所（アプリのフォルダからの相対パス）。 */
export const datasetFile = (id) => `${datasetInfo(id).dir ?? 'data'}/${id}.json`;

export const LEVELS = [
  { id: 1, label: '入門' }, { id: 2, label: '基礎' }, { id: 3, label: '標準' }, { id: 4, label: '応用' }, { id: 5, label: '発展' },
];
export const ALL_LEVELS = LEVELS.map((l) => l.id);

// data/grades.json と同じ内容。学年は難易度の目安で、公式の学年配当ではない。
export const SCHOOL_GRADES = [
  { id: 1, label: '小学６年生', count: 960 },
  { id: 2, label: '中学１年生', count: 1147 },
  { id: 3, label: '中学２年生', count: 886 },
  { id: 4, label: '中学３年生', count: 369 },
  { id: 5, label: '高校生以降', count: 58 },
];
export const ALL_GRADES = SCHOOL_GRADES.map((g) => g.id);

// 冊子「総合英単語3420語」の分冊とセクションの対応（境界は875、1872、2705番の直後）。
export const INTEGRATED_VOLUMES = [
  { volume: 1, title: '身近なことば', sections: [1, 12] },
  { volume: 2, title: 'くらし・社会', sections: [13, 18] },
  { volume: 3, title: '動詞・形容詞', sections: [19, 20] },
  { volume: 4, title: '文をつなぐ語・熟語・会話表現', sections: [21, 28] },
];
export const integratedVolumeOf = (section) =>
  INTEGRATED_VOLUMES.find((v) => section >= v.sections[0] && section <= v.sections[1]);

/** ターゲット1900のパート（chapter が Part1〜3）。各パートの区分と番号範囲。 */
export function targetParts(words) {
  return ['Part1', 'Part2', 'Part3'].map((chapter, index) => {
    const rows = words.filter((w) => w.chapter === chapter);
    return {
      label: `Part ${index + 1}`,
      sections: [...new Set(rows.map((w) => w.section))],
      count: rows.length,
      start: rows[0]?.no,
      end: rows.at(-1)?.no,
    };
  });
}

/** 発音データの有無（ターゲット1900とTOEICは空文字）。 */
export const hasPronunciation = (id) => !datasetInfo(id)?.noPronunciation;

/** 区分一覧（data/catalog.json と同じ構造を語の配列から作る）。 */
/**
 * 区分名から、まとめて選ぶためのグループ名を返す（PROGRAM 1、Reading 2、Part1 など）。まとめないものは null。
 * 同じグループ名でも、連続していない区分は別のまとまりとして扱う（groupSections）。
 */
export function sectionGroupKey(label) {
  const text = String(label).replace(/^[[［]\s*|\s*[\]］]$/g, '').trim();
  let m;
  if ((m = text.match(/^PROGRAM (\d+)/))) return `PROGRAM ${m[1]}`;
  if ((m = text.match(/^(Further Reading|Reading) (\d+)/))) return `${m[1]} ${m[2]}`;
  if ((m = text.match(/^Part ?(\d+)$/))) return `Part${m[1]}`;
  if ((m = text.match(/^\d+点レベル$/))) return m[0];
  if (/^Get Ready/.test(text)) return 'Get Ready';
  return null;
}

/** 区分を配列順のまま、連続する同じグループにまとめる。[{ key, sections }]（key が null は単独の区分の並び）。 */
export function groupSections(sections) {
  const groups = [];
  for (const sec of sections) {
    const key = sectionGroupKey(sec.labels[0]);
    const last = groups.at(-1);
    if (last && last.key === key) last.sections.push(sec);
    else groups.push({ key, sections: [sec] });
  }
  // 1区分だけのグループは、まとめて選ぶ意味がないので単独扱いにする
  for (const g of groups) if (g.key && g.sections.length < 2) g.key = null;
  return groups.reduce((out, g) => {
    const last = out.at(-1);
    if (!g.key && last && !last.key) last.sections.push(...g.sections);
    else out.push(g);
    return out;
  }, []);
}

export function sectionsOf(words) {
  const map = new Map();
  for (const word of words) {
    const info = map.get(word.section) ?? { id: word.section, labels: [], count: 0, first: word.no, last: word.no };
    if (!info.labels.includes(word.chapter)) info.labels.push(word.chapter);
    info.count += 1;
    info.last = word.no;
    map.set(word.section, info);
  }
  return [...map.values()];
}

/**
 * 教材を読み込む。loader(id) は語の配列を返す関数（ブラウザーでは fetch、テストでは fs）。
 * 読み込んだ配列はキャッシュし、凍結して誤って書き換えないようにする。
 */
export function createLibrary(loader) {
  const cache = new Map();
  return {
    async load(id) {
      if (!DATASET_IDS.includes(id)) throw new Error(`未知の教材です: ${id}`);
      if (!cache.has(id)) {
        cache.set(id, Promise.resolve(loader(id)).then((rows) => {
          rows.forEach((row) => Object.freeze(row));
          return Object.freeze(rows);
        }));
      }
      return cache.get(id);
    },
  };
}

/** ブラウザー用ローダー。教材の JSON をそのまま読む。base はアプリのフォルダ。 */
export const fetchLoader = (base) => async (id) => {
  const response = await fetch(new URL(datasetFile(id), base));
  if (!response.ok) throw new Error(`教材を読み込めませんでした (${id}: ${response.status})`);
  return response.json();
};
