// 把 data-src 下的原始词典 JSON（word / us / uk / translations / sentences）
// 转成本应用的词书格式：src/assets/wordlists/cet6.json 与 toefl.json
// 数据来源：https://github.com/KyleBing/dict （book-json-sentence，新东方六级词汇 / 新东方 TOEFL 词汇）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'data-src');
const outDir = path.join(root, 'src/assets/wordlists');
const UNIT_SIZE = 60;

function cleanPhonetic(us, uk) {
  const raw = String(us || '').trim() || String(uk || '').trim();
  return raw
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/'/g, 'ˈ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(s) {
  return String(s || '')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildMeaning(translations) {
  const parts = [];
  const posSet = [];
  for (const t of translations || []) {
    const txt = cleanText(t?.translation)
      .replace(/^[\s,，;；、]+/, '')
      .replace(/[\s,，;；、]+$/, '')
      .replace(/\s*([，,；;、])\s*/g, '$1');
    if (!txt) continue;
    parts.push(txt);
    const p = cleanText(t?.type);
    if (p && !posSet.includes(p)) posSet.push(p);
  }
  return { meaning: parts.join('；'), pos: posSet.join('/') };
}

function convert(srcFile, meta) {
  const raw = JSON.parse(fs.readFileSync(path.join(srcDir, srcFile), 'utf-8'));
  const seen = new Set();
  const words = [];
  for (const item of raw) {
    const word = cleanText(item?.word);
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const { meaning, pos } = buildMeaning(item.translations);
    if (!meaning) continue;

    const examples = [];
    for (const s of item.sentences || []) {
      const en = cleanText(s?.sentence);
      const zh = cleanText(s?.translation);
      if (!en) continue;
      examples.push({ en, zh });
      if (examples.length >= 2) break;
    }

    const w = {
      word,
      phonetic: cleanPhonetic(item.us, item.uk),
      meaning,
      pos,
    };
    if (examples.length > 0) w.examples = examples;
    words.push(w);
  }

  const units = [];
  for (let i = 0; i < words.length; i += UNIT_SIZE) {
    const no = units.length + 1;
    units.push({
      id: `${meta.id}_u${String(no).padStart(2, '0')}`,
      name: `第${no}单元`,
      words: words.slice(i, i + UNIT_SIZE),
    });
  }

  const book = {
    id: meta.id,
    name: meta.name,
    level: meta.level,
    levelName: meta.levelName,
    description: `${meta.description}（共 ${words.length} 词，分 ${units.length} 个单元）`,
    units,
  };

  const outFile = path.join(outDir, `${meta.id}.json`);
  fs.writeFileSync(outFile, JSON.stringify(book));
  console.log(`${meta.name}: ${words.length} 词 / ${units.length} 单元 -> ${path.relative(root, outFile)} (${(fs.statSync(outFile).size / 1024).toFixed(0)} KB)`);
}

fs.mkdirSync(outDir, { recursive: true });
convert('CET6_3.json', {
  id: 'cet6',
  name: '大学英语六级词汇',
  level: 'CET-6',
  levelName: '新东方六级词汇 · 乱序',
  description: '大学英语六级核心词汇，含音标、释义与例句',
});
convert('TOEFL_3.json', {
  id: 'toefl',
  name: '托福绿宝书',
  level: 'TOEFL',
  levelName: '新东方 TOEFL 词汇 · 乱序',
  description: '托福词汇词根+联想记忆法（绿宝书）全量词表，含音标、释义与例句',
});
