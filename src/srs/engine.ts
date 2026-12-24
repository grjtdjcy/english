// Anki 式记忆引擎（SM-2-lite）：纯函数，不依赖 React/DOM，便于测试与复用。
// 规则参考 Anki 默认调度器：
//  - 状态机：New → Learning(1m 10m) → Review（≥1 天后）→ 忘记进入 Relearning(10m) → 回 Review
//  - 认识(Good)：Review 间隔 = max(I+1, round(I × ease))，新词/学习完成转 1 天
//  - 简单(Easy)：ease +0.15，间隔再 × 1.3（Anki easy bonus），同时界面层会取消收藏
//  - 忘记(Again)：Review 时 ease −0.20（下限 1.3）、lapses +1、进重学；学习/重学阶段不扣 ease、不计 lapse
//  - 所有到期时间归一到「逻辑日」：凌晨 4 点换日；fuzz ±5% 打散批量到期
import type { SrsCard, SrsGrade, SrsLog, SrsSettings, SrsState, Word } from '../models';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MINUTE_MS = 60 * 1000;
/** 逻辑日换日时刻（本地时间 4:00，Anki 默认） */
export const DAY_CUTOFF_HOUR = 4;
export const DEFAULT_SRS_SETTINGS: SrsSettings = {
  newPerDay: 10,
  maxReviews: 100,
  learnSteps: [1, 10],
  relearnSteps: [10],
  easyUnfavorite: true,
};

export function cardKey(word: string): string {
  return String(word || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** 逻辑日的开始时刻（当天凌晨 4 点；比当前时间晚则算前一天） */
export function logicalDayStart(now: number = Date.now()): number {
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), DAY_CUTOFF_HOUR, 0, 0, 0).getTime();
  return start > now ? start - DAY_MS : start;
}

