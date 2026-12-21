import type { Book, ExampleSentence } from './models';

import cet6 from './assets/wordlists/cet6.json';
import toefl from './assets/wordlists/toefl.json';
import hongbaoshu from './assets/wordlists/hongbaoshu.json';

export const BUILT_IN_BOOKS: Book[] = [
  cet6 as Book,
  toefl as Book,
  hongbaoshu as Book,
];

// 收藏词条仅存 word/phonetic/meaning/pos/bookId/unitId，例句不在数据库而在内置词表 JSON 中。
// 这里根据 bookId + unitId + word 回查例句，供“从数据库取出收藏后”补全例句。
export function findWordExamples(bookId: string, unitId: string, word: string): ExampleSentence[] | undefined {
  const book = BUILT_IN_BOOKS.find(b => b.id === bookId);
  const unit = book?.units.find(u => u.id === unitId);
  const w = unit?.words.find(x => x.word === word);
  return w?.examples;
}

/** 给收藏词条补全 examples（已有则原样返回）。 */
export function enrichFavorite<T extends { bookId: string; unitId: string; word: string; examples?: ExampleSentence[] }>(fav: T): T {
  if (fav.examples && fav.examples.length > 0) return fav;
  const examples = findWordExamples(fav.bookId, fav.unitId, fav.word);
  return examples ? { ...fav, examples } : fav;
}
