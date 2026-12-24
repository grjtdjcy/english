import React, { useState, useRef, useEffect, useCallback } from 'react';
import { AppProvider, useAppState } from './AppContext';
import { PlaybackProvider, usePlayback, uiState } from './PlaybackContext';
import * as storage from './db';
import { syncNow, SyncError } from './sync';
import BookListScreen from './screens/BookListScreen';
import UnitListScreen from './screens/UnitListScreen';
import ListeningScreen from './screens/ListeningScreen';
import FavoritesScreen from './screens/FavoritesScreen';
import MemoryScreen from './screens/MemoryScreen';
import SettingsScreen from './screens/SettingsScreen';
import type { Book, Unit, Word, FavoriteWord } from './models';

type Page =
  | { id: 'books' }
  | { id: 'favorites' }
  | { id: 'memory' }
  | { id: 'settings' }
  | { id: 'unitList'; book: Book }
  | { id: 'listening'; book: Book; unit: Unit; isFavMode?: boolean; favWords?: Word[]; favStartIndex?: number };

function AppInner() {
  const { loading, settings, favorites, refresh, storageError, recoverStorage } = useAppState();
  const [page, setPage] = useState<Page>({ id: 'books' });
  // 收藏页选中的文件夹提升到此处保存：去听词再返回时仍停留在原文件夹
  const [favFolderId, setFavFolderId] = useState<string | null>(null);
  const [memImmersive, setMemImmersive] = useState(false);
  const pb = usePlayback();
  const showMini = pb.hasSession && pb.currentWord !== null && page.id !== 'listening' && page.id !== 'memory';

  // ═══ 一键云同步（Anki 式按钮） ═══
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'ok' | 'error'>('idle');
  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);
  const toastTimer = useRef<number | null>(null);
  const syncResetTimer = useRef<number | null>(null);

  const showToast = useCallback((text: string, kind: 'ok' | 'err') => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, kind });
    toastTimer.current = window.setTimeout(() => setToast(null), kind === 'err' ? 5000 : 2800);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    if (syncResetTimer.current) window.clearTimeout(syncResetTimer.current);
  }, []);

  const handleSync = useCallback(async () => {
    if (syncState === 'syncing') return;
    if (syncResetTimer.current) { window.clearTimeout(syncResetTimer.current); syncResetTimer.current = null; }
    setSyncState('syncing');
    try {
      const r = await syncNow();
      await refresh();
      window.dispatchEvent(new Event('usage-updated'));
      setSyncState('ok');
      showToast(
        `同步完成：收藏 ${r.favorites} 条 · 注释 ${r.notes} 条` + (r.restoredSession ? ' · 播放进度已更新' : ''),
        'ok'
      );
      syncResetTimer.current = window.setTimeout(() => setSyncState('idle'), 3500);
    } catch (e) {
      setSyncState('error');
      const msg = e instanceof SyncError ? e.message : '同步失败，请稍后重试';
      showToast(`同步失败：${msg}`, 'err');
      syncResetTimer.current = window.setTimeout(() => setSyncState('idle'), 6000);
    }
  }, [syncState, refresh, showToast]);

  const listeningPageRef = useRef<Page | null>(null);
  const hasAutoRestored = useRef(false);
  useEffect(() => { if (page.id === 'listening') listeningPageRef.current = page; }, [page]);
  // 共享当前页面给学习时长统计（只有停留在播放器界面时才计时），并让统计立即结算一次边界
  useEffect(() => { uiState.page = page.id; window.dispatchEvent(new Event('usage-check')); }, [page.id]);

  useEffect(() => { pb.setEnRepeatCount(settings.enRepeatCount); }, [settings.enRepeatCount, pb]);
  useEffect(() => { pb.setCnRepeatCount(settings.cnRepeatCount); }, [settings.cnRepeatCount, pb]);
  useEffect(() => { pb.setJaRepeatCount(settings.jaRepeatCount); }, [settings.jaRepeatCount, pb]);
  useEffect(() => { pb.setEnRate(settings.enRate); }, [settings.enRate, pb]);
  useEffect(() => { pb.setCnRate(settings.cnRate); }, [settings.cnRate, pb]);
  useEffect(() => { pb.setJaRate(settings.jaRate); }, [settings.jaRate, pb]);
  useEffect(() => { pb.setTtsEngine(settings.ttsEngine); }, [settings.ttsEngine, pb]);
  useEffect(() => { pb.setExampleEnRepeat(settings.exampleEnRepeat); }, [settings.exampleEnRepeat, pb]);
  useEffect(() => { pb.setExampleCnRepeat(settings.exampleCnRepeat); }, [settings.exampleCnRepeat, pb]);
  useEffect(() => { pb.setCycleCount(settings.cycleCount); }, [settings.cycleCount, pb]);

  // 恢复中断的播放会话
  const savedSession = pb.savedSession;
  const handleResume = useCallback(() => {
    const s = savedSession;
    if (!s) return;
    pb.resumeSession();
    setPage({ id: 'listening', book: { id: s.bookId, name: s.unitName, level: '', levelName: '', description: '', units: [] }, unit: { id: s.unitId, name: s.unitName, words: s.words } });
  }, [savedSession, pb]);

  // 启动 / 页面重载时自动恢复播放
  useEffect(() => {
    if (!loading && savedSession && !pb.hasSession && !hasAutoRestored.current) {
      hasAutoRestored.current = true;
      handleResume();
    }
  }, [loading, savedSession, pb.hasSession, handleResume]);

  // 本地数据库打不开（多为浏览器存储空间已满）：给出清理入口
  if (storageError) {
    return (
      <div className="screen lock-screen">
        <div className="lock-card">
          <div className="lock-icon">⚠️</div>
          <div className="lock-title">存储空间已满</div>
          <div className="lock-desc">
            浏览器本地存储空间不足，数据库无法打开，因此收藏、注释、播放进度和设置都用不了。
            请先清理设备磁盘空间，再点下面的按钮重建本地数据。
          </div>
          <button className="lock-btn" onClick={recoverStorage}>清理本地数据并恢复</button>
        </div>
      </div>
    );
  }

  if (loading) {
    return <div className="screen lock-screen"><div className="lock-card"><div className="speak-label">加载中...</div></div></div>;
  }

  const renderScreen = () => {
    switch (page.id) {
      case 'books':
        return <BookListScreen onSelectBook={(book) => setPage({ id: 'unitList', book })} />;
      case 'favorites':
        return (
          <FavoritesScreen
            selectedFolderId={favFolderId}
            onSelectFolder={setFavFolderId}
            onPlayFavorites={(words: FavoriteWord[], startIndex = 0, folderId = null) => {
              setPage({
                id: 'listening',
                book: { id: 'favorites', name: '我的收藏', level: '', levelName: '', description: '', units: [] },
                // 每个文件夹（含未分类）用独立 unit id，避免播放器把上一个文件夹的会话当成同一个
                unit: { id: folderId ? `favorites:${folderId}` : 'favorites', name: '收藏列表', words },
                isFavMode: true,
                favWords: words,
                favStartIndex: startIndex,
              });
            }}
          />
        );
      case 'memory':
        return <MemoryScreen onImmersiveChange={setMemImmersive} />;
      case 'settings':
        return (
          <SettingsScreen
            onBooksClick={() => setPage({ id: 'books' })}
            onFavoritesClick={() => setPage({ id: 'favorites' })}
          />
        );
      case 'unitList':
        return (
          <UnitListScreen
            book={page.book}
            onSelectUnit={(unit: Unit) => setPage({ id: 'listening', book: page.book, unit })}
            onBack={() => setPage({ id: 'books' })}
          />
        );
      case 'listening':
        return (
          <ListeningScreen
            book={page.book}
            unit={page.unit}
            wordList={page.favWords}
            isFavoriteMode={page.isFavMode}
            startIndex={page.favStartIndex}
            onBack={() => {
              if (page.isFavMode) setPage({ id: 'favorites' });
              else setPage({ id: 'unitList', book: page.book });
            }}
          />
        );
    }
  };

  const activeTab = page.id === 'settings' ? 'settings'
    : page.id === 'memory' ? 'memory'
    : page.id === 'favorites' || (page.id === 'listening' && page.isFavMode) ? 'favorites'
    : 'books';

  const showTabBar = page.id !== 'listening' && !(page.id === 'memory' && memImmersive);

  const rootClass = [
    showMini ? 'app-has-mini' : '',
    !showTabBar ? 'no-tab' : '',
  ].filter(Boolean).join(' ');

  const isMiniFav = favorites.some(f =>
    f.word === pb.currentWord?.word &&
    f.bookId === pb.bookId &&
    f.unitId === pb.unitId
  );

  const handleMiniFav = async () => {
    const w = pb.currentWord;
    if (!w) return;
    if (isMiniFav) {
      const f = favorites.find(fv =>
        fv.word === w.word && fv.bookId === pb.bookId && fv.unitId === pb.unitId
      );
      if (f) { await storage.removeFavorite(f.id); try { navigator.vibrate([30, 50, 30]); } catch { /* ignore */ } }
    } else {
      await storage.addFavorite(w.word, w.phonetic, w.meaning, w.pos, pb.bookId, '', pb.unitId, pb.unitName);
      try { navigator.vibrate(100); } catch { /* ignore */ }
    }
    refresh();
  };

  return (
    <div className={rootClass} data-theme={settings.dayMode ? 'day' : 'night'}>
      {renderScreen()}
      {showMini && (
        <div className="mini-player">
          <div className="mini-info" onClick={() => { if (listeningPageRef.current) setPage(listeningPageRef.current); }}>
            <div className="mini-word">{pb.currentWord!.word}</div>
            <div className="mini-unit">{pb.unitName} · {pb.currentIndex + 1}/{pb.totalWords}</div>
          </div>
          <button
            className={`mini-fav-btn ${isMiniFav ? 'mini-favd' : ''}`}
            onClick={handleMiniFav}
          >
            {isMiniFav ? '♥' : '♡'}
          </button>
          <button className="mini-play-btn" onClick={pb.togglePlayPause}>
            {pb.isPlaying ? '⏸' : '▶'}
          </button>
          <button className="mini-close-btn" onClick={pb.stopPlayback}>✕</button>
        </div>
      )}
      {showTabBar && (
        <TabBar
          activeTab={activeTab}
          onTab={(id) => setPage({ id } as Page)}
          onSync={handleSync}
          syncState={syncState}
        />
      )}
      {toast && <div className={`sync-toast sync-toast-${toast.kind}`}>{toast.text}</div>}
    </div>
  );
}

