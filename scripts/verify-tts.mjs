import { chromium } from 'playwright-core';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const file = path.resolve(import.meta.dirname, '..', '英语随身听.html');
const url = pathToFileURL(file).href;
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' -> ' + detail : ''}`);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const dec = (u) => decodeURIComponent(u);

// ═══ 1) 考研红宝书：日语标注 + 5 段 TTS 顺序（日语用 Edge 自然音色，不用百度日语）═══
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  const reqs = [];
  page.on('request', r => { const u = r.url(); if (/youdao|baidu|jcongyuanjp|translate\.google/.test(u)) reqs.push(dec(u)); });
  await page.goto(url);
  await sleep(1000);
  await page.locator('.book-card', { has: page.locator('.book-name', { hasText: /^考研红宝书$/ }) }).click();
  await sleep(300);
  await page.locator('.unit-card').first().click();
  await sleep(500);

  const jaRow = page.locator('.now-ja-row');
  check('考研词显示日语行（词+假名）', await jaRow.count() === 1 && (await page.locator('.now-ja-word').innerText()).length > 0 && (await page.locator('.now-ja-kana').innerText()).length > 0,
    (await jaRow.innerText().catch(() => '')).replace(/\n/g, ' '));
  const jaKana = await page.locator('.now-ja-kana').innerText();
  const chips = await page.locator('.chip-row').innerText();
  check('播放器出现 日× 与 JA 控件', /日×1/.test(chips) && /JA1×/.test(chips), chips.replace(/\n/g, ' '));

  // 等待 5 段请求出现并校验顺序
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 30000) {
      const rs = reqs.slice();
      const i0 = rs.findIndex(u => /audio=/.test(u));
      const i1 = rs.findIndex((u, i) => i > i0 && /le=jap|lan=jp|ja-JP-NanamiNeural/.test(u));
      const i2 = rs.findIndex((u, i) => i > i1 && /(voice=zh-CN-XiaoxiaoNeural|baidu.*lan=zh)/.test(u));
      const i3 = rs.findIndex((u, i) => i > i2 && /(youdao.*audio=|baidu.*lan=en|voice=en-US)/.test(u));
      const i4 = rs.findIndex((u, i) => i > i3 && /(voice=zh-CN-XiaoxiaoNeural|baidu.*lan=zh)/.test(u));
      const ok = i0 >= 0 && i1 > i0 && i2 > i1 && i3 > i2 && i4 > i3;
      if (ok || Date.now() - t0 >= 29500) {
        check('朗读顺序：英→日→中→英例句→中例句', ok, [i0, i1, i2, i3, i4].map(i => i >= 0 ? rs[i].slice(0, 48) : 'MISSING').join(' || '));
        if (ok) {
          check('日语段走 Edge 自然音色（非百度日语）', /jcongyuanjp.*ja-JP-NanamiNeural/.test(rs[i1]) && !/baidu/.test(rs[i1]), rs[i1].slice(0, 100));
          check('日语段读的是假名', dec(rs[i1]).includes(jaKana), jaKana);
        }
        break;
      }
      await sleep(300);
    }
  }
  const setTxt = await (async () => {
    await page.locator('.back-btn-light').click(); await sleep(200);
    await page.locator('.back-btn').click(); await sleep(200);
    await page.locator('.tab', { hasText: '设置' }).click(); await sleep(300);
    return page.locator('.settings-screen').innerText();
  })();
  check('设置页有日语次数/语速与朗读顺序说明', setTxt.includes('日语单词朗读次数') && setTxt.includes('日语朗读速度') && setTxt.includes('英语单词 → 日语单词 → 中文释义 → 英语例句 → 中文例句释义'));
  check('无控制台报错', errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.screenshot({ path: path.join(import.meta.dirname, 'verify-tts-ja.png') });
  await ctx.close();
}

// ═══ 2) 托业有日语、六级无日语 ═══
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(url); await sleep(800);
  await page.locator('.book-card', { has: page.locator('.book-name', { hasText: /^托业词汇$/ }) }).click(); await sleep(200);
  await page.locator('.unit-card').first().click(); await sleep(400);
  check('托业词显示日语行', await page.locator('.now-ja-row').count() === 1);
  await ctx.close();
}
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(url); await sleep(800);
  await page.locator('.book-card', { has: page.locator('.book-name', { hasText: /^大学英语六级词汇$/ }) }).click(); await sleep(200);
  await page.locator('.unit-card').first().click(); await sleep(400);
  const chips = await page.locator('.chip-row').innerText();
  check('六级不显示日语行与日语控件', await page.locator('.now-ja-row').count() === 0 && !/日×/.test(chips) && !/JA1×/.test(chips));
  await ctx.close();
}

// ═══ 3) 收藏页 + 记忆 Tab 导航 ═══
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url); await sleep(900);
  await page.locator('.book-card', { has: page.locator('.book-name', { hasText: /^考研红宝书$/ }) }).click(); await sleep(200);
  await page.locator('.unit-card').first().click(); await sleep(300);
  const w1 = await page.locator('.now-kanji-inline').innerText();
  await page.locator('.player-fav').click(); await sleep(200);
  await page.locator('.ctrl-btn', { hasText: '⏭' }).click(); await sleep(300);
  const w2 = await page.locator('.now-kanji-inline').innerText();
  await page.locator('.player-fav').click(); await sleep(200);
  await page.locator('.back-btn-light').click(); await sleep(200);
  await page.locator('.back-btn').click(); await sleep(200);
  await page.locator('.tab', { hasText: '收藏' }).click(); await sleep(300);
  const favText = await page.locator('.fav-list-scroll').innerText();
  check('收藏列表显示日语标注', /日 /.test(favText), favText.slice(0, 100).replace(/\n/g, ' | '));
  check('收藏页不再有旧记忆复习按钮（改到记忆 Tab）', await page.locator('.review-entry-btn').count() === 0);

  // 记忆 Tab：从收藏范围进入
  await page.locator('.tab', { hasText: '记忆' }).click(); await sleep(400);
  const scope = page.locator('.mem-scope', { hasText: '未分类' });
  check('记忆首页有收藏范围「未分类」', await scope.count() === 1);
  await scope.click(); await sleep(800);
  check('从收藏范围进入学习会话', await page.locator('.review-card').count() === 1, await page.locator('.review-word').innerText());
  const first = await page.locator('.review-word').innerText();
  await page.locator('.mem-reveal-btn').click(); await sleep(400);
  await page.locator('.grade-easy').click(); await sleep(700);
  const undo = await page.locator('.mem-undo-bar').count();
  check('点「简单」取消收藏并出现撤销条', undo === 1, (await page.locator('.mem-undo-bar').innerText().catch(() => '')).replace(/\n/g, ' '));
  await page.screenshot({ path: path.join(import.meta.dirname, 'verify-memory-session.png') });
  // 撤销
  if (undo) await page.locator('.mem-undo-bar button', { hasText: '撤销' }).click();
  await sleep(500);
  await page.locator('.back-btn-light').first().click(); await sleep(300);
  await page.locator('.tab', { hasText: '收藏' }).click(); await sleep(400);
  const favAfter = await page.locator('.fav-list-scroll').innerText();
  check('撤销后收藏恢复', favAfter.includes(first), first);
  check('无控制台报错(收藏/记忆)', errors.length === 0, errors.slice(0, 3).join(' | '));
  await ctx.close();
}

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\n== ${results.length - failed.length}/${results.length} passed ==`);
if (failed.length) process.exit(1);
