// 一键云同步：Supabase 单行快照（Anki 式按钮，无需账号/同步码）
import {
  exportSnapshot, applySnapshot,
  type SyncSnapshot,
} from './db';
import { DEFAULT_SRS_SETTINGS } from './db';
import type { FavoriteWord, FavoriteFolder, WordNote, AppSettings, SrsCard, SrsLog, SrsSettings } from './models';

export const SUPABASE_URL = 'https://kzomycrockniypoivgwx.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_neWNjFnu6e5xLgVnZIK7Rw_UI4z3hDd';
const TABLE = 'en_sync_state';
const ROW_ID = 'default';
const TIMEOUT_MS = 15000;
const TOMBSTONE_KEEP_MS = 90 * 24 * 60 * 60 * 1000;

export type SyncErrorKind = 'setup' | 'network' | 'auth' | 'unknown';

export class SyncError extends Error {
  kind: SyncErrorKind;
  constructor(kind: SyncErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface SyncResult {
  favorites: number;
  folders: number;
  notes: number;
  restoredSession: boolean;
}

// ═══ 合并算法（另一端旧数据 + 本端数据 → 合并结果） ═══

type TombMap = Record<string, number>;

function mergeTombstones(a?: TombMap, b?: TombMap): TombMap {
  const out: TombMap = { ...(a ?? {}) };
  for (const [id, t] of Object.entries(b ?? {})) {
    if (!(id in out) || t > out[id]) out[id] = t;
  }
  const cutoff = Date.now() - TOMBSTONE_KEEP_MS;
  for (const id of Object.keys(out)) {
    if (out[id] < cutoff) delete out[id];
  }
  return out;
}

function favTime(f: FavoriteWord): number {
  return f.updatedAt ?? f.favoritedAt ?? 0;
}

/** 把两份快照按“最后修改时间优先 + 删除墓碑”合并，避免任何一端丢数据或复活已删数据 */
export function mergeSnapshots(a: SyncSnapshot, b: SyncSnapshot): SyncSnapshot {
  const tombstones = {
    favorites: mergeTombstones(a.tombstones?.favorites, b.tombstones?.favorites),
    folders: mergeTombstones(a.tombstones?.folders, b.tombstones?.folders),
    notes: mergeTombstones(a.tombstones?.notes, b.tombstones?.notes),
  };

  // 收藏：按 id 合并，修改时间新的胜出，墓碑晚于修改则视为已删
  const favMap = new Map<string, FavoriteWord>();
  for (const f of [...(a.favorites ?? []), ...(b.favorites ?? [])]) {
    const prev = favMap.get(f.id);
    if (!prev || favTime(f) > favTime(prev)) favMap.set(f.id, f);
  }
  const favorites: FavoriteWord[] = [];
  for (const [id, f] of favMap) {
    if ((tombstones.favorites[id] ?? 0) >= favTime(f)) continue;
    favorites.push(f);
  }

  // 文件夹
  const folderMap = new Map<string, FavoriteFolder>();
  for (const fd of [...(a.folders ?? []), ...(b.folders ?? [])]) {
    const prev = folderMap.get(fd.id);
    if (!prev || (fd.createdAt ?? 0) > (prev.createdAt ?? 0)) folderMap.set(fd.id, fd);
  }
  const folders: FavoriteFolder[] = [];
  for (const [id, fd] of folderMap) {
    if ((tombstones.folders[id] ?? 0) >= (fd.createdAt ?? 0)) continue;
    folders.push(fd);
  }
  // 收藏指向已不存在的文件夹时归回未分类
  const folderIds = new Set(folders.map(f => f.id));
  for (const f of favorites) {
    if (f.folderId && !folderIds.has(f.folderId)) f.folderId = null;
  }

  // 注释：按 id 合并，updatedAt 新的胜出
  const noteMap = new Map<string, WordNote>();
  for (const n of [...(a.notes ?? []), ...(b.notes ?? [])]) {
    const prev = noteMap.get(n.id);
    if (!prev || (n.updatedAt ?? 0) > (prev.updatedAt ?? 0)) noteMap.set(n.id, n);
  }
  const notes: WordNote[] = [];
  for (const [id, n] of noteMap) {
    if ((tombstones.notes[id] ?? 0) >= (n.updatedAt ?? 0)) continue;
    notes.push(n);
  }

  // 设置：整组取最近保存的一份
  const aSetTime = a.settingsUpdatedAt ?? 0;
  const bSetTime = b.settingsUpdatedAt ?? 0;
  let settings: AppSettings | null;
  let settingsUpdatedAt: number;
  if (bSetTime > aSetTime) {
    settings = b.settings ?? null;
    settingsUpdatedAt = bSetTime;
  } else if (aSetTime > bSetTime) {
    settings = a.settings ?? null;
    settingsUpdatedAt = aSetTime;
  } else {
    settings = a.settings ?? b.settings ?? null;
    settingsUpdatedAt = aSetTime;
  }

  // 播放进度：取最近一次保存
  const pa = a.playbackSession;
  const pb = b.playbackSession;
  let playbackSession = null as SyncSnapshot['playbackSession'];
  if (pa && pb) playbackSession = (pb.savedAt ?? 0) > (pa.savedAt ?? 0) ? pb : pa;
  else playbackSession = pb ?? pa ?? null;

  // 每日学习时长：同日取较大值（避免两台设备重复累加）
  const dailyUsage: Record<string, number> = { ...(a.dailyUsage ?? {}) };
  for (const [day, sec] of Object.entries(b.dailyUsage ?? {})) {
    dailyUsage[day] = Math.max(dailyUsage[day] ?? 0, sec ?? 0);
  }

  // 记忆卡片：按 key 合并，updatedAt/最近复习时间新的胜出（两端复习都保留较新的卡片状态）
  const cardMap = new Map<string, SrsCard>();
  for (const c of [...Object.values(a.srsCards ?? {}), ...Object.values(b.srsCards ?? {})]) {
    if (!c || !c.key) continue;
    const prev = cardMap.get(c.key);
    const curTime = Math.max(c.updatedAt ?? 0, c.lastReviewedAt ?? 0);
    const prevTime = prev ? Math.max(prev.updatedAt ?? 0, prev.lastReviewedAt ?? 0) : -1;
    if (!prev || curTime > prevTime) cardMap.set(c.key, c);
  }
  const srsCards: Record<string, SrsCard> = {};
  for (const [k, c] of cardMap) srsCards[k] = c;

  // 复习日志：按 id 并集去重，保留最近 5000 条
  const logMap = new Map<string, SrsLog>();
  for (const l of [...(a.srsLogs ?? []), ...(b.srsLogs ?? [])]) {
    if (!l || !l.id) continue;
    if (!logMap.has(l.id)) logMap.set(l.id, l);
  }
  const srsLogs = [...logMap.values()].sort((x, y) => (x.at ?? 0) - (y.at ?? 0)).slice(-5000);

  // 记忆设置：整组取最近保存的一份（无更新时间记录，合并时以本端为准保守处理）
  const srsSettings: SrsSettings = {
    ...DEFAULT_SRS_SETTINGS,
    ...(b.srsSettings ?? {}),
    ...(a.srsSettings ?? {}),
  };

  return {
    version: 1,
    syncedAt: Date.now(),
    favorites,
    folders,
    notes,
    settings,
    settingsUpdatedAt,
    playbackSession,
    dailyUsage,
    tombstones,
    srsCards,
    srsLogs,
    srsSettings,
  };
}

// ═══ Supabase REST ═══

function baseHeaders(): Record<string, string> {
  return {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    'Content-Type': 'application/json',
  };
}

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    throw new SyncError('network', '连不上云端，请检查网络后重试');
  } finally {
    window.clearTimeout(timer);
  }
}

