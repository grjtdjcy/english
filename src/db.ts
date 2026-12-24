import type { FavoriteWord, FavoriteFolder, AppSettings, Word, WordNote, ReviewSchedule, SrsCard, SrsLog, SrsSettings } from './models';

export interface PlaybackSession {
  id: string; // 固定 'current'
  words: Word[];
  idx: number;
  unitName: string;
  bookId: string;
  unitId: string;
  level?: string;
  savedAt: number;
}

// 每日学习时长（仅本地保存，最近 7 天）
export interface DailyUsage {
  day: string; // 本地时区 'YYYY-MM-DD'
  seconds: number;
}

// 删除墓碑：记录“某条数据在什么时间被删了”，避免同步时被另一台设备复活
export interface Tombstones {
  favorites: Record<string, number>;
  folders: Record<string, number>;
  notes: Record<string, number>;
}

// 全部本地数据集中存成一个 JSON 快照，便于在 IndexedDB / localStorage / 内存之间无缝回退
interface DBState {
  favorites: FavoriteWord[];
  folders: FavoriteFolder[];
  notes: WordNote[];
  settings: AppSettings | null;
  settingsUpdatedAt: number;
  playbackSession: PlaybackSession | null;
  dailyUsage: Record<string, number>;
  tombstones: Tombstones;
  /** Anki 式记忆：卡片表（key=正常化单词）与复习日志、设置 */
  srsCards: Record<string, SrsCard>;
  srsLogs: SrsLog[];
  srsSettings: SrsSettings;
}

// 与云端交换的完整快照
export interface SyncSnapshot extends DBState {
  version: 1;
  syncedAt: number;
}

const EMPTY_TOMBSTONES = (): Tombstones => ({ favorites: {}, folders: {}, notes: {} });

export const DEFAULT_SRS_SETTINGS: SrsSettings = {
  newPerDay: 10,
  maxReviews: 100,
  learnSteps: [1, 10],
  relearnSteps: [10],
  easyUnfavorite: true,
};

const EMPTY_STATE = (): DBState => ({
  favorites: [],
  folders: [],
  notes: [],
  settings: null,
  settingsUpdatedAt: 0,
  playbackSession: null,
  dailyUsage: {},
  tombstones: EMPTY_TOMBSTONES(),
  srsCards: {},
  srsLogs: [],
  srsSettings: { ...DEFAULT_SRS_SETTINGS },
});

export type StorageMode = 'idb' | 'local' | 'memory';

let state: DBState = EMPTY_STATE();
let mode: StorageMode = 'memory';
let opened = false;
let idb: IDBDatabase | null = null;
let saveChain: Promise<void> = Promise.resolve();

const IDB_NAME = 'enWalkmanStore';
const IDB_STORE = 'kv';
const IDB_KEY = 'state';
const LOCAL_KEY = 'enWalkmanStateV1';

// ═══ 底层后端 ═══

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) throw new Error('indexedDB unavailable');
      req = indexedDB.open(IDB_NAME, 1);
    } catch (e) {
      reject(e);
      return;
    }
    const timer = window.setTimeout(() => reject(new Error('indexedDB open timeout')), 2500);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(IDB_STORE)) d.createObjectStore(IDB_STORE);
    };
    req.onerror = () => { window.clearTimeout(timer); reject(req.error ?? new Error('indexedDB open failed')); };
    req.onblocked = () => { window.clearTimeout(timer); reject(new Error('indexedDB blocked')); };
    req.onsuccess = () => { window.clearTimeout(timer); resolve(req.result); };
  });
}

function idbGet(db: IDBDatabase): Promise<string | null> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => reject(req.error ?? new Error('idb get failed'));
    } catch (e) { reject(e); }
  });
}

function idbPut(db: IDBDatabase, json: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(json, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('idb put failed'));
      tx.onabort = () => reject(tx.error ?? new Error('idb put aborted'));
    } catch (e) { reject(e); }
  });
}

function localGet(): string | null {
  try { return window.localStorage.getItem(LOCAL_KEY); } catch { return null; }
}

function localPut(json: string): void {
  window.localStorage.setItem(LOCAL_KEY, json); // 失败（禁用/配额满）时抛错，由调用方降级
}

function parseState(raw: string | null): Partial<DBState> | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw);
    return d && typeof d === 'object' ? d : null;
  } catch {
    return null;
  }
}

