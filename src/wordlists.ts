import type { Book, ExampleSentence } from './models';

import cet6 from './assets/wordlists/cet6.json';
import toefl from './assets/wordlists/toefl.json';
import hongbaoshu from './assets/wordlists/hongbaoshu.json';
import toeic from './assets/wordlists/toeic.json';
import collins from './assets/wordlists/collins.json';
import jaRaw from './assets/ja-annotations.json';

/** 日语标注映射：规范化英文词 → [日语词, 假名读音] */
type JaAnnotations = Record<string, [string, string]>;
const JA_MAP = jaRaw as unknown as JaAnnotations;

/** 只有这两本词书做日语标注，其它词书即使同词也不显示日语 */
export const JA_BOOK_IDS = new Set(['hongbaoshu', 'toeic']);

export function normalizeWordKey(word: string): string {
  return String(word || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function annotateJapanese(book: Book): Book {
  if (!JA_BOOK_IDS.has(book.id)) return book;
  return {
    ...book,
    units: book.units.map(u => ({
      ...u,
      words: u.words.map(w => {
        const hit = JA_MAP[normalizeWordKey(w.word)];
        if (!hit || !hit[0]) return w;
        return { ...w, ja: hit[0], jaKana: hit[1] || '' };
      }),
    })),
  };
}

export const BUILT_IN_BOOKS: Book[] = [
  cet6 as Book,
  toefl as Book,
  hongbaoshu as Book,
  toeic as Book,
  collins as Book,
].map(annotateJapanese);

// 收藏词条仅存 word/phonetic/meaning/pos/bookId/unitId，例句和词书注释不在数据库而在内置词表 JSON 中。
// 这里根据 bookId + unitId + word 回查，供“从数据库取出收藏后”补全。
export function findWordExamples(bookId: string, unitId: string, word: string): ExampleSentence[] | undefined {
  return findBuiltInWord(bookId, unitId, word)?.examples;
}

export function findWordNotes(bookId: string, unitId: string, word: string): string[] | undefined {
  return findBuiltInWord(bookId, unitId, word)?.notes;
}

function findBuiltInWord(bookId: string, unitId: string, word: string) {
  const book = BUILT_IN_BOOKS.find(b => b.id === bookId);
  const unit = book?.units.find(u => u.id === unitId);
  return unit?.words.find(x => x.word === word);
}

/** 给收藏词条补全 examples、notes 与日语标注（已有则原样返回）。 */
export function enrichFavorite<T extends {
  bookId: string;
  unitId: string;
  word: string;
  examples?: ExampleSentence[];
  notes?: string[];
  ja?: string;
  jaKana?: string;
}>(fav: T): T {
  const needEx = !fav.examples || fav.examples.length === 0;
  const needNotes = !fav.notes || fav.notes.length === 0;
  const needJa = JA_BOOK_IDS.has(fav.bookId) && !fav.ja;
  if (!needEx && !needNotes && !needJa) return fav;
  const builtin = findBuiltInWord(fav.bookId, fav.unitId, fav.word);
  const out = { ...fav };
  if (needEx && builtin?.examples) out.examples = builtin.examples;
  if (needNotes && builtin?.notes) out.notes = builtin.notes;
  if (needJa) {
    // 词书改版/乱序后旧收藏的 unitId 可能对不上，日语映射按单词本身回查，不依赖 unitId
    const hit = JA_MAP[normalizeWordKey(fav.word)];
    if (hit && hit[0]) {
      out.ja = hit[0];
      out.jaKana = hit[1] || '';
    }
  }
  return out;
}
