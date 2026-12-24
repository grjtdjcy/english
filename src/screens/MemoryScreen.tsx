import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Book, SrsCard, SrsGrade, SrsSettings, Word } from '../models';
import { useAppState } from '../AppContext';
import { usePlayback } from '../PlaybackContext';
import * as storage from '../db';
import { BUILT_IN_BOOKS } from '../wordlists';
import {
  cardKey, newCard, cardFromLegacy, gradeCard, previewIntervals, isDueToday,
  logicalDayKey, countToday, forecastDue, DAY_MS, DEFAULT_SRS_SETTINGS,
} from '../srs/engine';

type PageState =
  | { id: 'home' }
  | { id: 'session'; title: string; words: Word[]; bookId: string; bookName: string; unitId: string; unitName: string }
  | { id: 'stats' };

interface Props {
  onImmersiveChange?: (immersive: boolean) => void;
}

const SPEAK_LABEL: Record<string, string> = { en: '英文', zh: '中文', ja: '日语' };

/** 把收藏单词（含旧版 srs）转成复习用的 Word 列表，同时返回卡片表 */
function favToWord(f: any): Word {
  return { word: f.word, phonetic: f.phonetic, meaning: f.meaning, pos: f.pos, examples: f.examples, notes: f.notes, ja: f.ja, jaKana: f.jaKana };
}