function applyLoaded(d: Partial<DBState> | null): void {
  state = { ...EMPTY_STATE(), ...(d ?? {}) };
  if (!Array.isArray(state.favorites)) state.favorites = [];
  if (!Array.isArray(state.folders)) state.folders = [];
  if (!Array.isArray(state.notes)) state.notes = [];
  if (!state.dailyUsage || typeof state.dailyUsage !== 'object') state.dailyUsage = {};
  if (!state.tombstones || typeof state.tombstones !== 'object') state.tombstones = EMPTY_TOMBSTONES();
  if (!state.tombstones.favorites) state.tombstones.favorites = {};
  if (!state.tombstones.folders) state.tombstones.folders = {};
  if (!state.tombstones.notes) state.tombstones.notes = {};
  if (typeof state.settingsUpdatedAt !== 'number') state.settingsUpdatedAt = 0;
  if (!state.srsCards || typeof state.srsCards !== 'object') state.srsCards = {};
  if (!Array.isArray(state.srsLogs)) state.srsLogs = [];
  state.srsSettings = { ...DEFAULT_SRS_SETTINGS, ...(state.srsSettings || {}) };
}

/** 写入当前后端；失败时逐级降级（IndexedDB → localStorage → 内存） */
async function writeNow(): Promise<void> {
  const json = JSON.stringify(state);
  if (mode === 'idb' && idb) {
    try { await idbPut(idb, json); return; } catch (e) {
      console.warn('[DB] IndexedDB 写入失败，降级到 localStorage:', e);
      mode = 'local';
    }
  }
  if (mode === 'local') {
    try { localPut(json); return; } catch (e) {
      console.warn('[DB] localStorage 写入失败，降级为仅本次会话内存保存:', e);
      mode = 'memory';
    }
  }
  // memory 模式：数据已在 state 中，无需落盘
}

/** 排队串行保存，避免并发写入顺序错乱 */
function persist(): Promise<void> {
  saveChain = saveChain.then(writeNow, writeNow);
  return saveChain;
}

// ═══ 初始化 / 恢复 ═══

export async function initDb(): Promise<boolean> {
  await saveChain;
  let d: Partial<DBState> | null = null;
  // 1) IndexedDB
  try {
    idb = await openIdb();
    const raw = await idbGet(idb);
    mode = 'idb';
    d = parseState(raw);
  } catch (e) {
    console.warn('[DB] IndexedDB 不可用，尝试 localStorage:', e);
    idb = null;
  }
  // 2) localStorage
  if (mode !== 'idb') {
    try {
      window.localStorage.setItem('__enwalk_test__', '1');
      window.localStorage.removeItem('__enwalk_test__');
      mode = 'local';
      d = parseState(localGet());
    } catch (e) {
      console.warn('[DB] localStorage 不可用，使用内存保存（仅本次会话有效）:', e);
      mode = 'memory';
    }
  }
  applyLoaded(d);
  opened = true;
  cleanupUsage();
  return true;
}

/** 当前实际生效的存储后端（设置页展示用） */
export function getStorageMode(): StorageMode {
  return mode;
}

/** 清理全部本地数据（设置页“清空本地数据”用），调用后需刷新页面 */
export async function resetLocalDb(): Promise<void> {
  try { idb?.close(); } catch { /* ignore */ }
  idb = null;
  try { indexedDB.deleteDatabase(IDB_NAME); } catch { /* ignore */ }
  try { window.localStorage.removeItem(LOCAL_KEY); } catch { /* ignore */ }
  state = EMPTY_STATE();
  mode = 'memory';
  saveChain = Promise.resolve();
}

// ═══ 播放进度会话 ═══

export async function savePlaybackSession(words: Word[], idx: number, unitName: string, bookId: string, unitId: string, level: string): Promise<void> {
  if (!opened) return;
  const s: PlaybackSession = { id: 'current', words, idx, unitName, bookId, unitId, level, savedAt: Date.now() };
  state.playbackSession = s;
  await persist();
}

export async function getPlaybackSession(): Promise<PlaybackSession | null> {
  const s = state.playbackSession;
  if (!s) return null;
  if (Date.now() - s.savedAt > 24 * 60 * 60 * 1000) {
    state.playbackSession = null;
    persist().catch(() => {});
    return null;
  }
  return s;
}

export async function clearPlaybackSession(): Promise<void> {
  if (!state.playbackSession) return;
  state.playbackSession = null;
  await persist();
}

// ═══ 收藏操作 ═══

export async function getFavorites(): Promise<FavoriteWord[]> {
  return [...state.favorites].sort((a, b) => b.favoritedAt - a.favoritedAt);
}

