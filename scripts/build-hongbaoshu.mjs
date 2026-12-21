// 把 data-src/hongbaoshu 下的红宝书单元数据（必考词 26 + 基础词 31 + 超纲词 10 = 67 单元 / 6210 词）
// 转成 src/assets/wordlists/hongbaoshu.json
// 数据来源：https://github.com/CC-DXS/hongbaoshu-vocab （MIT License）
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'data-src/hongbaoshu');
const outDir = path.join(root, 'src/assets/wordlists');

const SECTIONS = [
  { key: 'core', label: '必考词', count: 26 },
  { key: 'basic', label: '基础词', count: 31 },
  { key: 'extra', label: '超纲词', count: 10 },
];

function cleanText(s) {
  return String(s || '').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim();
}

function cleanPhonetic(s) {
  return cleanText(s).replace(/^[\/\[]+/, '').replace(/[\/\]]+$/, '').trim();
}

function cleanPos(s) {
  return cleanText(s).replace(/\./g, '').replace(/\s+/g, '');
}

function readUnit(section, no) {
  const file = path.join(srcDir, section, `unit-${String(no).padStart(2, '0')}.js`);
  const code = fs.readFileSync(file, 'utf-8');
  let words = null;
  vm.runInNewContext(code, {
    window: { registerHbsUnit: (_sec, _no, data) => { words = data; } },
  });
  if (!Array.isArray(words)) throw new Error(`解析失败: ${file}`);
  return words;
}

const units = [];
const byId = new Set();
for (const sec of SECTIONS) {
  for (let no = 1; no <= sec.count; no++) {
    const raw = readUnit(sec.key, no);
    const words = [];
    for (const item of raw) {
      const word = cleanText(item.word);
      const meaning = cleanText(item.meaning);
      if (!word || !meaning) continue;
      const id = word.toLowerCase();
      if (byId.has(id)) continue;
      byId.add(id);
      const w = {
        word,
        phonetic: cleanPhonetic(item.phonetic),
        meaning,
        pos: cleanPos(item.pos),
      };
      const en = cleanText(item.exEn);
      const zh = cleanText(item.exCn);
      if (en) w.examples = [{ en, zh }];
      words.push(w);
    }
    units.push({
      id: `hongbaoshu_${sec.key}_${String(no).padStart(2, '0')}`,
      name: `${sec.label} 第${no}单元`,
      words,
    });
  }
}

const total = units.reduce((n, u) => n + u.words.length, 0);
const book = {
  id: 'hongbaoshu',
  name: '考研红宝书',
  level: '考研',
  levelName: '考研英语词汇 · 红宝书',
  description: `考研英语红宝书全本（必考词 + 基础词 + 超纲词），含音标、释义与例句（共 ${total} 词，分 ${units.length} 个单元）`,
  units,
};

fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'hongbaoshu.json');
fs.writeFileSync(outFile, JSON.stringify(book), 'utf-8');
console.log(`考研红宝书: ${total} 词 / ${units.length} 单元 -> ${path.relative(root, outFile)} (${(fs.statSync(outFile).size / 1024).toFixed(0)} KB)`);
