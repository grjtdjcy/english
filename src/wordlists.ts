import type { Book, ExampleSentence } from './models';

import cet6 from './assets/wordlists/cet6.json';
import toefl from './assets/wordlists/toefl.json';
import hongbaoshu from './assets/wordlists/hongbaoshu.json';
import toeic from './assets/wordlists/toeic.json';
import collins from './assets/wordlists/collins.json';

export const BUILT_IN_BOOKS: Book[] = [
  cet6 as Book,
  toefl as Book,
  hongbaoshu as Book,
  toeic as Book,
  collins as Book,
];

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

/** 给收藏词条补全 examples 与 notes（已有则原样返回）。 */
export function enrichFavorite<T extends { bookId: string; unitId: string; word: string; examples?: ExampleSentence[]; notes?: string[] }>(fav: T): T {
  const needEx = !fav.examples || fav.examples.length === 0;
  const needNotes = !fav.notes || fav.notes.length === 0;
  if (!needEx && !needNotes) return fav;
  const builtin = findBuiltInWord(fav.bookId, fav.unitId, fav.word);
  if (!builtin) return fav;
  const out = { ...fav };
  if (needEx && builtin.examples) out.examples = builtin.examples;
  if (needNotes && builtin.notes) out.notes = builtin.notes;
  return out;
}
