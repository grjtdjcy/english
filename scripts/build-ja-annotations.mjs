#!/usr/bin/env node
// build-ja-annotations.mjs
// ---------------------------------------------------------------------------
// 为《考研红宝书》(hongbaoshu.json) 与《托业词汇》(toeic.json) 的全部英文词生成
// 日语词 + 假名标注，输出 src/assets/ja-annotations.json（紧凑 JSON，UTF-8 无 BOM）。
//
// 数据来源（均已下载至 data-src/_ja/）:
//   - JMdict (jmdict-simplified eng 3.6.2)：英文释义反查日语词条及假名
//   - Japanese WordNet (OMW wn-data-jpn.tab) + Princeton WordNet 3.0：补 JMdict 英文释义覆盖不到的派生词/动词
//   - FrequencyWords ja_full.txt：多义词义项打分时的常用度参考
//   - data-src/_ja/manual-overrides.json：少量人工校对/短语补全（覆盖自动结果）
//
// 用法:
//   node scripts/build-ja-annotations.mjs                 生成 src/assets/ja-annotations.json
//   node scripts/build-ja-annotations.mjs --show w1 w2     查看若干词的候选打分（调试）
//   node scripts/build-ja-annotations.mjs --stats          只打印覆盖率统计
// ---------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'data-src/_ja');
const OUT_FILE = path.join(ROOT, 'src/assets/ja-annotations.json');
const BOOKS = [
  ['hongbaoshu', 'src/assets/wordlists/hongbaoshu.json'],
  ['toeic', 'src/assets/wordlists/toeic.json'],
];

const args = process.argv.slice(2);
const MODE = args[0] && args[0].startsWith('--') ? args[0] : 'build';
const SHOW_KEYS = MODE === '--show' ? args.slice(1) : [];

// ===========================================================================
// 0. 基础工具
// ===========================================================================
const normKey = (w) => String(w).toLowerCase().replace(/\s+/g, ' ').trim();

