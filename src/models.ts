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
  /** 最近修改时间（移动分组等），用于多端合并 */
  updatedAt?: number;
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
  enRate: number;
  cnRate: number;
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
