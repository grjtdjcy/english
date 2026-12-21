import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// ── 旧内核浏览器 polyfill：crypto.randomUUID（收藏/文件夹/注释的 id 生成需要）──
if (typeof crypto !== 'undefined' && typeof crypto.randomUUID !== 'function') {
  try {
    crypto.randomUUID = function () {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const h = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    } as typeof crypto.randomUUID;
  } catch { /* ignore */ }
}

// ── 全局错误提示：未捕获错误直接显示到页面，避免“黑屏无从排查” ──
function showFatal(msg: string) {
  try {
    let el = document.getElementById('fatal-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'fatal-banner';
      el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;background:#7f1d1d;color:#fff;font:12px/1.6 monospace;padding:12px;white-space:pre-wrap;word-break:break-all;';
      document.body.appendChild(el);
    }
    el.textContent = '⚠ ' + msg;
  } catch { /* ignore */ }
}
window.addEventListener('error', (e) => {
  const err = e.error || e.message;
  if (err) showFatal(String(err));
});
window.addEventListener('unhandledrejection', (e) => {
  const r: unknown = e.reason;
  showFatal('UnhandledRejection: ' + String((r && (r as Error).message) || r));
});

// ── 错误边界：渲染/生命周期抛错时显示可读信息，避免整树卸载后黑屏 ──
class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error('[ErrorBoundary]', error);
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 16, color: '#fff', background: '#1A1A2E', minHeight: '100vh', fontFamily: 'monospace', fontSize: 14, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
          <h3 style={{ color: '#f87171' }}>应用出错（可截图反馈）</h3>
          <p>{String(this.state.error.message || this.state.error)}</p>
          <button style={{ marginTop: 12, padding: '8px 16px' }} onClick={() => location.reload()}>重新加载</button>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