// 去除变音符号、统一撇号、英式/美式拼写折叠、连字符折叠（用于两侧一致的宽松匹配）
const OUR_EXC = new Set(['four', 'pour', 'tour', 'hour', 'flour', 'sour', 'your', 'our', 'detour', 'devour', 'scour', 'dour', 'amour', 'either']);
function fold(w) {
  let s = String(w).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  s = s.replace(/[\u2019\u2018`]/g, "'").replace(/[\u2013\u2014]/g, '-');
  // 英式 -ise/-isation → -ize/-ization（两侧都折叠，保持一致）
  s = s.replace(/isation(s?)$/, 'ization$1').replace(/ise(s|d)?$/, (m, a) => 'ize' + (a || '')).replace(/ising$/, 'izing').replace(/iser(s?)$/, 'izer$1');
  s = s.replace(/ysed$/, 'yzed').replace(/ysing$/, 'yzing').replace(/yse(s|d)?$/, (m, a) => 'yze' + (a || ''));
  if (!OUR_EXC.has(s)) s = s.replace(/our(s|ed|ing|able|ful|ite|less)?$/, 'or$1');
  s = s.replace(/ae/g, 'e').replace(/oeuvre/g, 'euver');
  s = s.replace(/([a-z])ll(ed|ing|er|ers|est)$/, '$1l$2');
  s = s.replace(/ogues?$/, (m) => (m.endsWith('s') ? 'ogs' : 'og'));
  s = s.replace(/^(cent|theat|met|fib|lit|sab|spect|calib)s?re(s?)$/, '$1er$2');
  return s;
}
const compact = (s) => s.replace(/[\s'\-]+/g, '');

// 单数化（仅用于英文释义 token / 目标词匹配）
function sing(w) {
  if (w.length <= 3) return w;
  if (/ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(ss|us|is|ous)$/.test(w)) return w;
  if (/(ches|shes|xes|zes|ses)$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w)) return w.slice(0, -1);
  return w;
}

function addUnique(set, v) {
  v = String(v || '').replace(/\s+/g, ' ').trim();
  if (v) set.add(v);
}

// 目标 key 的查询变体（折叠 / 单数 / 去括号 / 斜杠拆分 / 连字符分词）
function keyVariants(rawKey) {
  const base = normKey(rawKey);
  const alts = new Set();
  alts.add(base);
  if (/\([^)]*\)/.test(base)) {
    addUnique(alts, base.replace(/\s*\([^)]*\)/g, ' '));
    addUnique(alts, base.replace(/\(([^)]*)\)/g, '$1'));
    addUnique(alts, base.replace(/\s*\(([^)]*)\)/g, '$1'));
    addUnique(alts, base.replace(/\([^)]*\)/g, ''));
  }
  if (base.includes('/')) {
    for (const part of base.split('/')) addUnique(alts, part);
    addUnique(alts, base.replace(/\//g, ' '));
  }
  const out = new Set();
  for (const a of alts) {
    for (const v of [a, fold(a), compact(fold(a)), sing(fold(a)), sing(compact(fold(a)))]) addUnique(out, v);
    if (a.includes('-')) {
      const sp = a.replace(/-/g, ' ');
      for (const v of [sp, fold(sp), sing(fold(sp))]) addUnique(out, v);
    }
  }
  return [...out];
}

// 清理英文释义：小写、去括号注释、去首尾标点
function cleanGloss(text) {
  let t = String(text).toLowerCase();
  t = t.replace(/[\u2019\u2018]/g, "'");
  t = t.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ');
  t = t.replace(/[;:,.]+$/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// ===========================================================================
// 1. 读入两本词书 → 目标 key 集合
// ===========================================================================
const POSMAP = { vt: 'v', vi: 'v', v: 'v', a: 'adj', adj: 'adj', ad: 'adv', adv: 'adv', n: 'n', prep: 'prep', conj: 'conj', pron: 'pron', num: 'num', int: 'int', art: 'art', phrase: 'phrase', abbr: 'n', aux: 'v', modal: 'v' };
const targets = new Map(); // key -> { books:Set, pos:[ordered], meaning:[zh,...], raw }
for (const [book, rel] of BOOKS) {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  for (const u of j.units) {
    for (const w of u.words) {
      const k = normKey(w.word);
      let t = targets.get(k);
      if (!t) { t = { books: new Set(), pos: [], meaning: [], raw: w.word }; targets.set(k, t); }
      t.books.add(book);
      for (const p of String(w.pos || '').split(/[\/,&]/)) {
        const q = POSMAP[p.trim().toLowerCase()];
        if (q && !t.pos.includes(q)) t.pos.push(q);
      }
      if (t.meaning.length < 3 && w.meaning) t.meaning.push(String(w.meaning).replace(/\s+/g, ' ').trim());
    }
  }
}
const targetKeys = [...targets.keys()];
const nTargets = targetKeys.length;
const targetSet = new Set(targetKeys);
const multiKeys = targetKeys.filter((k) => k.includes(' '));

// ===========================================================================
// 2. 读入 JMdict + 外部辅助数据
// ===========================================================================
const dict = JSON.parse(fs.readFileSync(path.join(SRC, 'jmdict-eng-3.6.2.json'), 'utf8'));
const words = dict.words;

// 假名读音表：surface(汉字词形或假名词形) → 假名
const readMap = new Map(); // surface -> { kana, rank }  rank 越小越优先
for (const w of words) {
  if (!w.kana || !w.kana.length) continue;
  w.kana.forEach((kn, ki) => {
    const prio = (kn.common ? 0 : 100) + ki;
    for (const kj of (w.kanji || [])) {
      if (!kj.text) continue;
      const cur = readMap.get(kj.text);
      const rank = (kj.common ? 0 : 50) + prio;
      if (!cur || rank < cur.rank) readMap.set(kj.text, { kana: kn.text, rank });
    }
    const cur = readMap.get(kn.text);
    if (!cur || prio < cur.rank) readMap.set(kn.text, { kana: kn.text, rank: prio });
  });
}

// 字幕词频（可选）
const freqMap = new Map();
if (fs.existsSync(path.join(SRC, 'freq-ja-full.txt'))) {
  const lines = fs.readFileSync(path.join(SRC, 'freq-ja-full.txt'), 'utf8').split('\n');
  lines.forEach((line, i) => {
    const m = /^(\S+)\s+(\d+)/.exec(line);
    if (m && !freqMap.has(m[1])) freqMap.set(m[1], i + 1);
  });
}

// 人工校对/补全（可选）
let overrides = {};
const overrideFile = path.join(SRC, 'manual-overrides.json');
if (fs.existsSync(overrideFile)) overrides = JSON.parse(fs.readFileSync(overrideFile, 'utf8'));

// ===========================================================================
// 3. 构建反向索引：英文释义 token → 词条/义项/释义 引用
// ===========================================================================
const refs = [];         // 扁平引用数组：[wi, si, gi]
const index = new Map(); // variant -> number[]  (refs 下标)
const phraseIndex = new Map(); // 多词 key 变体 -> number[]

function pushRef(map, key, ref) {
  let arr = map.get(key);
  if (!arr) map.set(key, (arr = []));
  arr.push(ref);
}

const phraseVariants = new Set();
for (const mk of multiKeys) for (const v of keyVariants(mk)) if (v.includes(' ')) phraseVariants.add(v);
// 同时也把单 token key 的特殊变体（含撇号、连字符）纳入
const tokenVariantTargets = new Set();
for (const k of targetKeys) for (const v of keyVariants(k)) if (!v.includes(' ')) tokenVariantTargets.add(v);

words.forEach((w, wi) => {
  if (!w.kana || !w.kana.length) return;
  w.sense.forEach((s, si) => {
    s.gloss.forEach((g, gi) => {
      if (g.lang !== 'eng') return;
      const t = cleanGloss(g.text);
      const tf = fold(t);
      if (!tf) return;
      const ref = refs.length;
      refs.push([wi, si, gi]);
      // token 索引（含折叠、去连字符、单数）
      const toks = tf.match(/[a-z][a-z'\-]*/g) || [];
      const seen = new Set();
      for (const tok of toks) {
        const forms = new Set([tok, tok.replace(/-/g, ''), sing(tok), sing(tok.replace(/-/g, ''))]);
        for (const f of forms) {
          if (!tokenVariantTargets.has(f) || seen.has(f)) continue;
          seen.add(f);
          pushRef(index, f, ref);
        }
      }
      // 多词短语：在折叠后的释义里按词边界查找
      if (phraseVariants.size) {
        const padded = ' ' + tf.replace(/[,\-]/g, ' ') + ' ';
        for (const pv of phraseVariants) {
          if (padded.includes(' ' + pv + ' ')) pushRef(phraseIndex, pv, ref);
        }
      }
    });
  });
});
const totalGlosses = refs.length;

// ===========================================================================
// 4. 词性分组 / 词形 / 打分
// ===========================================================================
const JVERB = /^(v[1-5]|vk|vz|vs|vi|vt|vn|vr|v-unspec|aux-v)$/;
function posGroup(p) {
  if (p === 'vs' || p === 'vs-c' || p === 'vs-s' || p === 'vs-i') return 'vs';
  if (JVERB.test(p)) return 'v';
  if (p === 'n' || p === 'n-adv' || p === 'n-t' || p === 'n-pref' || p === 'n-suf' || p === 'ctr' || p === 'num' || p === 'pn') return 'n';
  if (/^adj/.test(p)) return 'adj';
  if (p === 'adv' || p === 'adv-to') return 'adv';
  if (p === 'exp') return 'exp';
  if (p === 'prt') return 'prt';
  if (p === 'conj') return 'conj';
  if (p === 'int') return 'int';
  return p;
}
const groupCache = new WeakMap();
function entryGroups(sense) {
  let s = groupCache.get(sense);
  if (s) return s;
  s = new Set();
  for (const p of sense.partOfSpeech) {
    const g = posGroup(p);
    s.add(g);
    if (g === 'vs') { s.add('n'); s.add('v'); }
  }
  groupCache.set(sense, s);
  return s;
}
function posMatches(ep, p) {
  if (ep.has(p)) return true;
  if (p === 'v' && (ep.has('v') || ep.has('vs'))) return true;
  if (p === 'n' && ep.has('vs')) return true;
  if (p === 'adv' && ep.has('exp')) return true;
  if ((p === 'prep' || p === 'art' || p === 'conj' || p === 'pron' || p === 'int' || p === 'num') && (ep.has('exp') || ep.has('prt') || ep.has('n'))) return true;
  if (p === 'phrase' && (ep.has('exp') || ep.has('n') || ep.has('v') || ep.has('adv'))) return true;
  return false;
}

const formCache = new WeakMap();
function pickForms(w) {
  let f = formCache.get(w);
  if (f) return f;
  const kanji = w.kanji || [];
  const kana = w.kana || [];
  const usuallyKana = w.sense.some((s) => (s.misc || []).includes('uk'));
  let wordText, kanaText;
  if (kanji.length && !(usuallyKana && !kanji.some((k) => k.common))) {
    const k0 = kanji[0];
    wordText = k0.text;
    const ke = kana.find((k) => k.appliesToKanji.includes('*') || k.appliesToKanji.includes(k0.text)) || kana[0];
    kanaText = ke.text;
  } else {
    const ke = kana.find((k) => k.common) || kana[0];
    wordText = ke.text;
    kanaText = ke.text;
  }
  f = { wordText, kanaText };
  formCache.set(w, f);
  return f;
}

const wordMetaCache = new WeakMap();
const BAD_MISC = new Set(['arch', 'obs', 'obsolete', 'rare', 'sl', 'derog', 'vulg', 'col', 'dial', 'dialect', 'abbr', 'poet', 'm-sl']);
function wordMeta(w) {
  let m = wordMetaCache.get(w);
  if (m) return m;
  m = { kcommon: false, kanjiCommon: (w.kanji || []).some((k) => k.common), nf: 99, tagB: 0, forms: pickForms(w) };
  m.kcommon = (w.kana || []).some((k) => k.common);
  for (const kn of (w.kana || [])) {
    for (const tag of (kn.tags || [])) {
      const mm = /^nf(\d+)$/.exec(tag);
      if (mm) m.nf = Math.min(m.nf, +mm[1]);
      if (/^(ichi1|ichi2|news1|news2|spec1|spec2|gai1|gai2)$/.test(tag)) m.tagB = Math.min(12, m.tagB + 6);
    }
  }
  wordMetaCache.set(w, m);
  return m;
}

// ===========================================================================
// 5. 候选召回 + 打分 + 选择
// ===========================================================================
const LEVEL_SCORE = { 5: 100, 4: 60, 3.5: 46, 3.3: 24, 3.1: 22, 2: 11, 1.8: 9 };

function candidateRefs(variants) {
  const out = [];
  const seen = new Set();
  for (const v of variants) {
    const arr = v.includes(' ') ? phraseIndex.get(v) : index.get(v);
    if (!arr) continue;
    for (const r of arr) if (!seen.has(r)) { seen.add(r); out.push(r); }
  }
  return out;
}

function levelFor(variants, tf) {
  let lvl = 0;
  const tfSpace = tf.replace(/-/g, ' ');
  const tfCompact = compact(tf);
  for (const v of variants) {
    if (!v) continue;
    if (tf === v || tf === 'to ' + v) { if (lvl < 5) lvl = 5; continue; }
    if (tf.startsWith('to ' + v + ' ')) { if (lvl < 4) lvl = 4; continue; }
    if (tf.startsWith(v + ' ')) { if (lvl < 3.5) lvl = 3.5; continue; }
    const vc = compact(v);
    if (vc.length >= 4 && tfCompact.includes(vc)) { if (lvl < 3.3) lvl = 3.3; continue; }
    if (v.includes(' ')) {
      if ((' ' + tfSpace + ' ').includes(' ' + v + ' ')) { if (lvl < 3.1) lvl = 3.1; }
    } else if (tf.includes(v) || tfSpace.includes(v)) {
      const re = new RegExp('(^|[^a-z])' + escapeRe(v) + '($|[^a-z])');
      if (re.test(tf) || re.test(tfSpace)) { if (lvl < 2) lvl = 2; }
    }
  }
  return lvl;
}

function scoreRef(k, variants, refIdx) {
  const [wi, si, gi] = refs[refIdx];
  const w = words[wi], s = w.sense[si], g = s.gloss[gi];
  const tf = fold(cleanGloss(g.text));
  const lvl = levelFor(variants, tf);
  if (lvl <= 0) return null;
  const tgt = targets.get(k);
  let score = LEVEL_SCORE[lvl] || 0;
  // 带括号注释的释义 = 限定/窄义义项，降权
  if (/[()]/.test(g.text)) score -= 9;
  if (/\b(esp|e\.g|usu|usually|as in|such as)\.?/.test(g.text)) score -= 3;
  if (gi === 0) score += 12; else if (gi === 1) score += 3;
  if (si === 0) score += 14; else if (si === 1) score += 3;
  const meta = wordMeta(w);
  if (meta.kcommon) score += 26;
  if (meta.kanjiCommon) score += 8;
  if (meta.nf < 99) score += Math.max(0, 49 - meta.nf) * 0.45;
  score += meta.tagB;
  // 词性
  const ep = entryGroups(s);
  if (tgt.pos.length) {
    if (posMatches(ep, tgt.pos[0])) score += 30;
    else if (tgt.pos.some((p) => posMatches(ep, p))) score += 15;
    else score -= 34;
  }
  // 稀见/古语/俚语等标记
  if ((s.misc || []).some((x) => BAD_MISC.has(x))) score -= 14;
  const { wordText, kanaText } = meta.forms;
  // 字幕词频（弱提示）
  const fr = Math.min(freqMap.get(wordText) ?? 1e9, freqMap.get(kanaText) ?? 1e9);
  if (fr < 1e9) score += 16 * Math.max(0, 1 - Math.log(fr) / Math.log(35000));
  // 中文释义字符重合（弱提示，对汉字词有效）
  const zh = tgt.meaning[0] || '';
  if (zh) {
    let ov = 0;
    for (const ch of wordText) {
      if (!/[\u3400-\u9fff]/.test(ch)) continue;
      const idx = zh.indexOf(ch);
      if (idx >= 0) ov += Math.max(0, 4 - idx * 0.15);
    }
    score += ov;
  }
  // 长度轻微惩罚（同等条件下优先短词）
  score -= Math.min(12, [...wordText].length) * 0.6;
  return { score, lvl, refIdx, wi, si, gi, wordText, kanaText, w, s, g };
}

function fmtCand(c) {
  const { w, s, g } = c;
  const kn = w.kana.map((x) => x.text + (x.common ? '*' : '')).join('/');
  const kj = (w.kanji || []).map((x) => x.text + (x.common ? '*' : '')).join('/') || '-';
  return `${kn} [${kj}] (${s.partOfSpeech.join(',')}) "${g.text}" lvl=${c.lvl} score=${c.score.toFixed(1)}`;
}

function candidatesFor(k) {
  const variants = keyVariants(k);
  const list = [];
  for (const r of candidateRefs(variants)) {
    const c = scoreRef(k, variants, r);
    if (c) list.push(c);
  }
  list.sort((a, b) => b.score - a.score || a.wordText.length - b.wordText.length || (a.w.id < b.w.id ? -1 : 1));
  return list;
}

// ---- 调试输出 ----
if (MODE === '--show') {
  for (const k of SHOW_KEYS) {
    const t = targets.get(k);
    console.log(`\n### ${k}  pos=${t ? t.pos.join(',') : '?'}  zh=${t ? t.meaning.join(' | ') : '?'}`);
    const c = candidatesFor(k);
    if (!c.length) { console.log('   (none)'); continue; }
    for (const x of c.slice(0, 6)) console.log('   ', fmtCand(x));
  }
  process.exit(0);
}

function chooseFromJmdict(k) {
  const c = candidatesFor(k);
  if (!c.length) return null;
  const b = c[0];
  return { ja: b.wordText, kana: b.kanaText, src: 'jmdict', score: Math.round(b.score * 10) / 10, lvl: b.lvl, gloss: b.g.text, jid: b.w.id, pos: b.s.partOfSpeech.join(',') };
}

if (MODE === '--auto') {
  const res = {}; const missing = [];
  for (const k of targetKeys) {
    const r = chooseFromJmdict(k);
    if (r) res[k] = r; else missing.push(k);
  }
  fs.writeFileSync(path.join(SRC, 'tmp/auto1.json'), JSON.stringify({ res, missing }));
  console.log('covered', Object.keys(res).length, '/', nTargets, ((nTargets - missing.length) / nTargets * 100).toFixed(2) + '%', 'missing', missing.length);
  console.log('MISSING:', missing.join(' | '));
  // 随机抽样 60
  let seed = 20261225;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const keys = Object.keys(res);
  const sample = [];
  const used = new Set();
  while (sample.length < 60) { const k = keys[Math.floor(rnd() * keys.length)]; if (used.has(k)) continue; used.add(k); sample.push(k); }
  console.log('\nRANDOM SAMPLE:');
  for (const k of sample) { const r = res[k]; console.log(`${k} \t=> ${r.ja} (${r.kana}) \t[${r.lvl} ${r.score}] ${targets.get(k).pos.join(',')} zh=${targets.get(k).meaning[0].slice(0, 22)}  << ${r.gloss} (${r.pos})`); }
  process.exit(0);
}

if (MODE === '--audit') {
  const rows = [];
  for (const k of targetKeys) {
    const r = chooseFromJmdict(k);
    rows.push({ k, r });
  }
  const have = rows.filter((x) => x.r);
  const buckets = { ge170: 0, 150_170: 0, 130_150: 0, 110_130: 0, lt110: 0 };
  for (const { r } of have) {
    if (r.score >= 170) buckets.ge170++;
    else if (r.score >= 150) buckets['150_170']++;
    else if (r.score >= 130) buckets['130_150']++;
    else if (r.score >= 110) buckets['110_130']++;
    else buckets.lt110++;
  }
  console.log('buckets', buckets);
  const lvlCount = {};
  for (const { r } of have) lvlCount[r.lvl] = (lvlCount[r.lvl] || 0) + 1;
  console.log('levels', lvlCount);
  const low = have.filter((x) => x.r.score < 150).map((x) => `${x.k}=>${x.r.ja}(${x.r.kana})[${x.r.lvl}/${x.r.score}]`);
  fs.writeFileSync(path.join(SRC, 'tmp/low.json'), JSON.stringify(have.filter((x) => x.r.score < 150).map((x) => ({ k: x.k, ...x.r })), null, 0));
  console.log('low count', low.length);
  console.log(low.join(' | '));
  process.exit(0);
}

// ===========================================================================
// 6. Japanese WordNet（OMW）+ Princeton WordNet 3.0：语义对齐的补充来源
// ===========================================================================
let wnEn = null, wnJa = null;
function loadWN() {
  if (wnEn) return;
  wnEn = new Map(); // "folded_lemma|pos" -> [synsetId...]（义项顺序）
  const POSFILE = [['index.noun', 'n'], ['index.verb', 'v'], ['index.adj', 'a'], ['index.adv', 'r']];
  for (const [file, pos] of POSFILE) {
    const lines = fs.readFileSync(path.join(SRC, 'pwn/wordnet', file), 'utf8').split('\n');
    for (const line of lines) {
      if (!line || line[0] === ' ') continue;
      const parts = line.trim().split(/\s+/);
      const lemma = parts[0], p = parts[1], pCnt = +parts[3];
      const offsets = parts.slice(4 + pCnt + 2).map((o) => o.padStart(8, '0') + '-' + p);
      const key = fold(lemma.replace(/_/g, ' ')) + '|' + pos;
      const cur = wnEn.get(key);
      if (cur) cur.push(...offsets); else wnEn.set(key, offsets);
    }
  }
  wnJa = new Map(); // synset -> [lemma...]
  const tab = fs.readFileSync(path.join(SRC, 'wn-data-jpn.tab'), 'utf8').split('\n');
  for (const line of tab) {
    if (!line || line[0] === '#') continue;
    const a = line.split('\t');
    if (a.length < 3 || !a[1] || a[1].indexOf('jpn:lemma') !== 0) continue;
    const lemma = a[2].replace(/\+/g, '').trim();
    if (!lemma) continue;
    let arr = wnJa.get(a[0]);
    if (!arr) wnJa.set(a[0], (arr = []));
    if (!arr.includes(lemma)) arr.push(lemma);
  }
}

const KANA_CH = /^[\u3041-\u3096\u30a1-\u30fa\u30fc]$/;
function dpReading(s) {
  const n = s.length;
  if (!n) return null;
  const best = new Array(n + 1).fill(-1);
  const prev = new Array(n + 1).fill(null);
  best[0] = 0;
  for (let i = 0; i < n; i++) {
    if (best[i] < 0) continue;
    // 词典片段（尽量长）
    for (let len = Math.min(9, n - i); len >= 1; len--) {
      const sub = s.slice(i, i + len);
      const rm = readMap.get(sub);
      if (!rm || rm.kana.length !== sub.length) continue;
      const cand = best[i] + len * 3 + 1;
      if (cand > best[i + len]) { best[i + len] = cand; prev[i + len] = { from: i, kana: rm.kana }; }
    }
    // 单字假名/长音符号
    const ch = s[i];
    if (KANA_CH.test(ch)) {
      const cand = best[i] + 1;
      if (cand > best[i + 1]) { best[i + 1] = cand; prev[i + 1] = { from: i, kana: ch }; }
    }
  }
  if (best[n] < 0) return null;
  const out = [];
  let cur = n;
  while (cur > 0) { const p = prev[cur]; out.unshift(p.kana); cur = p.from; }
  return out.join('');
}

function resolveReading(s0) {
  const s = String(s0 || '').replace(/\+/g, '').trim();
  if (!s) return null;
  const direct = readMap.get(s);
  if (direct) return direct.kana;
  for (const suf of ['する', 'させる', 'できる', 'なる', 'ない']) {
    if (s.endsWith(suf) && s.length > suf.length) {
      const base = resolveReading(s.slice(0, -suf.length));
      if (base) return base + suf;
    }
  }
  return dpReading(s);
}

const PWN_POS = { n: 'n', v: 'v', adj: 'a', adv: 'r' };
function wnCandidates(k) {
  loadWN();
  const tgt = targets.get(k) || { pos: [] };
  const variants = keyVariants(k).filter((v) => !v.includes(' ') && !v.includes("'"));
  const posOrder = [];
  for (const p of tgt.pos) { const pp = PWN_POS[p]; if (pp && !posOrder.includes(pp)) posOrder.push(pp); }
  for (const pp of ['n', 'v', 'a', 'r']) if (!posOrder.includes(pp)) posOrder.push(pp);
  const out = [];
  for (let pi = 0; pi < posOrder.length; pi++) {
    const pp = posOrder[pi];
    for (let vi = 0; vi < variants.length; vi++) {
      const syns = wnEn.get(variants[vi] + '|' + pp);
      if (!syns) continue;
      for (let si = 0; si < syns.length; si++) {
        const lemmas = wnJa.get(syns[si]);
        if (!lemmas || !lemmas.length) continue;
        // 只取该 (pos, variant) 下第一个有日语词元的义项
        for (let li = 0; li < lemmas.length; li++) {
          const lemma = lemmas[li];
          if (/[A-Za-z0-9]/.test(lemma)) continue;
          const kana = resolveReading(lemma);
          if (!kana) continue;
          let sc = 60;
          sc -= pi * 3;
          sc -= vi * 0.5;
          sc -= si * 5;
          sc -= li * 1.2;
          if (lemma.endsWith('する')) sc += 9;
          const rm = readMap.get(lemma);
          if (rm && rm.rank < 60) sc += 12; else if (rm) sc += 5;
          if (/^[\u30a0-\u30ff\u30fc]+$/.test(lemma)) sc -= 4;
          sc -= Math.min(14, [...lemma].length) * 0.8;
          out.push({ ja: lemma, kana, syn: syns[si], pp, si, li, sc: Math.round(sc * 10) / 10 });
        }
        break;
      }
    }
  }
  out.sort((a, b) => b.sc - a.sc);
  return out;
}

if (MODE === '--review') {
  const rows = [];
  for (const k of targetKeys) {
    const r = chooseFromJmdict(k);
    if (r && r.score >= 150) continue;
    const wn = wnCandidates(k).slice(0, 3);
    const zh = (targets.get(k).meaning[0] || '').slice(0, 16);
    const pos = targets.get(k).pos.join(',');
    rows.push(`${k}\t[${pos}] ${zh}\tJ:${r ? `${r.ja}(${r.kana}) s=${r.score} l=${r.lvl} <<${r.gloss}` : '-'}\tW:${wn.map((x) => `${x.ja}(${x.kana}) ${x.sc}`).join(' ; ')}`);
  }
  fs.writeFileSync(path.join(SRC, 'tmp/review.tsv'), rows.join('\n'), 'utf8');
  console.log('review rows', rows.length);
  process.exit(0);
}

// ===========================================================================
// 7. 全量构建 + 校验 + 写出
// ===========================================================================
const KANA_RE = /^[\u3041-\u3096\u30a1-\u30fa\u30fc\u30fb]+$/;
const ALLOW_LATIN = new Set(['x-ray']); // 允许日语常用写法里保留拉丁字母的词（X線）

function build() {
  const out = {};           // key -> [ja, kana]
  const stats = { jmdict: 0, wn: 0, manual: 0 };
  const unresolved = [];
  const problems = [];
  for (const k of targetKeys) {
    let ja, kana, src;
    if (Object.prototype.hasOwnProperty.call(overrides, k)) {
      [ja, kana] = overrides[k]; src = 'manual';
    } else {
      const r = chooseFromJmdict(k);
      if (r) { ja = r.ja; kana = r.kana; src = 'jmdict'; }
    }
    if (!ja) {
      const wn = wnCandidates(k);
      if (wn.length) { ja = wn[0].ja; kana = wn[0].kana; src = 'wn'; }
    }
    if (!ja || !kana) { unresolved.push(k); continue; }
    ja = String(ja).trim(); kana = String(kana).trim().replace(/^[〜～]+/, '');
    out[normKey(k)] = [ja, kana];
    stats[src]++;
  }
  // ---- 校验 ----
  for (const [k, v] of Object.entries(out)) {
    if (!targetSet.has(k)) problems.push(`extra key: ${k}`);
    if (!Array.isArray(v) || v.length !== 2) { problems.push(`bad value: ${k}`); continue; }
    const [ja, kana] = v;
    if (!ja || !kana) problems.push(`empty: ${k}`);
    if (/[A-Za-z]/.test(ja) && !ALLOW_LATIN.has(k)) problems.push(`latin in ja: ${k} => ${ja}`);
    if (/[\uFF21-\uFF3A\uFF41-\uFF5A]/.test(ja) && !ALLOW_LATIN.has(k)) problems.push(`fullwidth-latin in ja: ${k} => ${ja}`);
    if (!KANA_RE.test(kana)) problems.push(`bad kana charset: ${k} => ${kana}`);
  }
  for (const k of Object.keys(overrides)) if (!targetSet.has(k)) problems.push(`override for non-target: ${k}`);

  const outSorted = {};
  for (const k of Object.keys(out).sort()) outSorted[k] = out[k];
  const json = JSON.stringify(outSorted);
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, json, { encoding: 'utf8' });
  const bytes = fs.statSync(OUT_FILE).size;
  return { outSorted, stats, unresolved, problems, bytes };
}

