import React, { useEffect, useState } from 'react';
import { useAppState } from '../AppContext';
import { saveSettings, getDailyUsage } from '../db';
import type { DailyUsage } from '../db';

interface Props {
  onBooksClick: () => void;
  onFavoritesClick: () => void;
}

function fmtDuration(sec: number): string {
  const s = Math.floor(sec);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return mm ? `${h} 小时 ${mm} 分` : `${h} 小时`;
}

function fmtShort(sec: number): string {
  const s = Math.floor(sec);
  if (s < 60) return `${s}秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}分`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return mm ? `${h}时${mm}分` : `${h}时`;
}

const WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];
/** 柱状图绘图区高度（px），与 .usage-chart 的 CSS 高度保持一致 */
const USAGE_BAR_AREA = 156;

function dayWeekday(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
}

function dayMonthDate(day: string): string {
  const [, m, d] = day.split('-');
  return `${Number(m)}/${Number(d)}`;
}

export default function SettingsScreen({ onBooksClick, onFavoritesClick }: Props) {
  const { settings, refresh, storageMode } = useAppState();

  const [usage, setUsage] = useState<DailyUsage[]>([]);
  useEffect(() => {
    const load = () => { getDailyUsage(7).then(setUsage).catch(() => {}); };
    load();
    const onVis = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('usage-updated', load);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('usage-updated', load);
    };
  }, []);

  const todayKey = usage.length ? usage[usage.length - 1].day : '';
  const todaySeconds = usage.length ? usage[usage.length - 1].seconds : 0;
  const maxSeconds = usage.reduce((mx, u) => Math.max(mx, u.seconds), 0);
  const fullSeconds = Math.max(maxSeconds * 1.15, 1);

  const save = async (patch: Partial<typeof settings>) => {
    await saveSettings({ ...settings, ...patch });
    refresh();
  };

  return (
    <div className="screen settings-screen">
      <h1 className="header-title" style={{ marginBottom: 20 }}>设置</h1>

      {/* 学习时长 */}
      <div className="section-title">学习时长</div>
      <div className="card setting-card">
        <div className="usage-head">
          <div>
            <div className="usage-today-label">今日学习时长</div>
            <div className="usage-today-value">{fmtDuration(todaySeconds)}</div>
          </div>
        </div>

        <div className="usage-chart">
          <div className="usage-grid">
            {[0.25, 0.5, 0.75, 1].map(p => (
              <div key={p} className="usage-gline" style={{ top: `${(1 - p) * 100}%` }}>
                {p === 1 && <span>{fmtShort(fullSeconds)}</span>}
              </div>
            ))}
          </div>
          {usage.map(u => {
            const isToday = u.day === todayKey;
            const h = u.seconds > 0
              ? Math.max(4, (u.seconds / fullSeconds) * (USAGE_BAR_AREA - 22))
              : 4;
            return (
              <div key={u.day} className={`usage-col${isToday ? ' today' : ''}`}>
                <div className="usage-col-val">{u.seconds > 0 ? fmtShort(u.seconds) : ''}</div>
                <div className="usage-col-wrap">
                  <div
                    className={`usage-col-bar${u.seconds > 0 ? '' : ' empty'}`}
                    style={{ height: `${h}px` }}
                  />
                </div>
              </div>
            );
          })}
        </div>

        <div className="usage-axis">
          {usage.map(u => {
            const isToday = u.day === todayKey;
            return (
              <div key={u.day} className={`usage-x${isToday ? ' today' : ''}`}>
                <span>{isToday ? '今天' : `周${WEEK_CN[dayWeekday(u.day)]}`}</span>
                <span className="d">{dayMonthDate(u.day)}</span>
              </div>
            );
          })}
        </div>

        <div className="usage-foot">
          停留在播放器界面时计时，后台播放音频也计入；柱高代表当天时长，橙柱为今天。仅保留最近 7 天，全部保存在本机。
        </div>
      </div>

      {/* 外观 */}
      <div className="section-title">外观</div>
      <div className="card setting-card">
        <div className="day-mode-row">
          <div>
            <div className="setting-label">白天模式</div>
            <div className="setting-desc" style={{ marginBottom: 0 }}>播放器与词条切换为浅色配色，适合白天或强光下阅读</div>
          </div>
          <button
            className={`day-switch ${settings.dayMode ? 'on' : ''}`}
            onClick={() => save({ dayMode: !settings.dayMode })}
            aria-pressed={settings.dayMode}
          >
            <span className="day-switch-knob" />
          </button>
        </div>
      </div>

      {/* 手势操作 */}
      <div className="section-title">手势操作</div>
      <div className="card setting-card">
        <div className="day-mode-row">
          <div>
            <div className="setting-label">上下滑动翻词</div>
            <div className="setting-desc" style={{ marginBottom: 0 }}>开启后，在听力页播放器区域向上滑切换下一个单词、向下滑切换上一个单词（默认关闭，防止误触）</div>
          </div>
          <button
            className={`day-switch ${settings.swipeNav ? 'on' : ''}`}
            onClick={() => save({ swipeNav: !settings.swipeNav })}
            aria-pressed={settings.swipeNav}
          >
            <span className="day-switch-knob" />
          </button>
        </div>
      </div>

      {/* 朗读设置 */}
      <div className="section-title">朗读设置</div>
      <div className="card setting-card" style={{ padding: '10px 14px', background: '#FFF8F3' }}>
        <div className="setting-desc" style={{ marginBottom: 0, lineHeight: 1.7 }}>
          朗读顺序：<strong>英语单词 → 日语单词 → 中文释义 → 英语例句 → 中文例句释义</strong>（日语仅在考研红宝书、托业词汇中带标注的词上朗读）
        </div>
      </div>
      <div className="card setting-card">
        <div className="setting-label">英文单词朗读次数 🇬🇧</div>
        <div className="setting-desc">每个单词英文发音的朗读次数。当前：{settings.enRepeatCount} 次</div>
        <div className="repeat-row">
          {[1, 2, 3, 5].map(n => (
            <button
              key={n}
              className={`repeat-opt ${settings.enRepeatCount === n ? 'active' : ''}`}
              onClick={() => save({ enRepeatCount: n })}
            >×{n}</button>
          ))}
        </div>
      </div>

      <div className="card setting-card">
        <div className="setting-label">中文释义朗读次数 🇨🇳</div>
        <div className="setting-desc">每个单词中文释义的朗读次数，设为 0 则略过释义。当前：{settings.cnRepeatCount} 次</div>
        <div className="repeat-row">
          {[0, 1, 2, 3, 5].map(n => (
            <button
              key={n}
              className={`repeat-opt ${settings.cnRepeatCount === n ? 'active' : ''}`}
              onClick={() => save({ cnRepeatCount: n })}
            >×{n}</button>
          ))}
        </div>
      </div>

      <div className="card setting-card">
        <div className="setting-label">日语单词朗读次数 🇯🇵</div>
        <div className="setting-desc">仅考研红宝书、托业词汇中带日语标注的单词生效，设为 0 则略过日语。当前：{settings.jaRepeatCount} 次</div>
        <div className="repeat-row">
          {[0, 1, 2, 3].map(n => (
            <button
              key={n}
              className={`repeat-opt ${settings.jaRepeatCount === n ? 'active' : ''}`}
              onClick={() => save({ jaRepeatCount: n })}
            >×{n}</button>
          ))}
        </div>
      </div>

      <div className="card setting-card">
        <div className="setting-label">英文朗读速度 🇬🇧</div>
        <div className="setting-desc">当前：{settings.enRate === 1.0 ? '正常' : settings.enRate.toFixed(2) + '×'}</div>
        <div className="repeat-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {[0.5, 0.75, 1.0, 1.25, 1.5].map(r => (
            <button
              key={r}
              className={`repeat-opt ${settings.enRate === r ? 'active' : ''}`}
              onClick={() => save({ enRate: r })}
            >{r}×</button>
          ))}
        </div>
      </div>

      <div className="card setting-card">
        <div className="setting-label">中文朗读速度 🇨🇳</div>
        <div className="setting-desc">当前：{settings.cnRate === 1.0 ? '正常' : settings.cnRate.toFixed(2) + '×'}</div>
        <div className="repeat-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {[0.75, 1.0, 1.25, 1.5, 2.0].map(r => (
            <button
              key={r}
              className={`repeat-opt ${settings.cnRate === r ? 'active' : ''}`}
              onClick={() => save({ cnRate: r })}
            >{r}×</button>
          ))}
        </div>
      </div>

      <div className="card setting-card">
        <div className="setting-label">日语朗读速度 🇯🇵</div>
        <div className="setting-desc">当前：{settings.jaRate === 1.0 ? '正常' : settings.jaRate.toFixed(2) + '×'}</div>
        <div className="repeat-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {[0.75, 1.0, 1.25, 1.5, 2.0].map(r => (
            <button
              key={r}
              className={`repeat-opt ${settings.jaRate === r ? 'active' : ''}`}
              onClick={() => save({ jaRate: r })}
            >{r}×</button>
          ))}
        </div>
      </div>

      <div className="card setting-card">
        <div className="setting-label">例句英文朗读次数 🇬🇧</div>
        <div className="setting-desc">每个例句英文发音的朗读次数，0 表示关闭（不朗读）。当前：{settings.exampleEnRepeat} 次</div>
        <div className="repeat-row">
          {[0, 1, 2, 3].map(n => (
            <button
              key={n}
              className={`repeat-opt ${settings.exampleEnRepeat === n ? 'active' : ''}`}
              onClick={() => save({ exampleEnRepeat: n })}
            >×{n}</button>
          ))}
        </div>
      </div>

      <div className="card setting-card">
        <div className="setting-label">例句中文朗读次数 🇨🇳</div>
        <div className="setting-desc">每个例句中文翻译的朗读次数，0 表示关闭（不朗读）。当前：{settings.exampleCnRepeat} 次</div>
        <div className="repeat-row">
          {[0, 1, 2, 3].map(n => (
            <button
              key={n}
              className={`repeat-opt ${settings.exampleCnRepeat === n ? 'active' : ''}`}
              onClick={() => save({ exampleCnRepeat: n })}
            >×{n}</button>
          ))}
        </div>
      </div>

      <div className="card setting-card">
        <div className="setting-label">整体循环次数</div>
        <div className="setting-desc">每个单词（含释义、例句）一轮朗读的重复次数。当前：{settings.cycleCount} 次</div>
        <div className="repeat-row">
          {[1, 2, 3, 5].map(n => (
            <button
              key={n}
              className={`repeat-opt ${settings.cycleCount === n ? 'active' : ''}`}
              onClick={() => save({ cycleCount: n })}
            >×{n}</button>
          ))}
        </div>
      </div>

      <div className="card setting-card">
        <div className="setting-label">语音合成引擎</div>
        <div className="setting-desc">
          {settings.ttsEngine === 'online'
            ? '当前：在线语音（需联网；英文用有道词典发音，中文/日文用微软 Edge 自然音色，失败自动切换线路与系统语音）'
            : '当前：系统语音（离线，使用设备自带 TTS 引擎；需系统安装英文、中文与日语语音包）'}
        </div>
        <div className="repeat-row" style={{ marginTop: 8 }}>
          <button
            className={`repeat-opt ${settings.ttsEngine === 'online' ? 'active' : ''}`}
            onClick={() => save({ ttsEngine: 'online' })}
          >在线语音</button>
          <button
            className={`repeat-opt ${settings.ttsEngine === 'local' ? 'active' : ''}`}
            onClick={() => save({ ttsEngine: 'local' })}
          >系统语音</button>
        </div>
      </div>

      {/* TTS 语音提示 */}
      <div className="section-title">语音提示</div>
      <div className="card setting-card" style={{
        background: '#fef9c3',
        border: '1px solid #facc15',
        padding: '12px 14px',
      }}>
        <div className="setting-desc" style={{ lineHeight: 1.8, marginBottom: 0 }}>
          <span style={{ color: '#92400e' }}>
            <strong>如听不到声音：</strong>1. 在线语音需要联网（日语/中文优先使用微软 Edge 音色，需能访问 jcongyuanjp.study），失败会自动改用有道/Google 或系统语音。2. 安卓（vivo/小米等）在设置中搜索<strong>「文字转语音输出」</strong>，iPhone 搜索<strong>「朗读内容」</strong>，确认已安装英文、中文与日语语音。3. 媒体音量是否打开、是否处于静音模式。4. 仍无声请<strong>重启设备</strong>或换浏览器打开。
          </span>
        </div>
      </div>

      {/* 快速跳转 */}
      <div className="section-title">快速入口</div>
      <div className="card setting-card">
        <div className="import-row" onClick={onBooksClick}>
          <span className="import-icon">📚</span>
          <div>
            <div className="import-title">词单浏览</div>
            <div className="import-desc">查看并选择内置词单单元</div>
          </div>
        </div>
        <div className="import-row" onClick={onFavoritesClick} style={{ marginTop: 12 }}>
          <span className="import-icon">★</span>
          <div>
            <div className="import-title">我的收藏</div>
            <div className="import-desc">管理收藏、文件夹与 Anki 式记忆复习</div>
          </div>
        </div>
      </div>

      {/* 关于 */}
      <div className="section-title">关于</div>
      <div className="card setting-card">
        <div className="setting-label">英语随身听 v1.0.0</div>
        <div className="setting-desc" style={{ marginTop: 8, lineHeight: 1.8 }}>
          专为英语学习设计的随身听应用，本地离线可用。
        </div>
        <div className="setting-desc" style={{ lineHeight: 1.8, marginBottom: 4 }}>
          · 内置《大学英语六级词汇》2345 词、《托福绿宝书》4127 词、《考研红宝书》6105 词、《托业词汇本领书》1191 词、《柯林斯星级词汇》7956 词<br />
          · 分单元循环播放，支持收藏、文件夹分类与注释<br />
          · 考研红宝书 / 托业词汇带日语词与假名标注，朗读顺序：英 → 日 → 中 → 英例句 → 中例句<br />
          · 底部「记忆」Tab：Anki 式间隔复习，可从任意词书/单元或收藏学习（先回忆→显示答案→重复/认识/简单，简单即取消收藏）<br />
          · 英文 / 中文 / 日文朗读次数与语速独立调节<br />
          · 无需登录，数据保存在本机（{storageMode === 'idb' ? 'IndexedDB' : storageMode === 'local' ? 'localStorage' : '仅本次会话内存'}）
          <br />· 点底部「同步」按钮即可在多台设备间合并数据（需联网）
        </div>
        {storageMode === 'memory' && (
          <div className="setting-desc" style={{ color: '#b45309', lineHeight: 1.8 }}>
            ⚠️ 当前预览窗口禁止本地存储，收藏/进度仅本次打开有效。想要长期保存，请用电脑或手机浏览器直接打开本 HTML 文件。
          </div>
        )}
        <div className="setting-desc" style={{ marginTop: 4 }}>
          词库来源：新东方六级词汇（旧版）/ Anki 托福绿宝书乱序版 / Anki 2024 考研红宝书 / Anki 新托业词汇本领书 / Collins 星级词表（已扣除考研、托业重复词）
        </div>
      </div>
    </div>
  );
}