export async function addFavorite(
  word: string, phonetic: string, meaning: string, pos: string,
  bookId: string, bookName: string, unitId: string, unitName: string
): Promise<FavoriteWord> {
  const existing = state.favorites.find(f => f.word === word && f.bookId === bookId && f.unitId === unitId);
  if (existing) return existing;

  const fav: FavoriteWord = {
    id: crypto.randomUUID(),
    word, phonetic, meaning, pos,
    bookId, bookName, unitId, unitName,
    folderId: null,
    favoritedAt: Date.now(),
    updatedAt: Date.now(),
  };
  state.favorites.push(fav);
  await persist();
  return fav;
}

export async function removeFavorite(wordId: string): Promise<void> {
  const i = state.favorites.findIndex(f => f.id === wordId);
  if (i < 0) return;
  state.favorites.splice(i, 1);
  state.tombstones.favorites[wordId] = Date.now();
  await persist();
}

/** 撤销“简单取消收藏”：用快照把收藏记录（同 id）写回 */
export async function restoreFavorite(fav: FavoriteWord): Promise<void> {
  if (state.favorites.some(f => f.id === fav.id)) return;
  state.favorites.push({ ...fav });
  delete state.tombstones.favorites[fav.id];
  await persist();
}

export async function moveFavoriteToFolder(wordId: string, folderId: string | null): Promise<void> {
  const f = state.favorites.find(x => x.id === wordId);
  if (!f || f.folderId === folderId) return;
  f.folderId = folderId;
  f.updatedAt = Date.now();
  await persist();
}

/** 保存收藏单词的记忆复习调度（同时刷新 updatedAt 供多端合并取新） */
export async function updateFavoriteReview(wordId: string, srs: ReviewSchedule): Promise<void> {
  const f = state.favorites.find(x => x.id === wordId);
  if (!f) return;
  f.srs = srs;
  f.updatedAt = Date.now();
  await persist();
}

// ═══ 单词注释 ═══

export async function getNote(word: string, bookId: string, unitId: string): Promise<WordNote | null> {
  return state.notes.find(n => n.word === word && n.bookId === bookId && n.unitId === unitId) ?? null;
}

/** 保存注释（空内容视为删除）。 */
export async function saveNote(
  word: string, phonetic: string, bookId: string, unitId: string, content: string
): Promise<WordNote | null> {
  const text = content.trim();
  const existing = await getNote(word, bookId, unitId);

  if (!text) {
    if (existing) await deleteNote(existing);
    return null;
  }

  const note: WordNote = {
    id: existing?.id ?? crypto.randomUUID(),
    word, phonetic, bookId, unitId,
    content: text,
    updatedAt: Date.now(),
  };
  if (existing) Object.assign(existing, note);
  else state.notes.push(note);
  await persist();
  return note;
}

export async function deleteNote(note: WordNote): Promise<void> {
  const i = state.notes.findIndex(n => n.id === note.id);
  if (i < 0) return;
  state.notes.splice(i, 1);
  state.tombstones.notes[note.id] = Date.now();
  await persist();
}

// ═══ 文件夹操作 ═══

export async function getFolders(): Promise<FavoriteFolder[]> {
  return [...state.folders].sort((a, b) => a.createdAt - b.createdAt);
}

export async function createFolder(name: string, color: string): Promise<FavoriteFolder> {
  const folder: FavoriteFolder = {
    id: crypto.randomUUID(),
    name, color,
    createdAt: Date.now(),
  };
  state.folders.push(folder);
  await persist();
  return folder;
}

export async function deleteFolder(folderId: string): Promise<void> {
  const i = state.folders.findIndex(f => f.id === folderId);
  if (i < 0) return;
  state.folders.splice(i, 1);
  const now = Date.now();
  state.tombstones.folders[folderId] = now;
  // 文件夹内的单词移回未分类（更新时间，保证合并时不被旧分组覆盖）
  for (const w of state.favorites) {
    if (w.folderId === folderId) { w.folderId = null; w.updatedAt = now; }
  }
  await persist();
}

// ═══ 设置操作 ═══
const DEFAULT_SETTINGS: AppSettings = {
  enRepeatCount: 1,
  cnRepeatCount: 1,
  jaRepeatCount: 1,
  enRate: 1.0,
  cnRate: 1.0,
  jaRate: 1.0,
  ttsEngine: 'online',
  showExamples: false,
  exampleEnRepeat: 1,
  exampleCnRepeat: 1,
  cycleCount: 1,
  dayMode: false,
  swipeNav: false,
  showPhonetic: true,
};

export async function getSettings(): Promise<AppSettings> {
  return state.settings ? { ...DEFAULT_SETTINGS, ...state.settings } : { ...DEFAULT_SETTINGS };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const { key: _key, ...rest } = settings;
  state.settings = rest;
  state.settingsUpdatedAt = Date.now();
  await persist();
}