if (MODE === '--stats') {
  let n = 0;
  for (const k of targetKeys) if (overrides[k] || chooseFromJmdict(k) || wnCandidates(k).length) n++;
  console.log(`targets=${nTargets} coverable=${n} (${(n / nTargets * 100).toFixed(2)}%) overrides=${Object.keys(overrides).length}`);
  process.exit(0);
}

if (MODE !== '--auto' && MODE !== '--audit' && MODE !== '--review') {
  const { outSorted, stats, unresolved, problems, bytes } = build();
  const covered = Object.keys(outSorted).length;
  console.log(`JMdict: ${words.length} entries, ${totalGlosses} English glosses, ${index.size} token keys, ${phraseIndex.size} phrase keys`);
  console.log(`写出 ${path.relative(ROOT, OUT_FILE)}: ${bytes} bytes (${(bytes / 1024).toFixed(1)} KB)`);
  console.log(`目标词(两书去重): ${nTargets}; 已覆盖: ${covered}; 覆盖率: ${(covered / nTargets * 100).toFixed(2)}%`);
  console.log(`来源: JMdict=${stats.jmdict}, WordNet=${stats.wn}, 人工校对/补全=${stats.manual}`);
  console.log(`未覆盖: ${unresolved.length}${unresolved.length ? ' -> ' + unresolved.join(', ') : ''}`);
  console.log(`校验问题: ${problems.length}${problems.length ? '\n  - ' + problems.slice(0, 50).join('\n  - ') : ''}`);
}
