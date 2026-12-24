import React, { createContext, useContext, useState, useCallback, useRef, useEffect } from 'react';
import type { Word, TtsEngine } from './models';
import type { PlaybackSession } from './db';
import { savePlaybackSession, getPlaybackSession, clearPlaybackSession } from './db';

/** 当前是否正在放音（模块级共享，供学习时长统计判断后台是否计入） */
export const playbackState = { isPlaying: false };

/** 当前所在页面 id（模块级共享，供学习时长统计判断是否停留在播放器界面） */
export const uiState = { page: 'books' };

const SESSION_KEY = 'en-walkman-session';

// 1x1 静音 WAV，用于在用户手势内解锁共享的 Audio 元素（iOS/部分 WebView 要求）
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAABErAAABAAgAZGF0YQAAAAA=';

type Lang = 'en' | 'zh' | 'ja';

/** 同步写入 localStorage：页面隐藏时专用，保证必完成 */
function dualSaveSync(words: Word[], idx: number, unitName: string, bookId: string, unitId: string, level: string) {
  const s: PlaybackSession = { id: 'current', words, idx, unitName, bookId, unitId, level, savedAt: Date.now() };
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch { /* 存储满时忽略 */ }
  savePlaybackSession(words, idx, unitName, bookId, unitId, level).catch(() => {});
}

/** 双写：IndexedDB + localStorage（非隐藏场景专用，确保两条存储都落盘） */
async function dualSave(words: Word[], idx: number, unitName: string, bookId: string, unitId: string, level: string) {
  const s: PlaybackSession = { id: 'current', words, idx, unitName, bookId, unitId, level, savedAt: Date.now() };
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch { /* ignore */ }
  // 存储满了写的失败不影响播放，localStorage 已兜底
  try { await savePlaybackSession(words, idx, unitName, bookId, unitId, level); } catch { /* ignore */ }
}

/** 双读：先 localStorage（同步快），再 IDB */
async function dualLoad(): Promise<PlaybackSession | null> {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) {
      const s = JSON.parse(raw) as PlaybackSession;
      if (Date.now() - s.savedAt < 24 * 60 * 60 * 1000) return s;
      localStorage.removeItem(SESSION_KEY);
    }
  } catch { /* ignore */ }
  try {
    const s = await getPlaybackSession();
    return s || null;
  } catch {
    return null;
  }
}

/** 双清 */
async function dualClear() {
  try { localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
  try { await clearPlaybackSession(); } catch { /* ignore */ }
}

function isAbortError(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError';
}

// ── 系统语音（Web Speech API）───────────────────────────────────────────────
let cachedVoices: SpeechSynthesisVoice[] = [];
let voicesWarmed = false;

function refreshVoices() {
  try {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      const list = window.speechSynthesis.getVoices();
      if (list && list.length > 0) cachedVoices = list;
    }
  } catch { /* ignore */ }
}

/** 预热 voices：Android WebView 的 voices 异步加载，越早监听 voiceschanged 越好 */
function warmupVoices() {
  if (typeof window === 'undefined' || !window.speechSynthesis) return;
  refreshVoices();
  if (voicesWarmed) return;
  voicesWarmed = true;
  try { window.speechSynthesis.addEventListener('voiceschanged', refreshVoices); } catch { /* ignore */ }
}

function getVoicesCached(): SpeechSynthesisVoice[] {
  if (cachedVoices.length > 0) return cachedVoices;
  refreshVoices();
  return cachedVoices;
}

function pickVoice(lang: Lang): SpeechSynthesisVoice | undefined {
  const voices = getVoicesCached();
  const match = lang === 'en'
    ? voices.filter(v => /^en([-_]|$)/i.test(v.lang))
    : lang === 'zh'
      ? voices.filter(v => /^zh([-_]|$)/i.test(v.lang))
      : voices.filter(v => /^ja([-_]|$)/i.test(v.lang));
  if (match.length === 0) return undefined;
  const preferredLang = lang === 'en'
    ? [/^en[-_]US/i, /^en[-_]GB/i]
    : lang === 'zh'
      ? [/^zh[-_]CN/i, /^zh[-_]Hans/i]
      : [/^ja[-_]JP/i];
  for (const re of preferredLang) {
    const local = match.find(v => re.test(v.lang) && v.localService);
    if (local) return local;
    const any = match.find(v => re.test(v.lang));
    if (any) return any;
  }
  return match.find(v => v.localService) || match[0];
}

