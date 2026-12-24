import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import type { ReactNode } from 'react';
import type { FavoriteWord, FavoriteFolder, AppSettings } from './models';
import * as storage from './db';
import type { StorageMode } from './db';
import { enrichFavorite } from './wordlists';
import { playbackState, uiState } from './PlaybackContext';

interface AppState {
  favorites: FavoriteWord[];
  folders: FavoriteFolder[];
  settings: AppSettings;
  refresh: () => void;
  loading: boolean;
  /** 本地数据库无法打开（通常是浏览器存储空间已满） */
  storageError: boolean;
  /** 清理本地数据库并刷新页面，用于恢复 */
  recoverStorage: () => void;
  /** 当前生效的存储后端：idb / local / memory */
  storageMode: StorageMode;
}

const DEFAULT_SETTINGS: AppSettings = {
  enRepeatCount: 1, cnRepeatCount: 1, jaRepeatCount: 1, enRate: 1.0, cnRate: 1.0, jaRate: 1.0,
  ttsEngine: 'online', showExamples: false, exampleEnRepeat: 1, exampleCnRepeat: 1,
  cycleCount: 1, dayMode: false, swipeNav: false, showPhonetic: true,
};

const AppContext = createContext<AppState>({
  favorites: [],
  folders: [],
  settings: DEFAULT_SETTINGS,
  refresh: () => {},
  loading: true,
  storageError: false,
  recoverStorage: () => {},
  storageMode: 'memory',
});

export function AppProvider({ children }: { children: ReactNode }) {
  const [favorites, setFavorites] = useState<FavoriteWord[]>([]);
  const [folders, setFolders] = useState<FavoriteFolder[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [storageError, setStorageError] = useState(false);
  const [storageMode, setStorageMode] = useState<StorageMode>('memory');
  const [dbReady, setDbReady] = useState(false);
  const hasLoaded = useRef(false);

  const refresh = useCallback(async () => {
    const [f, fd, s] = await Promise.all([
      storage.getFavorites(),
      storage.getFolders(),
      storage.getSettings(),
    ]);
    setFavorites(f.map(enrichFavorite));
    setFolders(fd);
    setSettings(s);
  }, []);

  // 打开本地数据库；失败（存储配额耗尽）时引导用户清理
  useEffect(() => {
    let alive = true;
    storage.initDb().then(async ok => {
      if (!alive) return;
      if (!ok) {
        setStorageError(true);
        setLoading(false);
        return;
      }
      setStorageMode(storage.getStorageMode());
      setDbReady(true);
      await refresh();
      if (!alive) return;
      hasLoaded.current = true;
      setLoading(false);
    }).catch(async () => {
      if (!alive) return;
      setStorageError(true);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [refresh]);

  const recoverStorage = useCallback(() => {
    storage.resetLocalDb()
      .catch(e => console.error('[DB] 清理本地数据库失败:', e))
      .finally(() => window.location.reload());
  }, []);

  // 学习时长统计（仅本地）：
  // 仅在以下情况计入：① 正在放音（含锁屏/切后台听音频）；② 停留在播放器界面且窗口在前台（可见且有焦点）。
  useEffect(() => {
    if (!dbReady || loading) return;

    const shouldCount = () =>
      playbackState.isPlaying ||
      ((uiState.page === 'listening' || uiState.page === 'review') && document.visibilityState === 'visible' && document.hasFocus());

    let last = Date.now();
    let counting = shouldCount();
    let pending = 0; // 已累计但尚未落库的秒数
    let flushing = false;

    const flush = async () => {
      if (flushing || pending <= 0) return;
      flushing = true;
      const s = pending;
      pending = 0;
      try {
        await storage.addUsageSeconds(s);
      } catch { /* 忽略写入失败，下次重试 */ }
      finally { flushing = false; }
    };

    const tick = () => {
      const now = Date.now();
      const delta = (now - last) / 1000;
      // 正常间隔且上一窗口处于“应计入”状态才累加；异常大间隔（休眠唤醒）跳过，避免虚高
      if (delta > 0 && delta < 300 && counting) pending += delta;
      last = now;
      counting = shouldCount();
      void flush();
    };

    const timer = window.setInterval(tick, 15000);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    window.addEventListener('blur', tick);
    window.addEventListener('pagehide', tick);
    window.addEventListener('beforeunload', tick);
    window.addEventListener('usage-check', tick);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
      window.removeEventListener('blur', tick);
      window.removeEventListener('pagehide', tick);
      window.removeEventListener('beforeunload', tick);
      window.removeEventListener('usage-check', tick);
      tick();
    };
  }, [dbReady, loading]);

  return (
    <AppContext.Provider value={{ favorites, folders, settings, refresh, loading, storageError, recoverStorage, storageMode }}>
      {children}
    </AppContext.Provider>
  );
}

export function useAppState() {
  return useContext(AppContext);
}
