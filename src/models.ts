// 例句（英文原句 + 中文译文）
export interface ExampleSentence {
  en: string;
  zh: string;
}

// 单词数据模型
export interface Word {
  word: string;
  /** 美式音标（不含两侧斜杠），如 ˈkænsl */
  phonetic: string;
  /** 中文释义 */
  meaning: string;
  /** 词性，如 vt / n / adj，可多个用 / 分隔 */
  pos: string;
  examples?: ExampleSentence[];
  /** 词书自带的助记/搭配/派生/真题等，展示在「注释」弹窗中 */
  notes?: string[];
  /** 日语对应词（仅考研红宝书、托业词汇等有日语标注的词书） */
  ja?: string;
  /** 日语假名读音（平假名/片假名） */
  jaKana?: string;
}

export interface Unit {
  id: string;
  name: string;
  words: Word[];
}

export interface Book {
  id: string;
  name: string;
  level: string;
  levelName: string;
  description: string;
  units: Unit[];
}

// 收藏的单词
export interface FavoriteWord extends Word {
  id: string;
  bookId: string;
  bookName: string;
  unitId: string;
  unitName: string;
  folderId: string | null;
  favoritedAt: number;
  /** 最近修改时间（移动分组、复习评分等），用于多端合并 */
  updatedAt?: number;
  /** Anki 式记忆复习进度（认识/重复调度） */
  srs?: ReviewSchedule;
}

/** 收藏单词的记忆复习状态 */
export interface ReviewSchedule {
  /** 已评「认识」的次数 */
  reps: number;
  /** 评「不认识/重复」的次数 */
  lapses: number;
  /** 下次复习间隔（天） */
  interval: number;
  /** 难度系数（Anki ease，初始 2.5） */
  ease: number;
  /** 下次到期时间（毫秒时间戳） */
  due: number;
  /** 最近一次复习时间 */
  lastReviewedAt?: number;
}

// 单词注释（用户自己写的笔记）
export interface WordNote {
  id: string;
  word: string;
  phonetic: string;
  bookId: string;
  unitId: string;
  content: string;
  updatedAt: number;
}

// 收藏文件夹
export interface FavoriteFolder {
  id: string;
  name: string;
  color: string;
  createdAt: number;
}

// 语音引擎：online = 在线语音（有道/百度，失败自动回退系统语音）；local = 浏览器/系统自带语音
export type TtsEngine = 'online' | 'local';

// 应用设置
export interface AppSettings {
  key?: string;
  /** 英文单词朗读次数 */
  enRepeatCount: number;
  /** 中文释义朗读次数，0=不读 */
  cnRepeatCount: number;
  /** 日语单词朗读次数，0=不读（仅对带日语标注的词生效） */
  jaRepeatCount: number;
  enRate: number;
  cnRate: number;
  /** 日语朗读语速 */
  jaRate: number;
  ttsEngine: TtsEngine;
  /** 例句显示开关，控制播放器展开状态 */
  showExamples: boolean;
  /** 例句英文朗读次数，0=关闭 */
  exampleEnRepeat: number;
  /** 例句中文朗读次数，0=关闭 */
  exampleCnRepeat: number;
  /** 整体循环次数 */
  cycleCount: number;
  /** 白天模式：播放器与词条切换为浅色配色 */
  dayMode: boolean;
  /** 上下滑动翻词开关：开启后可在播放器区域上下滑动切换上一个/下一个单词（默认关，防止误触） */
  swipeNav: boolean;
  /** 播放器单词卡片是否显示音标 */
  showPhonetic: boolean;
}
