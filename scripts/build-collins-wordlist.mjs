// 把柯林斯星级词表（cd155/collins-vocabulary 的 collins.json）转成词书 JSON。
// 原始数据放在 data-src/_collins/collins.json（不入库），下载命令：
//   curl -L -o data-src/_collins/collins.json https://raw.githubusercontent.com/cd155/collins-vocabulary/master/lists/collins.json
// 规则：
//   1. 扣除已包含在考研红宝书、托业词汇中的相同单词（忽略大小写与多余空格）
//   2. 按柯林斯星级分为 5 个等级（五星最常用 → 一星），等级之间不混合
//   3. 每个星级内部乱序，再按每单元约 100 词切分
// 用法: node scripts/build-collins-wordlist.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'data-src', '_collins', 'collins.json');
const OUT = path.join(ROOT, 'src', 'assets', 'wordlists', 'collins.json');
const SHUFFLE_SEED = 20261222;
const TARGET_UNIT_SIZE = 100;
const STAR_NAMES = { 5: '五星', 4: '四星', 3: '三星', 2: '二星', 1: '一星' };

if (!fs.existsSync(SRC)) {
  console.error(`找不到 ${path.relative(ROOT, SRC)}，请先下载柯林斯原始词表。`);
  process.exit(1);
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

// 固定种子的确定性随机（mulberry32）
function makeRng(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// 清理词表里的旧式/异常音标符号，转成接近现代 IPA 的显示形式（应用会自动加两侧斜杠）
function cleanPhonetic(raw) {
  let s = String(raw || '').split(';')[0];
  s = s
    .replace(/,\s*-.*$/, '')      // “, -dəkt” 这类替代读音片段
    .replace(/,\s.*$/, '')        // “, weənt” 这类第二个读音
    .replace(/\\{2,}/g, 'ɜ')      // \\\\ 表示 ɜː
    .replace(/ә/g, 'ə')           // 西里尔字母 schwa → ə
    .replace(/є/g, 'ɛ')
    .replace(/\^/g, 'ɡ')
    .replace(/,/g, 'ˌ')           // 逗号是次重音
    .replace(/'/g, 'ˈ')
    .replace(/:/g, 'ː')
    .replace(/\./g, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // 双元音写法统一（ai→aɪ、ei→eɪ、au→aʊ…）
  s = s
    .replace(/ai/g, 'aɪ')
    .replace(/ei/g, 'eɪ')
    .replace(/ɔi/g, 'ɔɪ')
    .replace(/au/g, 'aʊ')
    .replace(/əu/g, 'əʊ')
    .replace(/ou/g, 'əʊ')
    .replace(/ɒː/g, 'ɔː');
  // 旧式 j：后面接辅音或结尾时表示 ʊ（good → ɡʊd），接元音时保留 /j/
  s = s.replace(/j(?=[^aeiouæʌəɛɜɪɒɔɑʊu])/g, 'ʊ').replace(/j$/, 'ʊ');
  return s;
}

const collins = JSON.parse(fs.readFileSync(SRC, 'utf8'));

// 考研红宝书 + 托业词汇 已收录的单词（按小写规范化）
const excludeByBook = {};
const exclude = new Set();
for (const id of ['hongbaoshu', 'toeic']) {
  const book = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'assets', 'wordlists', `${id}.json`), 'utf8'));
  const set = new Set();
  for (const u of book.units) for (const w of u.words) set.add(norm(w.word));
  excludeByBook[id] = set;
  for (const w of set) exclude.add(w);
}

const remaining = collins.filter((c) => !exclude.has(norm(c.word)));
const removedKaoyan = collins.filter((c) => excludeByBook.hongbaoshu.has(norm(c.word))).length;
const removedToeic = collins.filter((c) => excludeByBook.toeic.has(norm(c.word))).length;
const removedTotal = collins.length - remaining.length;

const rng = makeRng(SHUFFLE_SEED);
const units = [];
const starsDesc = [5, 4, 3, 2, 1];
for (const stars of starsDesc) {
  const words = remaining
    .filter((c) => Number(c.stars) === stars)
    .map((c) => ({
      word: String(c.word).trim(),
      phonetic: cleanPhonetic(c.phonetic),
      meaning: String(c.translation || '').trim(),
      pos: '',
    }));
  shuffle(words, rng);
  const n = words.length;
  if (!n) continue;
  const unitCount = Math.max(1, Math.ceil(n / TARGET_UNIT_SIZE));
  const base = Math.floor(n / unitCount);
  const extra = n % unitCount;
  let offset = 0;
  for (let i = 0; i < unitCount; i++) {
    const size = base + (i < extra ? 1 : 0);
    const name = `${STAR_NAMES[stars]} Unit ${String(i + 1).padStart(2, '0')}`;
    units.push({
      id: `collins_s${stars}_${String(i + 1).padStart(2, '0')}`,
      name,
      words: words.slice(offset, offset + size),
    });
    offset += size;
  }
}

const total = remaining.length;
const book = {
  id: 'collins',
  name: '柯林斯星级词汇',
  level: '柯林斯',
  levelName: '柯林斯星级词汇 · 5星–1星',
  description: `按柯林斯词典星级（五星最常用 → 一星）编排，已扣除考研红宝书（${removedKaoyan} 词）与托业词汇（${removedToeic} 词）中的重复词共 ${removedTotal} 词；剩余 ${total} 词，每个星级内部乱序（共 ${units.length} 个单元）`,
  units,
};

const txt = JSON.stringify(book);
fs.writeFileSync(OUT, txt, 'utf8');
const byStar = starsDesc
  .map((s) => {
    const us = units.filter((u) => u.id.startsWith(`collins_s${s}_`));
    return `${STAR_NAMES[s]} ${us.reduce((a, u) => a + u.words.length, 0)} 词/${us.length} 单元`;
  })
  .join('，');
console.log(
  `柯林斯星级词汇: 原 ${collins.length} 词，扣除考研红宝书 ${removedKaoyan} 词、托业 ${removedToeic} 词（去重后共扣 ${removedTotal}），剩余 ${total} 词 / ${units.length} 单元（${byStar}） | ${(Buffer.byteLength(txt, 'utf8') / 1024).toFixed(0)} KB -> ${path.relative(ROOT, OUT)}`
);