function explainHttpError(status: number, bodyText: string): SyncError {
  let code = '';
  let message = '';
  try {
    const j = JSON.parse(bodyText);
    code = j.code ?? '';
    message = j.message ?? '';
  } catch { /* ignore */ }
  if (code === 'PGRST205' || code === '42P01' || /Could not find the table|does not exist/i.test(message)) {
    return new SyncError('setup', '云端同步表还没创建，请先在 Supabase 执行 sync-setup.sql');
  }
  if (status === 401 || status === 403 || code === '42501' || /row-level security/i.test(message)) {
    return new SyncError('auth', '云端拒绝访问：请确认同步表的访问权限已按 sync-setup.sql 配好');
  }
  return new SyncError('unknown', `云端返回错误（${status}）${message ? '：' + message.slice(0, 80) : ''}`);
}

async function fetchCloud(): Promise<SyncSnapshot | null> {
  const url = `${SUPABASE_URL}/rest/v1/${TABLE}?id=eq.${ROW_ID}&select=payload,updated_at`;
  const res = await timedFetch(url, { method: 'GET', headers: baseHeaders() });
  if (!res.ok) throw explainHttpError(res.status, await res.text());
  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const payload = rows[0]?.payload;
  if (!payload || typeof payload !== 'object') return null;
  return payload as SyncSnapshot;
}

async function pushCloud(snap: SyncSnapshot): Promise<void> {
  const url = `${SUPABASE_URL}/rest/v1/${TABLE}?on_conflict=id`;
  const res = await timedFetch(url, {
    method: 'POST',
    headers: {
      ...baseHeaders(),
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({ id: ROW_ID, payload: snap, updated_at: new Date().toISOString() }),
  });
  if (!res.ok) throw explainHttpError(res.status, await res.text());
}

// ═══ 一键同步入口 ═══

/** 拉取云端 → 与本机合并 → 写回云端 → 更新本机。重复点击/多端先后点击都安全。 */
export async function syncNow(): Promise<SyncResult> {
  const local = exportSnapshot();
  let remote: SyncSnapshot | null = null;
  try {
    remote = await fetchCloud();
  } catch (e) {
    if (e instanceof SyncError) throw e;
    throw new SyncError('unknown', '读取云端数据失败');
  }

  const merged = remote ? mergeSnapshots(local, remote) : local;
  merged.version = 1;
  merged.syncedAt = Date.now();

  try {
    await pushCloud(merged);
  } catch (e) {
    if (e instanceof SyncError) throw e;
    throw new SyncError('unknown', '上传云端数据失败');
  }

  await applySnapshot(merged);

  const restoredSession = !!merged.playbackSession &&
    (merged.playbackSession.savedAt ?? 0) > (local.playbackSession?.savedAt ?? 0);

  return {
    favorites: merged.favorites.length,
    folders: merged.folders.length,
    notes: merged.notes.length,
    restoredSession,
  };
}
