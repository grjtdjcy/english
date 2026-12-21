// 把 vite 构建产物 dist/index.html 里的 JS / CSS 全部内联，生成可单文件打开的离线 HTML
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');

let html = fs.readFileSync(path.join(dist, 'index.html'), 'utf-8');

// 内联 CSS
html = html.replace(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_m, href) => {
  const file = path.join(dist, href.replace(/^\.\//, '').replace(/^\//, ''));
  const css = fs.readFileSync(file, 'utf-8').replace(/<\/style>/gi, '<\\/style>');
  return `<style>${css}</style>`;
});

// 内联 JS
html = html.replace(/<script[^>]+src="([^"]+)"[^>]*><\/script>/g, (_m, src) => {
  const file = path.join(dist, src.replace(/^\.\//, '').replace(/^\//, ''));
  const js = fs.readFileSync(file, 'utf-8').replace(/<\/script>/gi, '<\\/script>');
  return `<script type="module">${js}</script>`;
});

fs.writeFileSync(path.join(dist, 'index.html'), html, 'utf-8');

// 同步一份到项目根目录，方便直接在 WorkBuddy 里打开
const outRoot = path.resolve(root, '英语随身听.html');
fs.writeFileSync(outRoot, html, 'utf-8');
console.log('single-file html:', (html.length / 1024 / 1024).toFixed(2), 'MB');
console.log('->', path.join(dist, 'index.html'));
console.log('->', outRoot);