function TabBar({ activeTab, onTab, onSync, syncState }: {
  activeTab: string;
  onTab: (id: string) => void;
  onSync: () => void;
  syncState: 'idle' | 'syncing' | 'ok' | 'error';
}) {
  const syncLabel = syncState === 'syncing' ? '同步中'
    : syncState === 'ok' ? '已同步'
    : syncState === 'error' ? '重试' : '同步';
  return (
    <div className="tab-bar">
      <button className={`tab ${activeTab === 'books' ? 'tab-active' : ''}`} onClick={() => onTab('books')}>
        <span className="tab-icon">📚</span><span className="tab-label">词单</span>
      </button>
      <button className={`tab ${activeTab === 'favorites' ? 'tab-active' : ''}`} onClick={() => onTab('favorites')}>
        <span className="tab-icon">★</span><span className="tab-label">收藏</span>
      </button>
      <button className={`tab ${activeTab === 'memory' ? 'tab-active' : ''}`} onClick={() => onTab('memory')}>
        <span className="tab-icon">🧠</span><span className="tab-label">记忆</span>
      </button>
      <button className={`tab tab-sync sync-${syncState}`} onClick={onSync} disabled={syncState === 'syncing'}>
        <span className="tab-icon sync-icon">
          {syncState === 'syncing'
            ? <span className="sync-spinner" />
            : syncState === 'ok'
              ? <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
              : syncState === 'error'
                ? <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 8v5" /><circle cx="12" cy="17" r="0.8" fill="currentColor" /><path d="M10.3 3.9 2.2 18a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></svg>
                : <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17.5 19a4.5 4.5 0 0 0 .4-8.98A6 6 0 0 0 6.3 11.2 4 4 0 0 0 6.5 19h11z" /><path d="M12 11v6" /><path d="m9.5 14 2.5 2.5 2.5-2.5" /></svg>}
        </span>
        <span className="tab-label">{syncLabel}</span>
      </button>
      <button className={`tab ${activeTab === 'settings' ? 'tab-active' : ''}`} onClick={() => onTab('settings')}>
        <span className="tab-icon">⚙</span><span className="tab-label">设置</span>
      </button>
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <PlaybackProvider>
        <AppInner />
      </PlaybackProvider>
    </AppProvider>
  );
}