/** 本地语音兜底超时：正常情况下 onend 会先触发，这里只防悬挂 */
function speechTimeout(text: string, lang: Lang, rate: number): number {
  const perChar = lang === 'en' ? 100 : 300;
  const effectiveRate = Math.max(0.4, rate || 1);
  return Math.max(5000, Math.ceil(((text.length * perChar) / effectiveRate) * 2 + 3000));
}

/** 在线音频兜底超时：正常由 audio.onended 结束，只防网络卡死 */
function audioTimeout(text: string, lang: Lang, rate: number): number {
  const perChar = lang === 'en' ? 95 : 260;
  const effectiveRate = Math.max(0.5, rate || 1);
  return Math.max(8000, Math.ceil(((text.length * perChar) / effectiveRate) * 2 + 5000));
}

export const EDGE_TTS_BASE = 'https://www.jcongyuanjp.study/api/tts';

/**
 * 在线语音地址（按优先级排列，逐条尝试，全部失败回退系统语音）。
 * - 日语：微软 Edge 自然音色（沿用旧日语项目 jp-walkman 的云端 Edge TTS 代理，清晰自然）→ 有道日语 → Google 日语；
 *   不再使用百度日语（发音不清晰）。
 * - 中文：微软 Edge 中文 → 百度翻译 → 有道中文；
 * - 英文：有道词典美音（词典发音标准）→ 微软 Edge 英语 → 百度英文。
 * 浏览器 <audio> 加载跨域音频不受 CORS 限制（与有道/百度一致）。
 */
export function onlineAudioUrls(text: string, lang: Lang, rate = 1): string[] {
  const q = encodeURIComponent(text);
  const rateStr = String(Math.round((rate || 1) * 100) / 100);
  const edgeVoice = lang === 'en' ? 'en-US-AriaNeural' : lang === 'zh' ? 'zh-CN-XiaoxiaoNeural' : 'ja-JP-NanamiNeural';
  const edge = `${EDGE_TTS_BASE}?text=${q}&voice=${edgeVoice}&rate=${rateStr}`;
  const google = lang === 'en'
    ? `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&q=${q}&tl=en`
    : lang === 'zh'
      ? `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&q=${q}&tl=zh-CN`
      : `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&q=${q}&tl=ja`;
  if (lang === 'ja') {
    return [edge, `https://dict.youdao.com/dictvoice?audio=${q}&le=jap&type=2`, google];
  }
  if (lang === 'zh') {
    return [edge, `https://fanyi.baidu.com/gettts?lan=zh&text=${q}&spd=5&source=web`, `https://dict.youdao.com/dictvoice?audio=${q}&type=2&le=zh`];
  }
  return [`https://dict.youdao.com/dictvoice?audio=${q}&type=2`, edge, `https://fanyi.baidu.com/gettts?lan=en&text=${q}&spd=5&source=web`];
}

interface PbState {
  currentWord: Word | null;
  currentIndex: number;
  totalWords: number;
  unitName: string;
  bookId: string;
  unitId: string;
  isPlaying: boolean;
  hasSession: boolean;
  speakingType: Lang | 'idle';
  enRepeatCount: number;
  cnRepeatCount: number;
  jaRepeatCount: number;
  enRate: number;
  cnRate: number;
  jaRate: number;
  ttsEngine: TtsEngine;
  exampleEnRepeat: number;
  exampleCnRepeat: number;
  cycleCount: number;
  startPlayback: (words: Word[], unitName: string, startIndex?: number, bookId?: string, unitId?: string, level?: string) => void;
  /** 按 TTS 顺序完整朗读单个单词一次（供收藏记忆复习使用，不改变播放会话） */
  speakWordOnce: (word: Word) => Promise<void>;
  /** 只朗读题干（英文单词 + 日语单词），用于复习页揭示答案前，不读释义不泄题 */
  speakPromptOnce: (word: Word) => Promise<void>;
  /** 仅中止当前语音（不影响播放会话） */
  stopSpeech: () => void;
  selectWord: (idx: number) => void;
  togglePlayPause: () => void;
  stopPlayback: () => void;
  setEnRepeatCount: (n: number) => void;
  setCnRepeatCount: (n: number) => void;
  setJaRepeatCount: (n: number) => void;
  setEnRate: (r: number) => void;
  setCnRate: (r: number) => void;
  setJaRate: (r: number) => void;
  setTtsEngine: (e: TtsEngine) => void;
  setExampleEnRepeat: (n: number) => void;
  setExampleCnRepeat: (n: number) => void;
  setCycleCount: (n: number) => void;
  /** 上次中断的会话，App 启动时若有则恢复 */
  savedSession: PlaybackSession | null;
  /** 调用以恢复中断的会话 */
  resumeSession: () => void;
  /** 关闭恢复提示（不清除已保存的 session，仅隐藏） */
  dismissSavedSession: () => void;
}

