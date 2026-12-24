import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FavoriteWord, ReviewSchedule } from '../models';
import { useAppState } from '../AppContext';
import { usePlayback } from '../PlaybackContext';
import * as storage from '../db';

interface Props {
  folderId: string | null;
  onBack: () => void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function sortQueue(words: FavoriteWord[]): FavoriteWord[] {
  return [...words].sort((a, b) => {
    const da = a.srs?.due ?? 0;
    const db = b.srs?.due ?? 0;
    if (da !== db) return da - db;
    return (b.favoritedAt ?? 0) - (a.favoritedAt ?? 0);
  });
}

function dueLabel(fav: FavoriteWord): string {
  if (!fav.srs) return '新词';
  if (!fav.srs.interval) return '待复习';
  const left = fav.srs.due - Date.now();
  if (left <= 0) return '已到期';
  return `${Math.ceil(left / DAY_MS)} 天后复习`;
}

function nextGoodIntervalText(fav: FavoriteWord | undefined): string {
  const prev = fav?.srs;
  if (!prev || !prev.interval) return '1 天后';
  const days = Math.max(1, Math.round(prev.interval * (prev.ease || 2.5)));
  return `${days} 天后`;
}

const SPEAK_LABEL: Record<string, string> = { en: '英文', zh: '中文', ja: '日语' };

/**
 * 收藏单词的记忆复习（模仿 Anki）：
 *  - 每个词按 TTS 顺序完整朗读：英语单词 → 日语单词 → 中文释义 → 英语例句 → 中文例句释义
 *  - 只有三个评分：重复（不认识） / 认识 / 简单（点击即取消收藏）
 *  - 手势：向下滑 = 认识；向上滑 = 不认识（重复）
 */
export default function ReviewScreen({ folderId, onBack }: Props) {
  const { favorites, folders, refresh } = useAppState();
  const pb = usePlayback();

  const folderWords = useMemo(
    () => favorites.filter(f => (folderId === null ? !f.folderId : f.folderId === folderId)),
    [favorites, folderId],
  );
  const folderName = folderId === null ? '未分类' : (folders.find(f => f.id === folderId)?.name || '收藏');

  const [queue, setQueue] = useState<FavoriteWord[]>(() => sortQueue(folderWords));
  const [total, setTotal] = useState(() => folderWords.length);
  const [doneCount, setDoneCount] = useState(0);
  const [againCount, setAgainCount] = useState(0);
  const [removedCount, setRemovedCount] = useState(0);
  const [playNonce, setPlayNonce] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [busy, setBusy] = useState(false);

  const current = queue[0];
  const playTokenRef = useRef(0);
  const swipeRef = useRef<{ x: number; y: number } | null>(null);

  // 进入复习先结束旧的循环播放；离开时中止语音
  useEffect(() => {
    pb.stopPlayback();
    return () => { pb.stopSpeech(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 每次切到新词（或点重听）都按设置里的 TTS 顺序完整朗读一次
  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    const token = ++playTokenRef.current;
    setSpeaking(true);
    pb.speakWordOnce(current)
      .catch(() => { /* 单段失败已内部回退/跳过 */ })
      .finally(() => {
        if (!cancelled && playTokenRef.current === token) setSpeaking(false);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playNonce]);

  const handleBack = useCallback(() => {
    pb.stopSpeech();
    onBack();
  }, [pb, onBack]);

  const handleReplay = useCallback(() => {
    if (busy || !current) return;
    setPlayNonce(n => n + 1);
  }, [busy, current]);

  const handleGood = useCallback(async () => {
    const cur = queue[0];
    if (!cur || busy) return;
    setBusy(true);
    pb.stopSpeech();
    try {
      const now = Date.now();
      const prev = cur.srs;
      const ease = prev?.ease ?? 2.5;
      const interval = !prev || !prev.interval ? 1 : Math.max(1, Math.round(prev.interval * ease));
      const srs: ReviewSchedule = {
        reps: (prev?.reps ?? 0) + 1,
        lapses: prev?.lapses ?? 0,
        interval,
        ease,
        due: now + interval * DAY_MS,
        lastReviewedAt: now,
      };
      await storage.updateFavoriteReview(cur.id, srs);
      await refresh();
      setDoneCount(n => n + 1);
      try { navigator.vibrate(25); } catch { /* ignore */ }
      const rest = queue.slice(1);
      setQueue(rest);
      if (rest.length > 0) setPlayNonce(n => n + 1);
    } finally {
      setBusy(false);
    }
  }, [queue, busy, pb, refresh]);

  const handleAgain = useCallback(async () => {
    const cur = queue[0];
    if (!cur || busy) return;
    setBusy(true);
    pb.stopSpeech();
    try {
      const now = Date.now();
      const prev = cur.srs;
      const ease = Math.max(1.3, (prev?.ease ?? 2.5) - 0.2);
      const srs: ReviewSchedule = {
        reps: prev?.reps ?? 0,
        lapses: (prev?.lapses ?? 0) + 1,
        interval: 0,
        ease,
        due: 0,
        lastReviewedAt: now,
      };
      await storage.updateFavoriteReview(cur.id, srs);
      await refresh();
      setAgainCount(c => c + 1);
      try { navigator.vibrate([20, 40, 20]); } catch { /* ignore */ }
      // 像 Anki 的 Again：隔 3 个词再出现（不够 3 个就放末尾）
      const rest = queue.slice(1);
      const insertAt = Math.min(3, rest.length);
      const updated: FavoriteWord = { ...cur, srs };
      setQueue([...rest.slice(0, insertAt), updated, ...rest.slice(insertAt)]);
      setPlayNonce(n => n + 1);
    } finally {
      setBusy(false);
    }
  }, [queue, busy, pb, refresh]);

  const handleEasy = useCallback(async () => {
    const cur = queue[0];
    if (!cur || busy) return;
    setBusy(true);
    pb.stopSpeech();
    try {
      await storage.removeFavorite(cur.id);
      await refresh();
      setDoneCount(n => n + 1);
      setRemovedCount(c => c + 1);
      try { navigator.vibrate([30, 50, 30]); } catch { /* ignore */ }
      const rest = queue.slice(1);
      setQueue(rest);
      if (rest.length > 0) setPlayNonce(n => n + 1);
    } finally {
      setBusy(false);
    }
  }, [queue, busy, pb, refresh]);

  const handleRestart = useCallback(() => {
    pb.stopSpeech();
    const list = sortQueue(folderWords);
    setQueue(list);
    setTotal(list.length);
    setDoneCount(0);
    setAgainCount(0);
    setRemovedCount(0);
    if (list.length > 0) setPlayNonce(n => n + 1);
  }, [folderWords, pb]);

  // 上下滑手势：向下滑 = 认识，向上滑 = 不认识（重复）
  const onTouchStart = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    swipeRef.current = { x: t.clientX, y: t.clientY };
  }, []);
  const onTouchEnd = useCallback((e: React.TouchEvent) => {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start || busy) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dy) < 48 || Math.abs(dy) < Math.abs(dx) * 1.4) return;
    if (dy > 0) void handleGood();
    else void handleAgain();
  }, [busy, handleGood, handleAgain]);