// ═══ 同步快照读写 ═══

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** 导出当前全部本地数据，供同步合并使用 */
export function exportSnapshot(): SyncSnapshot {
  return deepClone({
    version: 1 as const,
    syncedAt: Date.now(),
    favorites: state.favorites,
    folders: state.folders,
    notes: state.notes,
    settings: state.settings,
    settingsUpdatedAt: state.settingsUpdatedAt,
    playbackSession: state.playbackSession,
    dailyUsage: state.dailyUsage,
    tombstones: state.tombstones,
    srsCards: state.srsCards,
    srsLogs: state.srsLogs,
    srsSettings: state.srsSettings,
  });
}

/** 用合并后的快照整体替换本地状态并落盘 */
export async function applySnapshot(snap: SyncSnapshot): Promise<void> {
  state = {
    favorites: snap.favorites ?? [],
    folders: snap.folders ?? [],
    notes: snap.notes ?? [],
    settings: snap.settings ?? null,
    settingsUpdatedAt: snap.settingsUpdatedAt ?? 0,
    playbackSession: snap.playbackSession ?? null,
    dailyUsage: snap.dailyUsage ?? {},
    tombstones: snap.tombstones ?? EMPTY_TOMBSTONES(),
    srsCards: snap.srsCards ?? {},
    srsLogs: snap.srsLogs ?? [],
    srsSettings: { ...DEFAULT_SRS_SETTINGS, ...(snap.srsSettings ?? {}) },
  };
  if (!state.tombstones.favorites) state.tombstones.favorites = {};
  if (!state.tombstones.folders) state.tombstones.folders = {};
  if (!state.tombstones.notes) state.tombstones.notes = {};
  await persist();
}

// ═══ Anki 式记忆复习（独立卡片，不限于收藏） ═══

export function getAllSrsCards(): SrsCard[] {
  return Object.values(state.srsCards).sort((a, b) => a.due - b.due);
}

export function getSrsCard(key: string): SrsCard | null {
  return state.srsCards[key] ?? null;
}

export async function saveSrsCard(card: SrsCard): Promise<void> {
  state.srsCards[card.key] = card;
  await persist();
}

export function getSrsLogs(): SrsLog[] {
  return state.srsLogs;
}

export async function appendSrsLog(log: SrsLog): Promise<void> {
  state.srsLogs.push(log);
  // 日志最多保留最近 5000 条，避免无限膨胀
  if (state.srsLogs.length > 5000) state.srsLogs = state.srsLogs.slice(-5000);
  await persist();
}

export function getSrsSettings(): SrsSettings {
  return { ...DEFAULT_SRS_SETTINGS, ...state.srsSettings };
}

export async function saveSrsSettings(patch: Partial<SrsSettings>): Promise<void> {
  state.srsSettings = { ...DEFAULT_SRS_SETTINGS, ...state.srsSettings, ...patch };
  await persist();
}

/** 清空记忆数据（卡片+日志），用于重置 */
export async function resetSrsData(): Promise<void> {
  state.srsCards = {};
  state.srsLogs = [];
  await persist();
}

/** 删除某张记忆卡片（收藏被删时可选择不改卡片；供“重置/删除进度”用） */
export async function deleteSrsCard(key: string): Promise<void> {
  if (!(key in state.srsCards)) return;
  delete state.srsCards[key];
  await persist();
}

// ═══ 每日学习时长统计（仅本地，保留最近 7 天） ═══

const USAGE_KEEP_DAYS = 7;

/** 本地时区下的 YYYY-MM-DD 日期键 */
export function localDayKey(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 保留窗口的起始日（本地时区，00:00 为一天分界） */
export function usageCutoffDay(): string {
  const now = new Date();
  return localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (USAGE_KEEP_DAYS - 1)));
}

function cleanupUsage(): void {
  const cutoff = usageCutoffDay();
  let changed = false;
  for (const day of Object.keys(state.dailyUsage)) {
    if (day < cutoff) { delete state.dailyUsage[day]; changed = true; }
  }
  if (changed) persist().catch(() => {});
}

/** 把一段秒数累加到“今天”（本地时区） */
export async function addUsageSeconds(seconds: number): Promise<void> {
  if (!(seconds > 0)) return;
  const day = localDayKey();
  state.dailyUsage[day] = (state.dailyUsage[day] ?? 0) + seconds;
  await persist();
}

/** 取最近 N 天（含今天）的学习时长，按日期升序返回，缺失日期补 0 */
export async function getDailyUsage(days = 7): Promise<DailyUsage[]> {
  const out: DailyUsage[] = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = localDayKey(d);
    out.push({ day: key, seconds: state.dailyUsage[key] ?? 0 });
  }
  return out;
}