const Ctx = createContext<PbState>({} as PbState);

export function PlaybackProvider({ children }: { children: React.ReactNode }) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [totalWords, setTotalWords] = useState(0);
  const [unitName, setUnitName] = useState('');
  const [bookId, setBookId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasSession, setHasSession] = useState(false);
  const [speakingType, setSpeakingType] = useState<Lang | 'idle'>('idle');
  const [enRepeatCount, setEnRepeatCount] = useState(1);
  const [cnRepeatCount, setCnRepeatCount] = useState(1);
  const [jaRepeatCount, setJaRepeatCount] = useState(1);
  const [enRate, setEnRate] = useState(1.0);
  const [cnRate, setCnRate] = useState(1.0);
  const [jaRate, setJaRate] = useState(1.0);
  const [ttsEngine, setTtsEngine] = useState<TtsEngine>('online');
  const [exampleEnRepeat, setExampleEnRepeat] = useState(1);
  const [exampleCnRepeat, setExampleCnRepeat] = useState(1);
  const [cycleCount, setCycleCount] = useState(1);
  const [savedSession, setSavedSession] = useState<PlaybackSession | null>(null);

  const wordsRef = useRef<Word[]>([]);
  const idxRef = useRef(0);
  const enRepeatRef = useRef(1);
  const cnRepeatRef = useRef(1);
  const jaRepeatRef = useRef(1);
  const enRateRef = useRef(1.0);
  const cnRateRef = useRef(1.0);
  const jaRateRef = useRef(1.0);
  const ttsEngineRef = useRef<TtsEngine>('online');
  const exampleEnRepeatRef = useRef(1);
  const exampleCnRepeatRef = useRef(1);
  const cycleCountRef = useRef(1);
  const unitNameRef = useRef('');
  const bookIdRef = useRef('');
  const unitIdRef = useRef('');
  const bookLevelRef = useRef('');

  const genRef = useRef(0);
  const playingRef = useRef(false);
  const cancelRef = useRef(false);

  // 共享的在线音频元素（复用同一个元素以规避移动端自动播放限制）
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioUnlockedRef = useRef(false);
  // 中止当前正在朗读的语音（在线音频或系统语音），由停止/切词调用
  const pendingAbortRef = useRef<(() => void) | null>(null);

  const ensureAudio = useCallback((): HTMLAudioElement => {
    if (!audioElRef.current) {
      const a = new Audio();
      a.preload = 'auto';
      try {
        (a as unknown as { preservesPitch: boolean }).preservesPitch = true;
        (a as unknown as { webkitPreservesPitch: boolean }).webkitPreservesPitch = true;
      } catch { /* ignore */ }
      audioElRef.current = a;
    }
    return audioElRef.current;
  }, []);

  // 在用户点击手势内解锁共享音频元素
  const unlockAudio = useCallback(() => {
    const a = ensureAudio();
    if (audioUnlockedRef.current) return;
    audioUnlockedRef.current = true;
    try {
      a.src = SILENT_WAV;
      const p = a.play();
      if (p && p.then) p.then(() => { try { a.pause(); } catch { /* ignore */ } }).catch(() => { /* ignore */ });
    } catch { /* ignore */ }
  }, [ensureAudio]);

  // 首次任意触摸/点击/按键时解锁音频（必须在用户手势内同步调用，兼容 iOS/Android 自动播放限制）
  useEffect(() => {
    const onGesture = () => {
      unlockAudio();
      if (ttsEngineRef.current === 'local' && typeof window !== 'undefined' && window.speechSynthesis) {
        try { window.speechSynthesis.resume(); } catch { /* ignore */ }
      }
    };
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('touchstart', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture);
    return () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('touchstart', onGesture);
      window.removeEventListener('keydown', onGesture);
    };
  }, [unlockAudio]);

  const stopCurrentVoice = useCallback(() => {
    const abort = pendingAbortRef.current;
    pendingAbortRef.current = null;
    if (abort) { try { abort(); } catch { /* ignore */ } }
    try { audioElRef.current?.pause(); } catch { /* ignore */ }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
  }, []);

  // ── 在线语音（多条线路逐条尝试）──
  const speakOnline = useCallback(async (text: string, lang: Lang, rate: number, overrideUrl?: string): Promise<void> => {
    const urls = overrideUrl ? [overrideUrl] : onlineAudioUrls(text, lang, rate);
    let lastErr: unknown = null;
    for (const url of urls) {
      try {
        await new Promise<void>((resolve, reject) => {
          const a = ensureAudio();
          let settled = false;
          const finish = (err?: unknown) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            a.onended = null;
            a.onerror = null;
            if (pendingAbortRef.current === abortFn) pendingAbortRef.current = null;
            if (err) reject(err); else resolve();
          };
          const abortFn = () => {
            try { a.pause(); } catch { /* ignore */ }
            finish(new DOMException('cancelled', 'AbortError'));
          };
          pendingAbortRef.current = abortFn;
          const timer = setTimeout(() => finish(new Error('online audio timeout')), audioTimeout(text, lang, rate));
          a.onended = () => finish();
          a.onerror = () => finish(new Error('online audio error'));
          try {
            a.pause();
            a.src = url;
            try { a.load(); } catch { /* ignore */ }
            // Edge 代理已按服务端 rate 合成，客户端不再叠加变速（避免变成 1.5×1.5=2.25×）；
            // 其余线路（有道/百度/Google）服务端不支持 rate，用 playbackRate 变速
            const serverRated = url.includes(EDGE_TTS_BASE);
            a.playbackRate = serverRated ? 1 : Math.max(0.5, Math.min(2, rate || 1));
            try {
              (a as unknown as { preservesPitch: boolean }).preservesPitch = true;
              (a as unknown as { webkitPreservesPitch: boolean }).webkitPreservesPitch = true;
            } catch { /* ignore */ }
            const p = a.play();
            if (p && p.catch) p.catch(e => finish(e));
          } catch (e) {
            finish(e);
          }
        });
        return;
      } catch (e) {
        if (isAbortError(e)) throw e;
        lastErr = e;
        console.warn('[TTS] 在线语音线路失败，尝试下一条:', lang, url.slice(0, 60), e);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('online audio failed');
  }, [ensureAudio]);

  // ── 系统语音 ──
  const speakLocal = useCallback((text: string, lang: Lang, rate: number): Promise<void> => {
    return new Promise((resolve, reject) => {
      const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
      if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
        reject(new Error('local tts unavailable'));
        return;
      }
      let settled = false;
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (pendingAbortRef.current === abortFn) pendingAbortRef.current = null;
        if (err) reject(err); else resolve();
      };
      const abortFn = () => {
        try { synth.cancel(); } catch { /* ignore */ }
        finish(new DOMException('cancelled', 'AbortError'));
      };
      const timer = setTimeout(() => finish(), speechTimeout(text, lang, rate));
      try {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = lang === 'en' ? 'en-US' : lang === 'ja' ? 'ja-JP' : 'zh-CN';
        u.rate = rate;
        const v = pickVoice(lang);
        if (v) u.voice = v;
        u.onend = () => finish();
        u.onerror = (e) => {
          // interrupted / canceled 多为切换朗读时的主动打断，直接按中止处理
          const code = (e as SpeechSynthesisErrorEvent)?.error;
          if (code === 'interrupted' || code === 'canceled') finish(new DOMException('cancelled', 'AbortError'));
          else finish(new Error(`local tts error: ${code || 'unknown'}`));
        };
        pendingAbortRef.current = abortFn;
        synth.cancel();
        synth.resume();
        synth.speak(u);
      } catch (e) {
        finish(e);
      }
    });
  }, []);

  // 按设置选择主引擎，失败时自动回退到另一条路径
  const speak = useCallback(async (text: string, lang: Lang, rate: number, overrideUrl?: string): Promise<void> => {
    const clean = (text || '').trim();
    if (!clean) return;
    const localFirst = ttsEngineRef.current === 'local';
    if (localFirst) {
      try {
        await speakLocal(clean, lang, rate);
        return;
      } catch (e) {
        if (isAbortError(e)) throw e;
        console.warn('[TTS] 系统语音失败，回退在线语音:', e);
      }
      await speakOnline(clean, lang, rate, overrideUrl);
    } else {
      try {
        await speakOnline(clean, lang, rate, overrideUrl);
        return;
      } catch (e) {
        if (isAbortError(e)) throw e;
        console.warn('[TTS] 在线语音失败，回退系统语音:', e);
      }
      await speakLocal(clean, lang, rate);
    }
  }, [speakLocal, speakOnline]);

  // 单段朗读（带重试）
  const speakSegment = useCallback(async (text: string, lang: Lang, rate: number, gen: number, overrideUrl?: string): Promise<void> => {
    if (!text || !text.trim()) return;
    const deadline = Date.now() + 15000;
    for (let attempt = 0; ; attempt++) {
      try {
        await speak(text, lang, rate, overrideUrl);
        return;
      } catch (e) {
        if (cancelRef.current || genRef.current !== gen || isAbortError(e)) return;
        const timeLeft = deadline - Date.now();
        if (attempt >= 1 || timeLeft < 1500) {
          console.warn('[TTS] segment skipped:', lang, text, e);
          return;
        }
        console.warn('[TTS] segment retry:', lang, text, e);
        await new Promise(r => setTimeout(r, 350));
        if (cancelRef.current || genRef.current !== gen) return;
      }
    }
  }, [speak]);

  const wait = useCallback((ms: number, gen: number): Promise<boolean> => {
    return new Promise(resolve => {
      setTimeout(() => resolve(!cancelRef.current && genRef.current === gen && playingRef.current), ms);
    });
  }, []);

  // Edge 日语读假名时，句首的平假名「は/へ」会被当成助词读成 wa/e（はれる→ワれる）。
  // 修法（同旧日语项目）：句首假名 は/へ 改成片假名 ハ/ヘ，其余假名保留，读音最准。
  function edgeJaKanaUrl(word: Word, jaSpeak: string): string | undefined {
    let k = (word.jaKana || '').replace(/^[〜～]+/, '').trim();
    if (!k) return undefined;
    k = k.replace(/^は/, 'ハ').replace(/^へ/, 'ヘ');
    const q = encodeURIComponent(k);
    const rateStr = String(Math.round((jaRateRef.current || 1) * 100) / 100);
    return `${EDGE_TTS_BASE}?text=${q}&voice=ja-JP-NanamiNeural&rate=${rateStr}`;
  }

  // 朗读一个单词：英文 ×enRepeat → 日语 ×jaRepeat（仅带日语标注的词）→ 中文释义 ×cnRepeat
  // → 例句英文 ×exampleEnRepeat → 例句中文 ×exampleCnRepeat，再按 cycles（默认整体循环次数）重复
  const speakWord = useCallback(async (word: Word, gen: number, cycles?: number): Promise<void> => {
    const totalCycles = Math.max(1, cycles ?? cycleCountRef.current);
    for (let cycle = 0; cycle < totalCycles; cycle++) {
      if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
      // 1) 英文单词
      for (let cr = 0; cr < enRepeatRef.current; cr++) {
        if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
        setSpeakingType('en');
        await speakSegment(word.word, 'en', enRateRef.current, gen);
        if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
        if (cr < enRepeatRef.current - 1 && !(await wait(320, gen))) return;
      }

      // 2) 日语单词（仅考研红宝书/托业词汇等带日语标注的词）
      if (word.ja && jaRepeatRef.current > 0) {
        if (!(await wait(280, gen))) return;
        const jaSpeak = ((word.jaKana || word.ja).replace(/^[〜～~]+/, '').trim()) || word.ja.trim();
        for (let cr = 0; cr < jaRepeatRef.current; cr++) {
          if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
          setSpeakingType('ja');
          await speakSegment(jaSpeak, 'ja', jaRateRef.current, gen, edgeJaKanaUrl(word, jaSpeak));
          if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
          if (cr < jaRepeatRef.current - 1 && !(await wait(320, gen))) return;
        }
      }
      if (!(await wait(320, gen))) return;

      // 3) 中文释义
      for (let cr = 0; cr < cnRepeatRef.current; cr++) {
        if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
        setSpeakingType('zh');
        await speakSegment(word.meaning, 'zh', cnRateRef.current, gen);
        if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
        if (cr < cnRepeatRef.current - 1 && !(await wait(380, gen))) return;
      }

      const ex = word.examples && word.examples.length > 0 ? word.examples[0] : null;

      // 4) 例句英文
      if (ex && exampleEnRepeatRef.current > 0) {
        if (!(await wait(380, gen))) return;
        for (let cr = 0; cr < exampleEnRepeatRef.current; cr++) {
          if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
          setSpeakingType('en');
          await speakSegment(ex.en, 'en', enRateRef.current, gen);
          if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
          if (cr < exampleEnRepeatRef.current - 1 && !(await wait(320, gen))) return;
        }
      }

      // 5) 例句中文
      if (ex && ex.zh && exampleCnRepeatRef.current > 0) {
        if (!(await wait(320, gen))) return;
        for (let cr = 0; cr < exampleCnRepeatRef.current; cr++) {
          if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
          setSpeakingType('zh');
          await speakSegment(ex.zh, 'zh', cnRateRef.current, gen);
          if (cancelRef.current || genRef.current !== gen || !playingRef.current) return;
          if (cr < exampleCnRepeatRef.current - 1 && !(await wait(380, gen))) return;
        }
      }

      // 循环之间停顿（非最后一轮）
      if (cycle < totalCycles - 1 && !(await wait(380, gen))) return;
    }
  }, [speakSegment, wait]);

  // 完整朗读一个单词的 TTS 顺序一次（收藏记忆复习用，不进入循环播放会话）
  const speakWordOnce = useCallback(async (word: Word): Promise<void> => {
    // 中止旧语音
    genRef.current++;
    cancelRef.current = true;
    stopCurrentVoice();
    cancelRef.current = false;
    unlockAudio();
    if (ttsEngineRef.current === 'local') {
      try { window.speechSynthesis?.resume(); } catch { /* ignore */ }
    }
    const gen = genRef.current;
    playingRef.current = true;
    setSpeakingType('idle');
    try {
      await speakWord(word, gen, 1);
    } finally {
      if (genRef.current === gen) {
        playingRef.current = false;
        setSpeakingType('idle');
      }
    }
  }, [speakWord, stopCurrentVoice, unlockAudio]);

  // 只朗读题干：英文单词 → 日语单词（有日语标注时）。不读中文释义/例句，复习页先回忆用
  const speakPromptOnce = useCallback(async (word: Word): Promise<void> => {
    genRef.current++;
    cancelRef.current = true;
    stopCurrentVoice();
    cancelRef.current = false;
    unlockAudio();
    if (ttsEngineRef.current === 'local') {
      try { window.speechSynthesis?.resume(); } catch { /* ignore */ }
    }
    const gen = genRef.current;
    playingRef.current = true;
    setSpeakingType('idle');
    try {
      for (let cr = 0; cr < enRepeatRef.current; cr++) {
        if (cancelRef.current || genRef.current !== gen || !playingRef.current) break;
        setSpeakingType('en');
        await speakSegment(word.word, 'en', enRateRef.current, gen);
        if (cr < enRepeatRef.current - 1 && !(await wait(300, gen))) break;
      }
      if (word.ja && jaRepeatRef.current > 0) {
        if (await wait(260, gen)) {
          const jaSpeak = ((word.jaKana || word.ja).replace(/^[〜～~]+/, '').trim()) || word.ja.trim();
          for (let cr = 0; cr < jaRepeatRef.current; cr++) {
            if (cancelRef.current || genRef.current !== gen || !playingRef.current) break;
            setSpeakingType('ja');
            await speakSegment(jaSpeak, 'ja', jaRateRef.current, gen, edgeJaKanaUrl(word, jaSpeak));
            if (cr < jaRepeatRef.current - 1 && !(await wait(300, gen))) break;
          }
        }
      }
    } finally {
      if (genRef.current === gen) {
        playingRef.current = false;
        setSpeakingType('idle');
      }
    }
  }, [speakSegment, stopCurrentVoice, unlockAudio, wait]);

  // 仅中止当前语音，不清理播放会话（复习页离开/切词时用）
  const stopSpeech = useCallback(() => {
    cancelRef.current = true;
    genRef.current++;
    stopCurrentVoice();
    cancelRef.current = false;
    playingRef.current = false;
    setSpeakingType('idle');
  }, [stopCurrentVoice]);

  const run = useCallback(async (gen: number) => {
    const w = wordsRef.current;
    if (w.length === 0) return;
    if (genRef.current === gen) playingRef.current = true;
    while (playingRef.current && genRef.current === gen) {
      const idx = idxRef.current;
      const word = w[idx];
      if (!word) break;
      setCurrentIndex(idx);
      await speakWord(word, gen);
      if (!playingRef.current || genRef.current !== gen) break;
      // 每词完成后持久化进度
      dualSave(w, idx, unitNameRef.current, bookIdRef.current, unitIdRef.current, bookLevelRef.current);
      if (!(await wait(700, gen))) break;
      idxRef.current = (idx + 1) % w.length;
    }
    if (genRef.current === gen) {
      const wasPlaying = playingRef.current;
      if (wasPlaying) {
        setIsPlaying(false);
        setSpeakingType('idle');
      }
      playingRef.current = false;
      // 自然结束才清除进度；暂停（toggle）已保存当前词，不清除
      if (wasPlaying) dualClear();
    }
  }, [speakWord, wait]);

  // 启动时：预热 voices + 检查上次中断的会话
  useEffect(() => {
    warmupVoices();
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
    dualLoad().then(s => {
      if (s) setSavedSession(s);
    });
    return () => {
      cancelRef.current = true;
      try { pendingAbortRef.current?.(); } catch { /* ignore */ }
      try { audioElRef.current?.pause(); } catch { /* ignore */ }
      if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } }
    };
  }, []);

  useEffect(() => { playbackState.isPlaying = isPlaying; }, [isPlaying]);

  // 切后台 / 页面隐藏时立即保存进度
  useEffect(() => {
    const saveOnHide = () => {
      if (playingRef.current && wordsRef.current.length > 0) {
        dualSaveSync(wordsRef.current, idxRef.current, unitNameRef.current, bookIdRef.current, unitIdRef.current, bookLevelRef.current);
      }
    };
    const onVisHide = () => {
      if (document.visibilityState === 'hidden') saveOnHide();
    };
    document.addEventListener('visibilitychange', onVisHide);
    window.addEventListener('pagehide', saveOnHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisHide);
      window.removeEventListener('pagehide', saveOnHide);
    };
  }, []);

  // 切回前台时恢复系统语音（进程没被杀但音频被静音的情况）
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible' && playingRef.current) {
        if (ttsEngineRef.current === 'local' && window.speechSynthesis) {
          try { window.speechSynthesis.resume(); } catch { /* ignore */ }
        }
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => { enRepeatRef.current = enRepeatCount; }, [enRepeatCount]);
  useEffect(() => { cnRepeatRef.current = cnRepeatCount; }, [cnRepeatCount]);
  useEffect(() => { jaRepeatRef.current = jaRepeatCount; }, [jaRepeatCount]);
  useEffect(() => { enRateRef.current = enRate; }, [enRate]);
  useEffect(() => { cnRateRef.current = cnRate; }, [cnRate]);
  useEffect(() => { jaRateRef.current = jaRate; }, [jaRate]);
  useEffect(() => {
    ttsEngineRef.current = ttsEngine;
    if (ttsEngine === 'local') warmupVoices();
  }, [ttsEngine]);
  useEffect(() => { exampleEnRepeatRef.current = exampleEnRepeat; }, [exampleEnRepeat]);
  useEffect(() => { exampleCnRepeatRef.current = exampleCnRepeat; }, [exampleCnRepeat]);
  useEffect(() => { cycleCountRef.current = cycleCount; }, [cycleCount]);

  // startPlayback 在本回调之后定义，用 ref 打破循环依赖
  const startPlaybackRef = useRef<((words: Word[], name: string, startIndex?: number, bid?: string, uid?: string, level?: string) => void) | null>(null);

  // 恢复上次会话：只回到播放器并停在上次位置（暂停态），不自动放音，等用户点播放
  const resumeSession = useCallback(() => {
    if (!savedSession) return;
    const s = savedSession;
    if (!s.words || s.words.length === 0) { setSavedSession(null); return; }
    const nextIdx = Math.max(0, Math.min(s.words.length - 1, Number.isFinite(s.idx) ? s.idx : 0));

    // 作废旧朗读（如果有），但不要解锁音频或开始播放
    genRef.current++;
    cancelRef.current = true;
    stopCurrentVoice();
    cancelRef.current = false;

    wordsRef.current = s.words;
    idxRef.current = nextIdx;
    unitNameRef.current = s.unitName;
    bookIdRef.current = s.bookId;
    unitIdRef.current = s.unitId;
    bookLevelRef.current = s.level || '';
    playingRef.current = false;

    setTotalWords(s.words.length);
    setUnitName(s.unitName);
    setBookId(s.bookId);
    setUnitId(s.unitId);
    setCurrentIndex(nextIdx);
    setHasSession(true);
    setIsPlaying(false);
    setSpeakingType('idle');
    setSavedSession(null);
  }, [savedSession, stopCurrentVoice]);

  const dismissSavedSession = useCallback(() => {
    setSavedSession(null);
    dualClear();
  }, []);

  // 仅选中某个词显示到播放器窗口，不播放、不改变 isPlaying（供暂停态点击预览用）
  const selectWord = useCallback((idx: number) => {
    if (idx < 0 || idx >= wordsRef.current.length) return;
    idxRef.current = idx;
    setCurrentIndex(idx);
  }, []);

  const startPlayback = useCallback((words: Word[], name: string, startIndex = 0, bid = '', uid = '', level = '') => {
    // 作废旧位置仍在进行中的朗读，防止新旧声音重叠
    genRef.current++;
    cancelRef.current = true;
    stopCurrentVoice();
    cancelRef.current = false;

    // 在用户手势内解锁音频元素（系统语音也需要手势后的首次调用）
    unlockAudio();
    if (ttsEngineRef.current === 'local') {
      try { window.speechSynthesis?.resume(); } catch { /* ignore */ }
    }

    const gen = genRef.current;
    wordsRef.current = words;
    idxRef.current = startIndex;
    unitNameRef.current = name;
    bookIdRef.current = bid;
    unitIdRef.current = uid;
    bookLevelRef.current = level;
    setTotalWords(words.length);
    setUnitName(name);
    setBookId(bid);
    setUnitId(uid);
    setCurrentIndex(startIndex);
    setHasSession(true);
    setIsPlaying(true);
    setSpeakingType('idle');
    setSavedSession(null);
    playingRef.current = true;
    // 播放开始立即持久化，不等朗读完成
    dualSave(words, Math.max(0, startIndex), name, bid, uid, level);
    run(gen);
  }, [run, stopCurrentVoice, unlockAudio]);

  useEffect(() => { startPlaybackRef.current = startPlayback; }, [startPlayback]);

  const togglePlayPause = useCallback(() => {
    if (playingRef.current) {
      cancelRef.current = true;
      stopCurrentVoice();
      playingRef.current = false;
      setIsPlaying(false);
      setSpeakingType('idle');
      // 暂停时也保存当前进度
      dualSave(wordsRef.current, idxRef.current, unitNameRef.current, bookIdRef.current, unitIdRef.current, bookLevelRef.current);
    } else {
      cancelRef.current = false;
      unlockAudio();
      playingRef.current = true;
      setIsPlaying(true);
      run(genRef.current);
    }
  }, [run, stopCurrentVoice, unlockAudio]);

  const stopPlayback = useCallback(() => {
    cancelRef.current = true;
    genRef.current++;
    stopCurrentVoice();
    playingRef.current = false;
    setIsPlaying(false);
    setSpeakingType('idle');
    setHasSession(false);
    setSavedSession(null);
    dualClear();
  }, [stopCurrentVoice]);

  const currentWord = wordsRef.current[idxRef.current] || null;

  return (
    <Ctx.Provider value={{
      currentWord, currentIndex, totalWords, unitName, bookId, unitId,
      isPlaying, hasSession, speakingType, enRepeatCount, cnRepeatCount, jaRepeatCount, enRate, cnRate, jaRate, ttsEngine,
      exampleEnRepeat, exampleCnRepeat, cycleCount,
      startPlayback, speakWordOnce, speakPromptOnce, stopSpeech, selectWord, togglePlayPause, stopPlayback,
      setEnRepeatCount, setCnRepeatCount, setJaRepeatCount, setEnRate, setCnRate, setJaRate, setTtsEngine,
      setExampleEnRepeat, setExampleCnRepeat, setCycleCount,
      savedSession, resumeSession, dismissSavedSession,
    }}>
      {children}
    </Ctx.Provider>
  );
}

export function usePlayback() { return useContext(Ctx); }
