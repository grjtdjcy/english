import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Word, Book, Unit } from '../models';
import { useAppState } from '../AppContext';
import { usePlayback } from '../PlaybackContext';
import * as storage from '../db';

interface Props {
  book: Book;
  unit: Unit;
  wordList?: Word[];
  isFavoriteMode?: boolean;
  startIndex?: number;
  onBack: () => void;
}

/** 英文例句中高亮目标词（忽略大小写，兼容简单词形变化） */
function highlightEn(text: string, word: string): React.ReactNode {
  if (!text) return text;
  const lw = (word || '').trim().toLowerCase();
  if (!lw) return text;
  const lower = text.toLowerCase();
  const candidates = [lw];
  if (lw.endsWith('e') && lw.length > 3) candidates.push(lw.slice(0, -1));
  if (lw.endsWith('y') && lw.length > 3) candidates.push(lw.slice(0, -1) + 'i');
  for (const c of candidates) {
    const idx = lower.indexOf(c);
    if (idx >= 0) {
      return (
        <>
          {text.slice(0, idx)}
          <span className="example-hl">{text.slice(idx, idx + c.length)}</span>
          {text.slice(idx + c.length)}
        </>
      );
    }
  }
  return text;
}

export default function ListeningScreen({ book, unit, wordList, isFavoriteMode, startIndex, onBack }: Props) {
  const words = wordList || unit.words;
  const { settings, refresh, favorites } = useAppState();
  const pb = usePlayback();

  const currentName = isFavoriteMode ? '收藏列表' : unit.name;
  // 只有「正在播放的会话确实是当前这份词单」才算恢复，否则必须重新 startPlayback。
  const isResuming = pb.hasSession
    && pb.unitName === currentName
    && pb.bookId === book.id
    && pb.unitId === unit.id
    && pb.totalWords === words.length
    // 收藏列表共用同一 unitId：用户点了具体某词时，位置不一致就必须重新开始，而不是沿用旧会话
    && (startIndex === undefined || startIndex === pb.currentIndex);
  const hasStarted = useRef(false);
  // 当前显示的例句序号（0=第一句，1=第二句）
  const [activeExample, setActiveExample] = useState(0);
  // 是否显示音标；一键开关
  const [showPhonetic, setShowPhonetic] = useState(true);
  // 注释弹窗状态：绑定「打开弹窗时的那张卡片」
  const [noteTarget, setNoteTarget] = useState<Word | null>(null);
  const [noteText, setNoteText] = useState('');
  const [noteExists, setNoteExists] = useState(false);
  const [noteTargetExists, setNoteTargetExists] = useState(false);
  const [noteSaving, setNoteSaving] = useState(false);
  // 标记按词单持久化（词单 = 词书+单元，收藏列表单独一份）
  const MARK_STORAGE_PREFIX = 'en-walkman-mark:';
  const markKey = `${isFavoriteMode ? 'fav' : 'unit'}:${book.id}:${unit.id}`;
  const [markedIndex, setMarkedIndex] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem(MARK_STORAGE_PREFIX + markKey);
      if (!raw) return null;
      const m = JSON.parse(raw) as { word?: string };
      if (!m.word) return null;
      const idx = words.findIndex(w => w.word === m.word);
      return idx >= 0 ? idx : null;
    } catch {
      return null;
    }
  });

  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const ci = pb.currentIndex;
  const cur = pb.currentWord || words[0];

  // 注释身份：收藏模式下词条自带原始 bookId/unitId，普通模式用当前词书/单元
  const noteIdentity = useCallback((w: Word) => {
    const fw = w as Word & { bookId?: string; unitId?: string };
    return { bookId: fw.bookId || book.id, unitId: fw.unitId || unit.id };
  }, [book.id, unit.id]);
  const noteKey = cur ? `${noteIdentity(cur).bookId}\u0000${noteIdentity(cur).unitId}\u0000${cur.word}` : '';

  // 切词时刷新「是否有注释」标记；弹窗不关，它绑定的是打开时的那张卡片
  useEffect(() => {
    if (!cur) return;
    let cancelled = false;
    const { bookId, unitId } = noteIdentity(cur);
    storage.getNote(cur.word, bookId, unitId)
      .then(n => { if (!cancelled) setNoteExists(!!n); })
      .catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteKey, noteIdentity]);

  const openNote = useCallback(async (w: Word) => {
    // 写注释时先暂停播放，否则音频会继续念下一个词，容易串词
    if (pb.isPlaying) pb.togglePlayPause();
    const { bookId, unitId } = noteIdentity(w);
    setNoteTarget(w);
    setNoteText('');
    setNoteTargetExists(false);
    try {
      const n = await storage.getNote(w.word, bookId, unitId);
      setNoteText(n?.content ?? '');
      setNoteTargetExists(!!n);
    } catch {
      // 读取失败按「没有注释」处理
    }
  }, [noteIdentity, pb.isPlaying, pb.togglePlayPause]);

  const handleSaveNote = useCallback(async () => {
    const target = noteTarget;
    if (noteSaving || !target) return;
    setNoteSaving(true);
    try {
      const { bookId, unitId } = noteIdentity(target);
      const n = await storage.saveNote(target.word, target.phonetic, bookId, unitId, noteText);
      setNoteTargetExists(!!n);
      setNoteTarget(null);
      if (cur && target.word === cur.word) setNoteExists(!!n);
      try { navigator.vibrate(30); } catch { /* ignore */ }
    } finally {
      setNoteSaving(false);
    }
  }, [cur, noteTarget, noteText, noteSaving, noteIdentity]);

  const handleDeleteNote = useCallback(async () => {
    const target = noteTarget;
    if (!target) return;
    const { bookId, unitId } = noteIdentity(target);
    const existing = await storage.getNote(target.word, bookId, unitId);
    if (existing) await storage.deleteNote(existing);
    setNoteTargetExists(false);
    setNoteText('');
    setNoteTarget(null);
    if (cur && target.word === cur.word) setNoteExists(false);
    try { navigator.vibrate([20, 40, 20]); } catch { /* ignore */ }
  }, [cur, noteTarget, noteIdentity]);

  useEffect(() => {
    if (!isResuming && !hasStarted.current) {
      hasStarted.current = true;
      pb.startPlayback(words, currentName, startIndex ?? 0, book.id, unit.id, book.level);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 切词时瞬间滚动列表，使当前词行始终处于可视区域垂直正中间（仅播放态生效）
  useEffect(() => {
    if (!pb.isPlaying) return;
    const list = listRef.current;
    const row = rowRefs.current[ci];
    if (!list || !row) return;
    const listRect = list.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const topInContent = list.scrollTop + (rowRect.top - listRect.top);
    const target = topInContent - (list.clientHeight / 2 - rowRect.height / 2);
    const max = list.scrollHeight - list.clientHeight;
    list.scrollTop = Math.max(0, Math.min(target, max));
  }, [ci, pb.isPlaying]);

  const handleWordPress = useCallback((idx: number) => {
    if (pb.isPlaying) {
      pb.startPlayback(words, currentName, idx, book.id, unit.id, book.level);
    } else {
      pb.selectWord(idx);
    }
  }, [words, pb, currentName, book.id, unit.id]);

  // 把标记写入/清除本地存储
  const persistMark = useCallback((idx: number | null) => {
    try {
      const key = MARK_STORAGE_PREFIX + markKey;
      const w = idx === null ? null : words[idx];
      if (!w) {
        localStorage.removeItem(key);
        return;
      }
      localStorage.setItem(key, JSON.stringify({ word: w.word }));
    } catch { /* ignore */ }
  }, [markKey, words]);

  const handleMark = useCallback(() => {
    if (markedIndex === null) {
      setMarkedIndex(ci);
      persistMark(ci);
      try { navigator.vibrate(30); } catch { /* ignore */ }
    } else if (markedIndex === ci) {
      setMarkedIndex(null);
      persistMark(null);
      try { navigator.vibrate([20, 40, 20]); } catch { /* ignore */ }
    } else {
      const target = markedIndex;
      setMarkedIndex(null);
      persistMark(null);
      handleWordPress(target);
      try { navigator.vibrate([30, 50, 30]); } catch { /* ignore */ }
    }
  }, [markedIndex, ci, handleWordPress, persistMark]);

  const clearMark = useCallback(() => {
    setMarkedIndex(null);
    persistMark(null);
    try { navigator.vibrate([20, 40, 20]); } catch { /* ignore */ }
  }, [persistMark]);

  // 上下滑动手势翻词（仅在设置开启时生效）
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const onSwipeStart = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    swipeStartRef.current = { x: t.clientX, y: t.clientY };
  }, []);
  const onSwipeEnd = useCallback((e: React.TouchEvent) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dy) < 40 || Math.abs(dy) < Math.abs(dx) * 1.5) return;
    if (dy < 0) {
      handleWordPress((ci + 1) % words.length);
    } else {
      handleWordPress((ci - 1 + words.length) % words.length);
    }
  }, [ci, words.length, handleWordPress]);

  const handleToggleFavorite = useCallback(async (word: any) => {
    if (isFavoriteMode) {
      const f = favorites.find(fv => fv.word === word.word);
      if (f) {
        await storage.removeFavorite(f.id);
        try { navigator.vibrate([30, 50, 30]); } catch { /* ignore */ }
      } else {
        await storage.addFavorite(word.word, word.phonetic || '', word.meaning, word.pos, word.bookId || book.id, word.bookName || book.name, word.unitId || unit.id, word.unitName || unit.name);
        try { navigator.vibrate(100); } catch { /* ignore */ }
      }
      refresh();
      return;
    }
    const already = favorites.some(f => f.word === word.word && f.bookId === book.id && f.unitId === unit.id);
    if (already) {
      const f = favorites.find(fv => fv.word === word.word && fv.bookId === book.id && fv.unitId === unit.id);
      if (f) { await storage.removeFavorite(f.id); try { navigator.vibrate([30, 50, 30]); } catch { /* ignore */ } }
    } else {
      await storage.addFavorite(word.word, word.phonetic || '', word.meaning, word.pos, book.id, book.name, unit.id, unit.name);
      try { navigator.vibrate(100); } catch { /* ignore */ }
    }
    refresh();
  }, [favorites, book, unit, refresh, isFavoriteMode]);

  // 键盘快捷键：←/→ 切换前后词，Space 播放/暂停，Shift 一键收藏/取消收藏当前词
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleWordPress((ci - 1 + words.length) % words.length);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleWordPress((ci + 1) % words.length);
      } else if (e.key === ' ') {
        e.preventDefault();
        const ae = document.activeElement as HTMLElement | null;
        if (ae && ae.tagName === 'BUTTON') ae.blur();
        pb.togglePlayPause();
      } else if (e.key === 'Shift') {
        if (e.repeat || words.length === 0) return;
        e.preventDefault();
        handleToggleFavorite(cur);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ci, words.length, handleWordPress, pb, handleToggleFavorite, cur]);

  const isWordFavorited = useCallback((word: Word): boolean => {
    if (isFavoriteMode) {
      return favorites.some(f => f.word === word.word);
    }
    return favorites.some(f => f.word === word.word && f.bookId === book.id && f.unitId === unit.id);
  }, [favorites, book.id, unit.id, isFavoriteMode]);

  const EN_REPEAT_CYCLE = [1, 2, 3, 5];
  const CN_REPEAT_CYCLE = [0, 1, 2, 3, 5];
  const cycleEnRepeat = useCallback(async () => {
    const idx = EN_REPEAT_CYCLE.indexOf(settings.enRepeatCount);
    const next = EN_REPEAT_CYCLE[(idx + 1) % EN_REPEAT_CYCLE.length];
    await storage.saveSettings({ ...settings, enRepeatCount: next });
    refresh();
    try { navigator.vibrate(15); } catch { /* ignore */ }
  }, [settings, refresh]);
  const cycleCnRepeat = useCallback(async () => {
    const idx = CN_REPEAT_CYCLE.indexOf(settings.cnRepeatCount);
    const next = CN_REPEAT_CYCLE[(idx + 1) % CN_REPEAT_CYCLE.length];
    await storage.saveSettings({ ...settings, cnRepeatCount: next });
    refresh();
    try { navigator.vibrate(15); } catch { /* ignore */ }
  }, [settings, refresh]);
  const JA_REPEAT_CYCLE = [0, 1, 2, 3];
  const cycleJaRepeat = useCallback(async () => {
    const idx = JA_REPEAT_CYCLE.indexOf(settings.jaRepeatCount);
    const next = JA_REPEAT_CYCLE[(idx + 1) % JA_REPEAT_CYCLE.length];
    await storage.saveSettings({ ...settings, jaRepeatCount: next });
    refresh();
    try { navigator.vibrate(15); } catch { /* ignore */ }
  }, [settings, refresh]);

  const EN_RATES = [0.5, 0.75, 1.0, 1.25, 1.5];
  const CN_RATES = [0.75, 1.0, 1.25, 1.5, 2.0];
  const JA_RATES = [0.75, 1.0, 1.25, 1.5, 2.0];
  const cycleEnRate = useCallback(async () => {
    const idx = EN_RATES.indexOf(settings.enRate);
    const next = EN_RATES[(idx + 1) % EN_RATES.length];
    await storage.saveSettings({ ...settings, enRate: next });
    refresh();
    try { navigator.vibrate(10); } catch { /* ignore */ }
  }, [settings, refresh]);
  const cycleCnRate = useCallback(async () => {
    const idx = CN_RATES.indexOf(settings.cnRate);
    const next = CN_RATES[(idx + 1) % CN_RATES.length];
    await storage.saveSettings({ ...settings, cnRate: next });
    refresh();
    try { navigator.vibrate(10); } catch { /* ignore */ }
  }, [settings, refresh]);
  const cycleJaRate = useCallback(async () => {
    const idx = JA_RATES.indexOf(settings.jaRate);
    const next = JA_RATES[(idx + 1) % JA_RATES.length];
    await storage.saveSettings({ ...settings, jaRate: next });
    refresh();
    try { navigator.vibrate(10); } catch { /* ignore */ }
  }, [settings, refresh]);

  const selectExample = useCallback(async (idx: number) => {
    if (settings.showExamples && activeExample === idx) {
      await storage.saveSettings({ ...settings, showExamples: false });
      refresh();
    } else {
      if (activeExample !== idx) setActiveExample(idx);
      if (!settings.showExamples) {
        await storage.saveSettings({ ...settings, showExamples: true });
        refresh();
      }
    }
  }, [settings, refresh, activeExample]);

  if (words.length === 0) {
    return (
      <div className="screen" style={{ background: '#1A1A2E', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
        <div style={{ textAlign: 'center', color: '#888' }}>
          <p style={{ fontSize: 18, marginBottom: 16 }}>暂无单词</p>
          <button className="btn" onClick={onBack}>返回</button>
        </div>
      </div>
    );
  }

  const exampleBtnStyle: React.CSSProperties = {
    padding: '4px 12px',
    fontSize: 12,
    lineHeight: 1,
    color: 'var(--lp-ex-btn)',
    background: 'none',
    border: '1px solid var(--lp-ex-btn-border)',
    borderRadius: 12,
    cursor: 'pointer',
    outline: 'none',
  };

  return (
    <div className="screen listening-screen">
      <div className="topbar-dark">
        <button className="back-btn-light" onClick={onBack}>←</button>
        <div className="topbar-title" style={{ flex: 1, marginLeft: 10 }}>
          <div className="topbar-name-light" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {currentName}
          </div>
          <div className="topbar-sub-dark">{words.length} 个单词 · 循环播放</div>
        </div>
      </div>

      <div
        className="now-section"
        onTouchStart={settings.swipeNav ? onSwipeStart : undefined}
        onTouchEnd={settings.swipeNav ? onSwipeEnd : undefined}
      >
        <div className="chip-row">
          <button className="chip jp-repeat" onClick={cycleEnRepeat} title="点击切换英文单词朗读次数">英×{settings.enRepeatCount}</button>
          {cur.ja && (
            <button className="chip ja-repeat" onClick={cycleJaRepeat} title="点击切换日语单词朗读次数">日×{settings.jaRepeatCount}</button>
          )}
          <button className="chip cn-repeat" onClick={cycleCnRepeat} title="点击切换中文释义朗读次数">中×{settings.cnRepeatCount}</button>
          <button className="chip jp-rate" onClick={cycleEnRate} title="英文语速">EN{settings.enRate}×</button>
          <button className="chip cn-rate" onClick={cycleCnRate} title="中文语速">CN{settings.cnRate}×</button>
          {cur.ja && (
            <button className="chip ja-rate" onClick={cycleJaRate} title="日语语速">JA{settings.jaRate}×</button>
          )}
          <button className={`chip furigana ${showPhonetic ? 'on' : 'off'}`} onClick={() => setShowPhonetic(v => !v)} title="隐藏/显示音标与假名">音标</button>
          <span className="chip progress">{ci + 1}/{words.length}</span>
        </div>
        <div className="now-card">
          {words.length > 0 && (
            <div className="mark-row">
              <button
                className={`mark-btn ${markedIndex === null ? '' : markedIndex === ci ? 'marked' : 'return'}`}
                onClick={(e) => { e.stopPropagation(); handleMark(); }}
                title={markedIndex === null ? '标记当前词' : markedIndex === ci ? '取消标记' : '返回标记的词'}
              >
                {markedIndex === null ? '☆ 标记' : markedIndex === ci ? '★ 已标记' : '↩ 返回标记'}
              </button>
              {markedIndex !== null && markedIndex !== ci && (
                <button
                  className="mark-clear-btn"
                  onClick={(e) => { e.stopPropagation(); clearMark(); }}
                  title="取消标记（不跳回）"
                >
                  ✕
                </button>
              )}
            </div>
          )}
          <div className="now-word-line">
            {showPhonetic && cur.phonetic && (
              <><span className="now-phonetic-text">/{cur.phonetic}/</span><span className="now-word-sep">|</span></>
            )}
            <span className="now-kanji-inline">{cur.word}</span>
          </div>
          {cur.ja && (
            <div className="now-ja-row">
              <span className="now-ja-tag">日</span>
              <span className="now-ja-word">{cur.ja}</span>
              {cur.jaKana && <span className="now-ja-kana">{cur.jaKana}</span>}
            </div>
          )}
          <div className="now-meaning-row">
            <span className="now-meaning">{cur.meaning}</span>
            {cur.pos && <span className="now-pos">【{cur.pos}】</span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', marginTop: 8, gap: 8 }}>
            {cur.examples && cur.examples.length > 0 && (
              <>
                <button
                  style={exampleBtnStyle}
                  onClick={(e) => { e.stopPropagation(); selectExample(0); }}
                >
                  {settings.showExamples && activeExample === 0 ? '例句 ▾' : '例句 ▸'}
                </button>
                {cur.examples.length > 1 && (
                  <button
                    style={exampleBtnStyle}
                    onClick={(e) => { e.stopPropagation(); selectExample(1); }}
                  >
                    {settings.showExamples && activeExample === 1 ? '例句2 ▾' : '例句2 ▸'}
                  </button>
                )}
              </>
            )}
            <button
              className={`player-note-btn ${noteExists ? 'has-note' : ''}`}
              style={{ marginLeft: 'auto' }}
              onClick={(e) => { e.stopPropagation(); openNote(cur); }}
              title={noteExists ? '查看/编辑注释' : (cur.notes && cur.notes.length > 0 ? '查看词书注释 / 添加笔记' : '添加注释')}
            >
              注释{noteExists ? ' ●' : ''}
            </button>
            <button
              className={`fav-toggle-btn player-fav ${isWordFavorited(cur) ? 'favd' : ''}`}
              style={{ margin: 0 }}
              onClick={(e) => { e.stopPropagation(); handleToggleFavorite(cur); }}
            >
              {isWordFavorited(cur) ? '♥ 已收藏' : '♡ 收藏'}
            </button>
          </div>
          {settings.showExamples && cur.examples && cur.examples.length > 0 && (() => {
            const idx = Math.min(activeExample, cur.examples!.length - 1);
            const ex = cur.examples![idx];
            return (
              <div style={{ marginTop: 8, padding: '8px 10px', background: 'var(--lp-ex-bg)', borderRadius: 10, userSelect: 'text', WebkitUserSelect: 'text' }}>
                <div style={{ padding: '6px 0' }}>
                  <div className="now-ex-en">
                    {highlightEn(ex.en, cur.word)}
                  </div>
                  <div style={{ fontSize: 14, lineHeight: 1.5, color: 'var(--lp-ex-zh)', marginTop: 4 }}>{ex.zh}</div>
                </div>
              </div>
            );
          })()}
        </div>
        <div className="controls">
          <button className="ctrl-btn" onClick={() => handleWordPress((ci - 1 + words.length) % words.length)}>⏮</button>
          <button className={`play-btn ${pb.isPlaying ? 'playing' : ''}`} onClick={pb.togglePlayPause}>
            {pb.isPlaying ? '⏸' : '▶'}
          </button>
          <button className="ctrl-btn" onClick={() => handleWordPress((ci + 1) % words.length)}>⏭</button>
        </div>
      </div>

      <div className="word-list-scroll" ref={listRef}>
        {words.map((word, i) => {
          const isCurrent = i === ci;
          const fav = isWordFavorited(word);
          return (
            <div
              key={i}
              ref={(el) => { rowRefs.current[i] = el; }}
              className={`word-row ${isCurrent ? 'word-row-current' : ''}`}
              onClick={() => handleWordPress(i)}
            >
              <span className={`word-idx ${isCurrent ? 'text-hl' : ''}`}>{i + 1}</span>
              <div className="word-body">
                <div className="word-row-inner">
                  <span className={`word-text ${isCurrent ? 'text-hl' : ''}`}>{word.word}</span>
                  {word.phonetic && <span className="word-phonetic-hint">/{word.phonetic}/</span>}
                  {word.ja && <span className="word-ja-hint">{word.ja}</span>}
                  {isCurrent && <span className="now-tag">当前</span>}
                  {fav && <span className="fav-star">★</span>}
                </div>
              </div>
              <button
                className={`fav-toggle-btn inline-fav ${fav ? 'favd' : ''}`}
                onClick={(e) => { e.stopPropagation(); handleToggleFavorite(word); }}
              >
                {fav ? '♥' : '♡'}
              </button>
            </div>
          );
        })}
      </div>

      {/* 注释弹窗：查看 / 编辑打开时那张卡片的笔记 */}
      {noteTarget && (
        <div className="modal-overlay" onClick={() => setNoteTarget(null)}>
          <div className="modal-box note-modal-box" onClick={e => e.stopPropagation()}>
            <h3 className="modal-title">注释 · {noteTarget.word}</h3>
            {noteTarget.notes && noteTarget.notes.length > 0 && (
              <div className="note-auto">
                <div className="note-auto-title">词书注释</div>
                {noteTarget.notes.map((line, i) => (
                  <div key={i} className="note-auto-line">{line}</div>
                ))}
              </div>
            )}
            <textarea
              className="modal-input note-textarea"
              placeholder={noteTarget.notes && noteTarget.notes.length > 0 ? '写下你自己的笔记、易错提醒…' : '写下你的笔记、搭配、易错提醒…'}
              value={noteText}
              onChange={e => setNoteText(e.target.value)}
            />
            <div className="modal-btns">
              {noteTargetExists && (
                <button className="btn-cancel" style={{ marginRight: 'auto' }} onClick={handleDeleteNote}>删除</button>
              )}
              <button className="btn-cancel" onClick={() => setNoteTarget(null)}>取消</button>
              <button className="btn-confirm" onClick={handleSaveNote} disabled={noteSaving}>
                {noteSaving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