/** 逻辑日的 YYYY-MM-DD 键 */
export function logicalDayKey(now: number = Date.now()): string {
  const d = new Date(logicalDayStart(now));
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 逻辑日序号（用于按天统计新卡/复习数） */
export function logicalDayNumber(now: number = Date.now()): number {
  return Math.floor(logicalDayStart(now) / DAY_MS);
}

/** 把某时刻归到它所在的逻辑日 4:00 */
function dayOf(ms: number): number {
  return logicalDayStart(ms);
}

/** fuzz：±5%，小间隔不 fuzz（Anki 对 3 天以上才打散） */
function fuzzInterval(ivl: number, rng: () => number): number {
  if (ivl < 3) return ivl;
  const f = Math.round(ivl * (0.95 + rng() * 0.1));
  return Math.max(ivl - 1, Math.min(ivl + 1, f));
}

function makeRng(seed = 20261225): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 新建一张新卡 */
export function newCard(word: Word, bookId: string, bookName: string, unitId: string, unitName: string, now = Date.now()): SrsCard {
  return {
    key: cardKey(word.word),
    word,
    bookId,
    bookName,
    unitId,
    unitName,
    state: 'new',
    interval: 0,
    ease: 2.5,
    due: now,
    step: 0,
    reps: 0,
    lapses: 0,
    againCount: 0,
    updatedAt: now,
  };
}

/** 把旧的 FavoriteWord.srs（第一版复习数据）迁移成 SrsCard */
export function cardFromLegacy(srs: NonNullable<import('../models').FavoriteWord['srs']>, word: Word, bookId: string, bookName: string, unitId: string, unitName: string, now = Date.now()): SrsCard {
  const state: SrsState = srs.interval >= 1 ? 'review' : 'learning';
  return {
    key: cardKey(word.word),
    word,
    bookId,
    bookName,
    unitId,
    unitName,
    state,
    interval: srs.interval >= 1 ? srs.interval : 0,
    ease: srs.ease && srs.ease > 0 ? srs.ease : 2.5,
    due: srs.due || now,
    step: 0,
    reps: srs.reps || 0,
    lapses: srs.lapses || 0,
    againCount: srs.lapses || 0,
    lastReviewedAt: srs.lastReviewedAt,
    updatedAt: now,
  };
}

export interface GradeOutcome {
  card: SrsCard;
  log: SrsLog;
  /** 给界面显示的三键预测间隔文案 */
  labels: { again: string; good: string; easy: string };
}

function fmtMinutes(min: number): string {
  if (min < 60) return `${min} 分钟`;
  if (min < 1440) return `${Math.round(min / 60)} 小时`;
  return `${Math.round(min / 1440)} 天`;
}

/** 预测：对同一张卡按三种评分分别算出的下一次间隔文案 */
export function previewIntervals(card: SrsCard, settings: SrsSettings = DEFAULT_SRS_SETTINGS): { again: string; good: string; easy: string } {
  const learn = settings.learnSteps.length ? settings.learnSteps : [1, 10];
  const relearn = settings.relearnSteps.length ? settings.relearnSteps : [10];
  if (card.state === 'new') {
    const goodStep = card.step + 1;
    const good = goodStep >= learn.length ? '1 天后' : `${fmtMinutes(learn[goodStep])} 后`;
    return { again: `${fmtMinutes(learn[0])} 后`, good, easy: '4 天后' };
  }
  if (card.state === 'learning') {
    const goodStep = card.step + 1;
    const good = goodStep >= learn.length ? '1 天后' : `${fmtMinutes(learn[goodStep])} 后`;
    return { again: `${fmtMinutes(learn[0])} 后`, good, easy: '4 天后' };
  }
  if (card.state === 'relearning') {
    return { again: `${fmtMinutes(relearn[0])} 后`, good: '1 天后', easy: '4 天后' };
  }
  // review
  const base = Math.max(card.interval * card.ease, card.interval + 1);
  const good = Math.round(base);
  const easy = Math.round(base * 1.3 * 1.05);
  return { again: `${fmtMinutes(relearn[0])} 后`, good: `${good} 天后`, easy: `${easy} 天后` };
}

/** 对卡片评分：返回新卡片 + 日志 + 三键预测文案 */
export function gradeCard(card: SrsCard, grade: SrsGrade, now = Date.now(), settings: SrsSettings = DEFAULT_SRS_SETTINGS, rng: () => number = Math.random): GradeOutcome {
  const labels = previewIntervals(card, settings);
  const learn = settings.learnSteps.length ? settings.learnSteps : [1, 10];
  const relearn = settings.relearnSteps.length ? settings.relearnSteps : [10];
  const c: SrsCard = { ...card };
  const intervalBefore = c.interval;
  let intervalAfter = c.interval;
  const todayEnd = dayOf(now);

  if (c.state === 'new' || c.state === 'learning') {
    if (grade === 'again') {
      // 学习阶段失败：回到第一步，不扣 ease、不计 lapse
      c.state = 'learning';
      c.step = 0;
      c.againCount = (c.againCount || 0) + 1;
      c.due = now + learn[0] * MINUTE_MS;
    } else if (grade === 'good') {
      const nextStep = (c.state === 'new' ? 0 : c.step) + 1;
      if (nextStep >= learn.length) {
        c.state = 'review';
        c.interval = 1;
        c.step = 0;
        c.due = dayOf(now) + DAY_MS;
        intervalAfter = 1;
      } else {
        c.state = 'learning';
        c.step = nextStep;
        c.due = now + learn[nextStep] * MINUTE_MS;
      }
    } else {
      // easy：直接毕业，4 天，ease +0.15
      c.state = 'review';
      c.step = 0;
      c.ease = Math.min(3.5, (c.ease || 2.5) + 0.15);
      c.interval = 4;
      c.due = dayOf(now) + 4 * DAY_MS;
      intervalAfter = 4;
    }
  } else if (c.state === 'relearning') {
    if (grade === 'again') {
      c.state = 'relearning';
      c.step = 0;
      c.againCount = (c.againCount || 0) + 1;
      c.due = now + relearn[0] * MINUTE_MS;
    } else if (grade === 'good') {
      const nextStep = c.step + 1;
      if (nextStep >= relearn.length) {
        c.state = 'review';
        c.step = 0;
        c.interval = Math.max(1, c.interval); // 重学完成：回到原间隔（至少 1 天）
        c.due = dayOf(now) + c.interval * DAY_MS;
        intervalAfter = c.interval;
      } else {
        c.step = nextStep;
        c.due = now + relearn[nextStep] * MINUTE_MS;
      }
    } else {
      c.state = 'review';
      c.step = 0;
      c.ease = Math.min(3.5, (c.ease || 2.5) + 0.15);
      c.interval = Math.max(2, Math.round(Math.max(1, c.interval) * 1.3));
      c.due = dayOf(now) + c.interval * DAY_MS;
      intervalAfter = c.interval;
    }
  } else {
    // review
    const ease = Math.max(1.3, c.ease || 2.5);
    if (grade === 'again') {
      c.againCount = (c.againCount || 0) + 1;
      c.lapses = (c.lapses || 0) + 1;
      c.ease = Math.max(1.3, ease - 0.2);
      c.state = 'relearning';
      c.step = 0;
      c.interval = 0;
      c.due = now + relearn[0] * MINUTE_MS;
      intervalAfter = 0;
    } else if (grade === 'good') {
      const next = Math.max(c.interval + 1, Math.round(c.interval * ease));
      c.interval = Math.max(1, next);
      c.due = dayOf(now) + fuzzInterval(c.interval, rng) * DAY_MS;
      intervalAfter = c.interval;
    } else {
      c.ease = Math.min(3.5, ease + 0.15);
      const next = Math.max(c.interval + 1, Math.round(c.interval * c.ease * 1.3));
      c.interval = Math.max(1, next);
      c.due = dayOf(now) + fuzzInterval(c.interval, rng) * DAY_MS;
      intervalAfter = c.interval;
    }
  }
  if (grade !== 'again') {
    c.reps = (c.reps || 0) + 1;
  }
  c.lastReviewedAt = now;
  c.updatedAt = now;
  const log: SrsLog = {
    id: `${now}-${c.key}`,
    key: c.key,
    word: c.word.word,
    grade,
    state: card.state,
    day: logicalDayKey(now),
    at: now,
    intervalBefore,
    intervalAfter,
  };
  return { card: c, log, labels };
}

/** 卡片是否今天可学（新卡 / 到期 / 学习步骤到点） */
export function isDueToday(card: SrsCard, now = Date.now()): boolean {
  if (card.suspended) return false;
  if (card.buried) return false;
  if (card.state === 'new') return true;
  if (card.state === 'learning' || card.state === 'relearning') return card.due <= now + 20 * MINUTE_MS;
  return card.due <= dayOf(now) + DAY_MS - 1; // 逻辑日到期
}

/** 按逻辑日统计某天的新卡/复习数量（用于每日上限） */
export function countToday(logs: SrsLog[], now = Date.now()): { newCount: number; reviewCount: number } {
  const day = logicalDayKey(now);
  let newCount = 0;
  let reviewCount = 0;
  for (const l of logs) {
    if (l.day !== day) continue;
    if (l.state === 'new' || l.state === 'learning') newCount++;
    else reviewCount++;
  }
  return { newCount, reviewCount };
}

/** 逻辑日归档：把过期的 buried 在新的一天自动解除 */
export function unburyOnNewDay(cards: Record<string, SrsCard>, now = Date.now()): boolean {
  const today = logicalDayKey(now);
  let changed = false;
  for (const c of Object.values(cards)) {
    if (c.buried && !c.suspended && (c as SrsCard & { buriedDay?: string }).buriedDay !== today) {
      // 只在卡片自带的 buriedDay 不是今天时解除
      c.buried = false;
      changed = true;
    }
  }
  return changed;
}

/** 给卡片打埋藏标记（当天不再出现） */
export function buryCard(card: SrsCard, now = Date.now()): SrsCard {
  return { ...card, buried: true, updatedAt: now } as SrsCard;
}

export function suspendCard(card: SrsCard, now = Date.now()): SrsCard {
  return { ...card, suspended: true, updatedAt: now } as SrsCard;
}

export function unsuspendCard(card: SrsCard, now = Date.now()): SrsCard {
  return { ...card, suspended: false, updatedAt: now } as SrsCard;
}

export function resetCard(card: SrsCard, now = Date.now()): SrsCard {
  return { ...card, state: 'new', interval: 0, ease: 2.5, due: now, step: 0, reps: 0, lapses: 0, againCount: 0, buried: false, suspended: false, updatedAt: now };
}

/** 未来 N 天的到期预测（按逻辑日） */
export function forecastDue(cards: SrsCard[], days = 14, now = Date.now()): number[] {
  const start = dayOf(now);
  const out = new Array(days).fill(0);
  for (const c of cards) {
    if (c.suspended || c.buried) continue;
    if (c.state === 'new' || c.state === 'learning' || c.state === 'relearning') continue;
    const idx = Math.floor((c.due - start) / DAY_MS);
    if (idx >= 0 && idx < days) out[idx]++;
  }
  return out;
}

export { makeRng };