export default function MemoryScreen({ onImmersiveChange }: Props) {
  const { favorites, folders, refresh } = useAppState();
  const pb = usePlayback();
  const [page, setPage] = useState<PageState>({ id: 'home' });
  const [cards, setCards] = useState<Record<string, SrsCard>>({});
  const [logs, setLogs] = useState<import('../models').SrsLog[]>([]);
  const [srsSettings, setSrsSettings] = useState<SrsSettings>(DEFAULT_SRS_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [expandedBook, setExpandedBook] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const reload = useCallback(async () => {
    const all = storage.getAllSrsCards();
    setCards(Object.fromEntries(all.map(c => [c.key, c])));
    setLogs(storage.getSrsLogs().slice());
    setSrsSettings(storage.getSrsSettings());
    setLoaded(true);
  }, []);

  useEffect(() => { void reload(); }, [reload]);
  // 每分钟刷新一次到期状态（分钟级学习步骤）
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(t);
  }, []);

  // 收藏单词旧版 srs 迁移为卡片（只做一次，迁移后写回卡片表）
  useEffect(() => {
    if (!loaded) return;
    let changed = false;
    const existing = { ...cards };
    const today = logicalDayKey();
    for (const c of Object.values(existing)) {
      if (c.buried && c.buriedDay !== today) { c.buried = false; changed = true; }
    }
    for (const f of favorites) {
      const key = cardKey(f.word);
      if (existing[key]) continue;
      if (f.srs && f.srs.reps + f.srs.lapses > 0) {
        existing[key] = cardFromLegacy(f.srs, favToWord(f), f.bookId, f.bookName, f.unitId, f.unitName);
        changed = true;
      }
    }
    if (changed) {
      (async () => {
        for (const c of Object.values(existing)) {
          if (JSON.stringify(c) !== JSON.stringify(cards[c.key])) await storage.saveSrsCard(c);
        }
        await reload();
      })();
    }
  }, [loaded, favorites, cards, reload]);

  useEffect(() => { onImmersiveChange?.(page.id === 'session'); }, [page.id, onImmersiveChange]);

  const today = logicalDayKey(now);
  const todayCounts = useMemo(() => countToday(logs, now), [logs, now]);

  // 收藏范围列表
  const favScopes = useMemo(() => {
    const out: { id: string; name: string; words: any[] }[] = [];
    const uncat = favorites.filter(f => !f.folderId);
    if (uncat.length) out.push({ id: '__fav_none', name: '未分类', words: uncat });
    for (const fd of folders) {
      const ws = favorites.filter(f => f.folderId === fd.id);
      if (ws.length) out.push({ id: '__fav_' + fd.id, name: fd.name, words: ws });
    }
    if (out.length === 0) out.push({ id: '__fav_all', name: '全部收藏', words: [] });
    return out;
  }, [favorites, folders]);

  /** 为一个范围构造复习词表：给定候选词与来源信息，按 Anki 队列规则排好序（到期复习 → 学习 → 新卡） */
  const buildQueue = useCallback((words: Word[], bookId: string, bookName: string, unitId: string, unitName: string): Word[] => {
    const due: { w: Word; rank: number; key: string }[] = [];
    const conf = countToday(logs, now);
    let newLeft = Math.max(0, srsSettings.newPerDay - conf.newCount);
    const revLeft = Math.max(0, srsSettings.maxReviews - conf.reviewCount);
    let revUsed = 0;
    const seen = new Set<string>();
    for (const w of words) {
      const key = cardKey(w.word);
      if (seen.has(key)) continue;
      seen.add(key);
      let c = cards[key];
      if (!c) {
        // 没见过的新词：只有范围是词书/收藏时才能作为“新词”进入队列
        if (newLeft > 0) { newLeft--; due.push({ w, rank: 3, key }); }
        continue;
      }
      if (c.suspended || c.buried) continue;
      // 新词：按 Anki 规则进入学习步骤
      if (c.state === 'new') {
        if (newLeft > 0) { newLeft--; due.push({ w, rank: 2, key }); }
      } else if (c.state === 'learning' || c.state === 'relearning') {
        if (c.due <= now + 60 * 1000) due.push({ w, rank: 1, key });
      } else {
        if (c.due <= now && revUsed < revLeft) { revUsed++; due.push({ w, rank: 0, key }); }
      }
    }
    due.sort((a, b) => a.rank - b.rank || ((cards[a.key]?.due ?? 0) - (cards[b.key]?.due ?? 0)));
    return due.map(x => x.w);
  }, [cards, now, logs, srsSettings]);

  const openSession = useCallback((title: string, words: Word[], bookId: string, bookName: string, unitId: string, unitName: string) => {
    const queue = buildQueue(words, bookId, bookName, unitId, unitName);
    if (queue.length === 0) {
      window.alert('今天该范围的复习都完成了（或没有到期的新词）\n可在设置里调高每日新卡/复习上限，或明天再来。');
      return;
    }
    setPage({ id: 'session', title, words: queue, bookId, bookName, unitId, unitName });
  }, [buildQueue]);

  // ── 复习会话 ──
  const [queue, setQueue] = useState<Word[]>([]);
  const sessionRef = React.useRef<{ bookId: string; bookName: string; unitId: string; unitName: string } | null>(null);
  useEffect(() => {
    if (page.id !== 'session') return;
    setQueue(page.words);
    sessionRef.current = { bookId: page.bookId, bookName: page.bookName, unitId: page.unitId, unitName: page.unitName };
    pb.stopPlayback();
    return () => { pb.stopSpeech(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id === 'session' ? page.title + page.words.length : 'x']);

  const [revealed, setRevealed] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [doneCount, setDoneCount] = useState(0);
  const [againCount, setAgainCount] = useState(0);
  const [easyCount, setEasyCount] = useState(0);
  const [started, setStarted] = useState(false);
  const [playNonce, setPlayNonce] = useState(0);
  const [undo, setUndo] = useState<{ card: SrsCard | null; favSnapshot: any | null; word: string } | null>(null);
  const [showAnswerText, setShowAnswerText] = useState(false);
  const playTokenRef = useRef(0);
  const swipeRef = useRef<{ x: number; y: number } | null>(null);
  const swipeDeltaRef = useRef(0);
  const [swipeDelta, setSwipeDelta] = useState(0);

  const current = queue[0];

  // 开始会话时朗读题目面：只读英文单词（有日语则读日语），不读释义，避免泄题
  const speakPrompt = useCallback(async (w: Word) => {
    const token = ++playTokenRef.current;
    setSpeaking(true);
    try {
      await pb.speakPromptOnce(w);
    } catch { /* ignore */ } finally {
      if (playTokenRef.current === token) setSpeaking(false);
    }
  }, [pb]);

  // 进入某词：回到未揭示状态并朗读题干
  useEffect(() => {
    if (!current || page.id !== 'session') return;
    setRevealed(false);
    setShowAnswerText(false);
    setStarted(true);
    void speakPrompt(current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.word, current?.meaning, playNonce, page.id]);

  const card = current ? cards[cardKey(current.word)] || newCard(current, '', '', '', '') : null;
  const labels = card ? previewIntervals(card, srsSettings) : { again: '', good: '', easy: '' };

  const handleReveal = useCallback(() => {
    if (!current || revealed) return;
    setRevealed(true);
    setShowAnswerText(true);
    // 揭示后按设置完整朗读：英→日→中→例句英→例句中
    void (async () => {
      const token = ++playTokenRef.current;
      setSpeaking(true);
      try { await pb.speakWordOnce(current); } catch { /* ignore */ } finally { if (playTokenRef.current === token) setSpeaking(false); }
    })();
  }, [current, revealed, pb]);

  const handleReplay = useCallback(() => {
    if (!current || busy) return;
    if (!revealed) void speakPrompt(current);
    else setPlayNonce(n => n + 1);
  }, [current, busy, revealed, speakPrompt]);

  const applyGrade = useCallback(async (grade: SrsGrade) => {
    const cur = queue[0];
    if (!cur || busy || !revealed) return;
    setBusy(true);
    try {
      const key = cardKey(cur.word);
      const sess = sessionRef.current || { bookId: '', bookName: '', unitId: '', unitName: '' };
      const existing = cards[key];
      const base = existing || newCard(cur, sess.bookId, sess.bookName, sess.unitId, sess.unitName, now);
      const outcome = gradeCard(base, grade, Date.now(), srsSettings);
      // 简单=取消收藏：保留卡片与进度，收藏条目移除（可在撤销条恢复）
      let favSnapshot: any = null;
      if (grade === 'easy' && srsSettings.easyUnfavorite) {
        const hit = favorites.find(f => f.word === cur.word);
        if (hit) {
          favSnapshot = { ...hit };
          await storage.removeFavorite(hit.id);
        }
      }
      await storage.saveSrsCard(outcome.card);
      await storage.appendSrsLog(outcome.log);
      await reload();
      await refresh();
      if (grade === 'easy' && srsSettings.easyUnfavorite && favSnapshot) {
        setUndo({ card: existing || null, favSnapshot, word: cur.word });
      }
      setDoneCount(n => n + 1);
      if (grade === 'again') setAgainCount(n => n + 1);
      if (grade === 'easy') setEasyCount(n => n + 1);
      try { navigator.vibrate(grade === 'again' ? [20, 40, 20] : 25); } catch { /* ignore */ }
      pb.stopSpeech();
      const rest = queue.slice(1);
      if (grade === 'again') {
        // 忘记：本轮内隔 3 个词后再次出现，直到今天记住（Anki Again 的简化）
        const insertAt = Math.min(3, rest.length);
        const again = [...rest.slice(0, insertAt), cur, ...rest.slice(insertAt)];
        setQueue(again);
        setPlayNonce(n => n + 1);
      } else {
        setQueue(rest);
        if (rest.length > 0) setPlayNonce(n => n + 1);
      }
    } finally {
      setBusy(false);
    }
  }, [queue, busy, revealed, cards, srsSettings, now, favorites, reload, refresh, pb]);

  const handleUndo = useCallback(async () => {
    if (!undo) return;
    const { card: prevCard, favSnapshot } = undo;
    if (favSnapshot) {
      // 恢复收藏（同 id 重新写回）
      await storage.restoreFavorite(favSnapshot);
    }
    if (prevCard) await storage.saveSrsCard(prevCard);
    setUndo(null);
    await reload();
    await refresh();
  }, [undo, reload, refresh]);

  const handleBury = useCallback(async () => {
    const cur = queue[0];
    if (!cur || busy) return;
    const key = cardKey(cur.word);
    const sess = sessionRef.current || { bookId: '', bookName: '', unitId: '', unitName: '' };
    const c = cards[key] || newCard(cur, sess.bookId, sess.bookName, sess.unitId, sess.unitName, now);
    await storage.saveSrsCard({ ...c, buried: true, buriedDay: logicalDayKey(), updatedAt: Date.now() });
    await reload();
    setQueue(q => q.slice(1));
    setPlayNonce(n => n + 1);
  }, [queue, busy, cards, now, reload]);

  const handleSuspend = useCallback(async () => {
    const cur = queue[0];
    if (!cur || busy) return;
    const key = cardKey(cur.word);
    const sess = sessionRef.current || { bookId: '', bookName: '', unitId: '', unitName: '' };
    const c = cards[key] || newCard(cur, sess.bookId, sess.bookName, sess.unitId, sess.unitName, now);
    await storage.saveSrsCard({ ...c, suspended: true, updatedAt: Date.now() });
    await reload();
    pb.stopSpeech();
    setQueue(q => q.slice(1));
    setPlayNonce(n => n + 1);
  }, [queue, busy, cards, now, reload, pb]);

  const handleUnsuspend = useCallback(async (key: string) => {
    const c = cards[key];
    if (!c) return;
    await storage.saveSrsCard({ ...c, suspended: false, updatedAt: Date.now() });
    await reload();
  }, [cards, reload]);

  // 上下滑手势：向下滑 = 认识，向上滑 = 不认识（重复）；需先揭示答案
  const SWIPE_KEY = 'en-walkman-review-swipe';
  const [swipeMode, setSwipeMode] = useState<'vertical' | 'horizontal'>(() => {
    try { return (localStorage.getItem(SWIPE_KEY) as 'vertical' | 'horizontal') || 'vertical'; } catch { return 'vertical'; }
  });
  const onTouchStart = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    swipeRef.current = { x: t.clientX, y: t.clientY };
    swipeDeltaRef.current = 0;
    setSwipeDelta(0);
  }, []);
  const onTouchMove = useCallback((e: React.TouchEvent) => {
    const start = swipeRef.current; if (!start) return;
    const t = e.touches[0];
    const d = swipeMode === 'vertical' ? t.clientY - start.y : t.clientX - start.x;
    swipeDeltaRef.current = d;
    if (Math.abs(d) > 12) setSwipeDelta(Math.max(-90, Math.min(90, d)));
  }, [swipeMode]);
  const onTouchEnd = useCallback((e: React.TouchEvent) => {
    const start = swipeRef.current; swipeRef.current = null;
    setSwipeDelta(0);
    if (!start || busy || !revealed) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    let dir = 0;
    if (swipeMode === 'vertical') {
      if (Math.abs(dy) >= 48 && Math.abs(dy) > Math.abs(dx) * 1.4) dir = dy > 0 ? 1 : -2; // 下滑=认识, 上滑=重复
    } else {
      if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4) dir = dx > 0 ? 1 : -2; // 右滑=认识, 左滑=重复
    }
    if (dir === 1) void applyGrade('good');
    else if (dir === -2) void applyGrade('again');
  }, [busy, revealed, swipeMode, applyGrade]);

  const toggleSwipeMode = useCallback(() => {
    setSwipeMode(m => {
      const next = m === 'vertical' ? 'horizontal' : 'vertical';
      try { localStorage.setItem(SWIPE_KEY, next); } catch { /* ignore */ }
      return next;
    });
  }, []);

  // 键盘：未揭示 Space/Enter=显示答案，R=重播题干；揭示后 1=忘记 3=认识 4=简单 Space=认识 Z=撤销 B=跳过
  useEffect(() => {
    if (page.id !== 'session') return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (!revealed) {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); handleReveal(); }
        else if (e.key.toLowerCase() === 'r') { e.preventDefault(); handleReplay(); }
        else if (e.key.toLowerCase() === 'b') { e.preventDefault(); void handleBury(); }
        else if (e.key.toLowerCase() === 's') { e.preventDefault(); void handleSuspend(); }
        else if (e.key.toLowerCase() === 'z' || (e.ctrlKey && e.key.toLowerCase() === 'z')) { e.preventDefault(); void handleUndo(); }
        return;
      }
      if (e.key === '1') { e.preventDefault(); void applyGrade('again'); }
      else if (e.key === '3' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); void applyGrade('good'); }
      else if (e.key === '4') { e.preventDefault(); void applyGrade('easy'); }
      else if (e.key.toLowerCase() === 'z' || (e.ctrlKey && e.key.toLowerCase() === 'z')) { e.preventDefault(); void handleUndo(); }
      else if (e.key.toLowerCase() === 'b') { e.preventDefault(); void handleBury(); }
      else if (e.key.toLowerCase() === 's') { e.preventDefault(); void handleSuspend(); }
      else if (e.key.toLowerCase() === 'r') { e.preventDefault(); handleReplay(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [page.id, revealed, handleReveal, handleReplay, applyGrade, handleBury, handleSuspend, handleUndo]);

  // ═══ 页面：首页 ═══
  const allCards = Object.values(cards);
  const dueNow = allCards.filter(c => c.state === 'review' && c.due <= now && !c.suspended && !c.buried).length;
  const learningNow = allCards.filter(c => (c.state === 'learning' || c.state === 'relearning') && c.due <= now + 60 * 1000 && !c.suspended && !c.buried).length;
  const newAvail = Math.max(0, srsSettings.newPerDay - todayCounts.newCount);
  const forecast = forecastDue(allCards, 14, now);

  const renderHome = () => (
    <div className="screen mem-screen">
      <div className="mem-hero">
        <div className="mem-hero-title">记忆</div>
        <div className="mem-hero-sub">Anki 式间隔复习 · 不限于收藏，可从任意词书开始</div>
        <div className="mem-today-row">
          <div className="mem-stat"><div className="mem-stat-num">{todayCounts.newCount}</div><div className="mem-stat-label">今日已学新词</div></div>
          <div className="mem-stat"><div className="mem-stat-num">{todayCounts.reviewCount}</div><div className="mem-stat-label">今日已复习</div></div>
          <div className="mem-stat"><div className="mem-stat-num">{dueNow}</div><div className="mem-stat-label">现在待复习</div></div>
        </div>
        <div className="mem-hero-actions">
          <button className="mem-link-btn" onClick={() => {
            const seen = new Set<string>();
            const words: Word[] = [];
            for (const c of Object.values(cards)) {
              if (c.state === 'review' && c.due <= now && !c.suspended && !c.buried) words.push(c.word);
              else if ((c.state === 'learning' || c.state === 'relearning') && c.due <= now + 60 * 1000 && !c.suspended && !c.buried) words.push(c.word);
            }
            if (words.length === 0) { window.alert('现在没有到期的复习卡片，明天再来或继续学新词。'); return; }
            openSession('待复习', words, '__due', '待复习', '__due', '待复习');
          }}>🔔 只复习到期（{dueNow + learningNow}）</button>
          <button className="mem-start-btn" onClick={() => {
            // 全部待学：所有词书全部词 ∪ 收藏词
            const seen = new Set<string>();
            const words: Word[] = [];
            for (const b of BUILT_IN_BOOKS) for (const u of b.units) for (const w of u.words) { const k = cardKey(w.word); if (!seen.has(k)) { seen.add(k); words.push(w); } }
            for (const f of favorites) { const k = cardKey(f.word); if (!seen.has(k)) { seen.add(k); words.push(favToWord(f)); } }
            openSession('全部词书', words, '__all', '全部词书', '__all', '全部词书');
          }}>▶ 开始学习（全部词书里的到期词与新词）</button>
          <button className="mem-link-btn" onClick={() => setPage({ id: 'stats' })}>📊 统计与预测</button>
          <button className="mem-link-btn" onClick={() => setShowSettings(v => !v)}>⚙ 记忆设置</button>
        </div>
      </div>

      {showSettings && (
        <div className="card mem-settings-card">
          <div className="mem-sec-title">记忆设置</div>
          <div className="mem-set-row"><span>每日新卡上限</span>
            {[5, 10, 20, 30].map(n => (
              <button key={n} className={`repeat-opt small ${srsSettings.newPerDay === n ? 'active' : ''}`}
                onClick={async () => { await storage.saveSrsSettings({ newPerDay: n }); await reload(); }}>{n}</button>
            ))}
          </div>
          <div className="mem-set-row"><span>每日复习上限</span>
            {[50, 100, 200, 300].map(n => (
              <button key={n} className={`repeat-opt small ${srsSettings.maxReviews === n ? 'active' : ''}`}
                onClick={async () => { await storage.saveSrsSettings({ maxReviews: n }); await reload(); }}>{n}</button>
            ))}
          </div>
          <div className="mem-set-row"><span>点「简单」同时取消收藏</span>
            <button className={`day-switch ${srsSettings.easyUnfavorite ? 'on' : ''}`} onClick={async () => { await storage.saveSrsSettings({ easyUnfavorite: !srsSettings.easyUnfavorite }); await reload(); }}><span className="day-switch-knob" /></button>
          </div>
          <div className="mem-set-row"><span>手势方向</span>
            <button className="repeat-opt small" onClick={toggleSwipeMode}>{swipeMode === 'vertical' ? '上下滑（下滑认识/上滑重复）' : '左右滑（右滑认识/左滑重复）'}</button>
          </div>
        </div>
      )}

      <div className="mem-section-title">收藏（Anki 牌组）</div>
      <div className="mem-scope-list">
        {favScopes.map(s => {
          const ws: Word[] = s.words.map(favToWord);
          const q = ws.filter(w => {
            const c = cards[cardKey(w.word)];
            return !c || isDueToday(c, now);
          });
          return (
            <button key={s.id} className="mem-scope" disabled={ws.length === 0}
              onClick={() => openSession('收藏 · ' + s.name, ws, '__fav', '我的收藏', s.id, s.name)}>
              <span className="mem-scope-name">★ {s.name}</span>
              <span className="mem-scope-meta">{ws.length} 词 · 今日可学 {Math.min(q.length, Math.max(0, srsSettings.newPerDay - todayCounts.newCount) + dueNow + learningNow)}</span>
            </button>
          );
        })}
      </div>

      <div className="mem-section-title">词书（整本 / 按单元）</div>
      <div className="mem-scope-list">
        {BUILT_IN_BOOKS.map(b => {
          const all = b.units.flatMap(u => u.words);
          const learned = all.filter(w => cards[cardKey(w.word)]).length;
          const open = expandedBook === b.id;
          return (
            <div key={b.id} className="mem-book">
              <button className="mem-scope mem-book-head" onClick={() => setExpandedBook(open ? null : b.id)}>
                <span className="mem-scope-name">{b.level} · {b.name}</span>
                <span className="mem-scope-meta">已学 {learned}/{all.length} {open ? '▾' : '▸'}</span>
              </button>
              {open && (
                <div className="mem-unit-list">
                  <button className="mem-unit-btn mem-unit-all" onClick={() => openSession(b.name + ' · 整本', all, b.id, b.name, b.id + ':all', b.name)}>整本（{all.length} 词）</button>
                  {b.units.map(u => (
                    <button key={u.id} className="mem-unit-btn" onClick={() => openSession(b.name + ' · ' + u.name, u.words, b.id, b.name, u.id, u.name)}>
                      {u.name} <span>{u.words.length}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  // ═══ 页面：统计 ═══
  const renderStats = () => {
    const total = allCards.length;
    const byState = { new: 0, learning: 0, review: 0, relearning: 0 };
    for (const c of allCards) byState[c.state]++;
    const suspended = allCards.filter(c => c.suspended).length;
    const graded = logs.filter(l => l.grade);
    const goodRate = graded.length ? Math.round((graded.filter(l => l.grade !== 'again').length / graded.length) * 100) : 0;
    // 近 7 天按日统计
    const dayKeys: string[] = [];
    for (let i = 6; i >= 0; i--) dayKeys.push(logicalDayKey(now - i * DAY_MS));
    const perDay = dayKeys.map(d => ({ day: d, total: logs.filter(l => l.day === d).length }));
    const maxDay = Math.max(1, ...perDay.map(x => x.total));
    return (
      <div className="screen mem-screen">
        <div className="topbar-dark">
          <button className="back-btn-light" onClick={() => setPage({ id: 'home' })}>←</button>
          <div className="topbar-title" style={{ flex: 1, marginLeft: 10 }}>
            <div className="topbar-name-light">记忆统计</div>
            <div className="topbar-sub-dark">卡片 {total} 张 · 累计复习 {graded.length} 次</div>
          </div>
        </div>
        <div className="mem-stats">
          <div className="mem-card">
            <div className="mem-sec-title">卡片状态</div>
            <div className="mem-grid4">
              <div><b>{byState.new}</b><span>新卡</span></div>
              <div><b>{byState.learning + byState.relearning}</b><span>学习中/重学</span></div>
              <div><b>{byState.review}</b><span>复习中</span></div>
              <div><b>{suspended}</b><span>已挂起</span></div>
            </div>
            <div className="mem-rate">正确率（非忘记）<b>{goodRate}%</b> · 忘记 {graded.filter(l => l.grade === 'again').length} 次 · 简单 {graded.filter(l => l.grade === 'easy').length} 次</div>
          </div>
          <div className="mem-card">
            <div className="mem-sec-title">最近 7 天复习量</div>
            <div className="mem-bars">
              {perDay.map(x => (
                <div key={x.day} className="mem-bar-col">
                  <div className="mem-bar-val">{x.total || ''}</div>
                  <div className="mem-bar" style={{ height: `${(x.total / maxDay) * 90 + 2}px` }} />
                  <div className="mem-bar-day">{x.day.slice(5)}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="mem-card">
            <div className="mem-sec-title">未来 14 天到期预测</div>
            <div className="mem-bars">
              {forecast.map((n, i) => (
                <div key={i} className="mem-bar-col">
                  <div className="mem-bar-val">{n || ''}</div>
                  <div className="mem-bar forecast" style={{ height: `${(n / Math.max(1, ...forecast)) * 90 + 2}px` }} />
                  <div className="mem-bar-day">{i === 0 ? '今天' : `+${i}`}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="mem-card">
            <div className="mem-sec-title">学习步骤</div>
            <div className="mem-rate">新词：{srsSettings.learnSteps.join(' 分钟 → ')} 分钟 → 1 天后；忘记：重学 {srsSettings.relearnSteps.join(' 分钟 → ')} 分钟；简单：直接 4 天后</div>
            <div className="mem-rate">评估规则：认识间隔 = 上次 × ease（至少 +1 天）；忘记 ease −0.2；简单 ease +0.15 且间隔 ×1.3；每天 4:00 换日。</div>
            <button className="mem-link-btn danger" onClick={async () => { if (window.confirm('确定清空所有记忆卡片与复习日志？收藏不受影响。')) { await storage.resetSrsData(); await reload(); } }}>清空记忆数据</button>
          </div>
          {suspended > 0 && (
            <div className="mem-card">
              <div className="mem-sec-title">已挂起的卡片（{suspended}）</div>
              <div className="mem-suspended-list">
                {allCards.filter(c => c.suspended).slice(0, 60).map(c => (
                  <button key={c.key} className="mem-unit-btn" onClick={() => void handleUnsuspend(c.key)} title="点击恢复这张卡片">
                    {c.word.word} <span>恢复</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  // ═══ 页面：复习会话 ═══
  const renderSession = () => {
    if (!current) {
      const remaining = queue.length;
      return (
        <div className="screen review-screen">
          <div className="topbar-dark">
            <button className="back-btn-light" onClick={() => setPage({ id: 'home' })}>←</button>
            <div className="topbar-title" style={{ flex: 1, marginLeft: 10 }}>
              <div className="topbar-name-light">{page.id === 'session' ? page.title : ''}</div>
              <div className="topbar-sub-dark">本轮结束</div>
            </div>
          </div>
          <div className="review-done">
            <div className="review-done-icon">🎉</div>
            <div className="review-done-title">本轮复习完成</div>
            <div className="review-done-desc">
              复习 {doneCount} 词 · 忘记 {againCount} 次{easyCount > 0 ? ` · 简单取消收藏 ${easyCount} 词` : ''}{remaining ? ` · 还剩 ${remaining}` : ''}
            </div>
            <button className="review-done-btn" onClick={() => setPage({ id: 'home' })}>返回记忆首页</button>
            <button className="review-done-btn secondary" onClick={() => setPage({ id: 'stats' })}>查看统计</button>
            {undo && (
              <div className="mem-undo-bar" style={{ marginTop: 8 }}>
                <span>已取消收藏「{undo.word}」</span>
                <button onClick={() => void handleUndo()}>撤销</button>
                <button onClick={() => setUndo(null)}>关闭</button>
              </div>
            )}
          </div>
        </div>
      );
    }
    const ex = current.examples && current.examples.length > 0 ? current.examples[0] : null;
    const speakLabel = SPEAK_LABEL[pb.speakingType] || '';
    const cState = card?.state || 'new';
    const stateLabel = cState === 'new' ? '新词' : cState === 'learning' ? '学习中' : cState === 'relearning' ? '重学中' : '复习';
    return (
      <div className="screen review-screen">
        <div className="topbar-dark">
          <button className="back-btn-light" onClick={() => setPage({ id: 'home' })}>←</button>
          <div className="topbar-title" style={{ flex: 1, marginLeft: 10 }}>
            <div className="topbar-name-light">{page.id === 'session' ? page.title : ''}</div>
            <div className="topbar-sub-dark">完成 {doneCount} · 忘记 {againCount} 次{easyCount > 0 ? ` · 简单 ${easyCount}` : ''}</div>
          </div>
          <button className="mem-tool-btn" onClick={() => void handleBury()} disabled={busy} title="今天先跳过这个词（B）">跳过</button>
          <button className="mem-tool-btn" onClick={() => void handleSuspend()} disabled={busy} title="挂起这个词：暂停复习，直到在统计页恢复（S）">挂起</button>
        </div>
        <div className="review-progress">
          <div className="review-progress-fill" style={{ width: `${Math.min(100, (doneCount / Math.max(1, doneCount + queue.length)) * 100)}%` }} />
        </div>
        <div className="review-body">
          <div
            className="review-card"
            style={{
              transform: swipeMode === 'vertical' ? `translateY(${swipeDelta}px)` : `translateX(${swipeDelta}px)`,
              borderColor: swipeDelta > 40 ? 'rgba(46,204,113,0.8)' : swipeDelta < -40 ? 'rgba(231,76,60,0.8)' : undefined,
            }}
            onTouchStart={onTouchStart}
            onTouchMove={onTouchMove}
            onTouchEnd={onTouchEnd}
          >
            <div className="review-card-top">
              <span className="review-source">{page.id === 'session' ? page.bookName : ''}</span>
              <span className={`review-due-tag ${cState === 'new' ? '' : cState === 'review' ? 'due' : ''}`}>{stateLabel}{card && card.interval >= 1 ? ` · ${card.interval} 天` : ''}</span>
            </div>
            <div className="review-word-line">
              {current.phonetic && <span className="review-phonetic">/{current.phonetic}/</span>}
              <span className="review-word">{current.word}</span>
            </div>
            {!revealed ? (
              <div className="review-question-hint">
                <div className="review-question-text">先回忆这个词的意思{current.ja ? '（日语/中文）' : '（中文）'}…</div>
                <div className="review-question-sub">听音/看词回忆，点下方「显示答案」后才会出现释义并完整朗读</div>
              </div>
            ) : (
              <>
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
                {current.notes && current.notes.length > 0 && (
                  <div className="review-notes">
                    {current.notes.slice(0, 4).map((l, i) => <div key={i} className="review-note-line">{l}</div>)}
                  </div>
                )}
              </>
            )}
            <div className="review-card-actions">
              {!revealed ? (
                <button className="mem-reveal-btn" onClick={handleReveal} disabled={speaking && false}>显示答案（空格）</button>
              ) : (
                <button className="review-replay-btn" onClick={handleReplay} disabled={busy}>
                  {speaking ? `🔊 朗读中（${speakLabel}）· 点击重听` : '🔁 重听（英 → 日 → 中 → 例句）'}
                </button>
              )}
            </div>
          </div>

          <div className="review-hint">
            {revealed
              ? (swipeMode === 'vertical' ? '向下滑 = 认识 · 向上滑 = 不认识（重复）' : '右滑 = 认识 · 左滑 = 不认识（重复）')
              : '先点「显示答案」再评分（键盘：空格显示答案，1 忘记 / 3 认识 / 4 简单）'}
          </div>

          {revealed && (
            <div className="review-grade-row">
              <button className="grade-btn grade-again" onClick={() => void applyGrade('again')} disabled={busy} title="不认识（快捷键 1 / 上滑）">
                <span className="grade-main">重复</span>
                <span className="grade-sub">不认识 · {labels.again}</span>
              </button>
              <button className="grade-btn grade-good" onClick={() => void applyGrade('good')} disabled={busy} title="认识（快捷键 3 / 下滑）">
                <span className="grade-main">认识</span>
                <span className="grade-sub">{labels.good}</span>
              </button>
              <button className="grade-btn grade-easy" onClick={() => void applyGrade('easy')} disabled={busy} title="简单（快捷键 4）">
                <span className="grade-main">简单</span>
                <span className="grade-sub">{labels.easy}{srsSettings.easyUnfavorite ? ' · 取消收藏' : ''}</span>
              </button>
            </div>
          )}
          {undo && (
            <div className="mem-undo-bar">
              <span>已取消收藏「{undo.word}」</span>
              <button onClick={() => void handleUndo()}>撤销</button>
              <button onClick={() => setUndo(null)}>关闭</button>
            </div>
          )}
        </div>
      </div>
    );
  };

  if (page.id === 'stats') return <>{renderStats()}{null}</>;
  if (page.id === 'session') return renderSession();
  return renderHome();
}