  // 键盘快捷键：1=重复，2=认识，3=简单，Space=重听
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === '1') { e.preventDefault(); void handleAgain(); }
      else if (e.key === '2') { e.preventDefault(); void handleGood(); }
      else if (e.key === '3') { e.preventDefault(); void handleEasy(); }
      else if (e.key === ' ') { e.preventDefault(); handleReplay(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleAgain, handleGood, handleEasy, handleReplay]);

  if (!current) {
    const remaining = folderWords.length;
    return (
      <div className="screen review-screen">
        <div className="topbar-dark">
          <button className="back-btn-light" onClick={handleBack}>←</button>
          <div className="topbar-title" style={{ flex: 1, marginLeft: 10 }}>
            <div className="topbar-name-light">记忆复习 · {folderName}</div>
            <div className="topbar-sub-dark">本轮结束</div>
          </div>
        </div>
        <div className="review-done">
          <div className="review-done-icon">🎉</div>
          <div className="review-done-title">本轮复习完成</div>
          <div className="review-done-desc">
            复习 {doneCount} 词 · 重复 {againCount} 次
            {removedCount > 0 ? ` · 简单取消收藏 ${removedCount} 词` : ''}
          </div>
          {remaining > 0 && (
            <button className="review-done-btn secondary" onClick={handleRestart}>
              再复习一轮（{remaining} 词）
            </button>
          )}
          <button className="review-done-btn" onClick={handleBack}>返回收藏</button>
        </div>
      </div>
    );
  }

  const ex = current.examples && current.examples.length > 0 ? current.examples[0] : null;
  const speakLabel = SPEAK_LABEL[pb.speakingType] || '准备中';

  return (
    <div className="screen review-screen">
      <div className="topbar-dark">
        <button className="back-btn-light" onClick={handleBack}>←</button>
        <div className="topbar-title" style={{ flex: 1, marginLeft: 10 }}>
          <div className="topbar-name-light">记忆复习 · {folderName}</div>
          <div className="topbar-sub-dark">
            完成 {doneCount}/{total} · 重复 {againCount} 次{removedCount > 0 ? ` · 已取消收藏 ${removedCount}` : ''}
          </div>
        </div>
      </div>

      <div className="review-progress">
        <div className="review-progress-fill" style={{ width: total > 0 ? `${Math.min(100, (doneCount / total) * 100)}%` : '0%' }} />
      </div>

      <div className="review-body">
        <div
          className="review-card"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          <div className="review-card-top">
            <span className="review-source">{current.bookName} · {current.unitName}</span>
            <span className={`review-due-tag ${current.srs && current.srs.due && current.srs.due <= Date.now() ? 'due' : ''}`}>
              {dueLabel(current)}
            </span>
          </div>
          <div className="review-word-line">
            {current.phonetic && <span className="review-phonetic">/{current.phonetic}/</span>}
            <span className="review-word">{current.word}</span>
          </div>
          {current.ja && (
            <div className="review-ja-row">
              <span className="review-ja-tag">日</span>
              <span className="review-ja-word">{current.ja}</span>
              {current.jaKana && <span className="review-ja-kana">{current.jaKana}</span>}
            </div>
          )}
          <div className="review-meaning">
            {current.meaning}
            {current.pos && <span className="review-pos">【{current.pos}】</span>}
          </div>
          {ex && (
            <div className="review-example">
              <div className="review-example-en">{ex.en}</div>
              {ex.zh && <div className="review-example-zh">{ex.zh}</div>}
            </div>
          )}
          <button className="review-replay-btn" onClick={handleReplay} disabled={busy}>
            {speaking ? `🔊 朗读中（${speakLabel}）· 点击重听` : '🔁 重听（英 → 日 → 中 → 例句）'}
          </button>
        </div>

        <div className="review-hint">向下滑 = 认识 · 向上滑 = 不认识（重复）</div>

        <div className="review-grade-row">
          <button className="grade-btn grade-again" onClick={handleAgain} disabled={busy} title="不认识，稍后再出现（快捷键 1 / 上滑）">
            <span className="grade-main">重复</span>
            <span className="grade-sub">不认识</span>
          </button>
          <button className="grade-btn grade-good" onClick={handleGood} disabled={busy} title="认识（快捷键 2 / 下滑）">
            <span className="grade-main">认识</span>
            <span className="grade-sub">{nextGoodIntervalText(current)}</span>
          </button>
          <button className="grade-btn grade-easy" onClick={handleEasy} disabled={busy} title="简单，取消收藏（快捷键 3）">
            <span className="grade-main">简单</span>
            <span className="grade-sub">取消收藏</span>
          </button>
        </div>
      </div>
    </div>
  );
}
