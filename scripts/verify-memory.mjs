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

// ═══ 1) 记忆 Tab：从词书直接学习（不限于收藏），先看题→显示答案→评分 ═══
{
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  const reqs = [];
  page.on('request', r => { const u = r.url(); if (/youdao|baidu|jcongyuanjp|translate\.google/.test(u)) reqs.push(dec(u)); });

  await page.goto(url);
  await sleep(900);
  const tabs = await page.locator('.tab-bar .tab .tab-label').allInnerTexts();
  check('底部栏有「记忆」Tab（5 个标签）', tabs.includes('记忆') && tabs.length === 5, tabs.join(' / '));

  await page.locator('.tab', { hasText: '记忆' }).click();
  await sleep(400);
  const home = await page.locator('.mem-screen').innerText();
  check('记忆首页显示今日概览与词书范围', home.includes('今日已学新词') && home.includes('CET-6') && home.includes('考研'));
  check('记忆首页有「保存/设置」入口', home.includes('统计与预测') && home.includes('记忆设置'));

  // 展开考研红宝书，进第一个单元
  await page.locator('.mem-book-head', { hasText: '考研红宝书' }).click();
  await sleep(200);
  const unitCount = await page.locator('.mem-unit-btn').count();
  check('展开考研红宝书显示全部单元+整本按钮', unitCount > 80, `buttons=${unitCount}`);
  await page.locator('.mem-unit-btn').nth(1).click();
  await sleep(1200);

  check('进入学习会话后底栏隐藏', await page.locator('.tab-bar').count() === 0);
  const word = await page.locator('.review-word').innerText();
  check('进入后先显示题干（未揭示答案）', await page.locator('.review-meaning').count() === 0 && await page.locator('.review-ja-row').count() === 0);
  check('题干阶段只请求英文单词（不泄题）', reqs.length === 1 && /audio=/.test(reqs[0]), reqs.slice(0, 2).join(' | '));
  const revealBefore = await page.locator('.mem-reveal-btn').count();
  check('有「显示答案」按钮', revealBefore === 1);

  await page.locator('.mem-reveal-btn').click();
  await sleep(600);
  check('点亮答案后出现日语+释义', await page.locator('.review-meaning').count() === 1 && await page.locator('.review-ja-row').count() === 1,
    (await page.locator('.review-meaning').innerText()) + ' / ' + (await page.locator('.review-ja-row').innerText().catch(() => '')));
  const grades = await page.locator('.grade-btn').allInnerTexts();
  check('三种评分：重复/认识/简单（无困难）', grades.length === 3 && /重复/.test(grades[0]) && /认识/.test(grades[1]) && /简单/.test(grades[2]) && !grades.some(g => /困难/.test(g)), grades.map(g => g.replace(/\n/g, ' ')).join(' | '));
  check('认识按钮显示预测间隔（新词 → 10 分钟后）', /10 分钟 后/.test(grades[1]), grades[1].replace(/\n/g, ' '));
  check('简单按钮提示取消收藏', /取消收藏/.test(grades[2]));

  // 认识 → 下一题
  await page.locator('.grade-good').click();
  await sleep(700);
  const word2 = await page.locator('.review-word').innerText();
  check('点「认识」进入下一词', word2 !== word, `${word} → ${word2}`);
  check('下一词重置为题干状态', await page.locator('.review-meaning').count() === 0);

  // 再按认识（第二次），返回记忆首页看今日统计
  await page.locator('.mem-reveal-btn').click();
  await sleep(300);
  await page.locator('.grade-good').click();
  await sleep(600);
  await page.locator('.back-btn-light').first().click();
  await sleep(500);
  const home2 = await page.locator('.mem-today-row').innerText();
  check('返回首页今日已学新词=2', /2\s*今日已学新词/.test(home2.replace(/\n/g, ' ')), home2.replace(/\n/g, ' '));

  // 统计页
  await page.locator('.mem-link-btn', { hasText: '统计与预测' }).click();
  await sleep(500);
  const stats = await page.locator('.mem-stats').innerText();
  check('统计页显示卡片状态/正确率/7 天/14 天预测', stats.includes('卡片状态') && stats.includes('正确率') && stats.includes('最近 7 天') && stats.includes('未来 14 天'));
  await page.screenshot({ path: path.join(import.meta.dirname, 'verify-memory-stats.png') });

  // 再进入同一单元：已学的 2 个词（10 分钟后到期）不应再次出现
  await page.locator('.back-btn-light').click();
  await sleep(300);
  const bookHead = page.locator('.mem-book-head', { hasText: '考研红宝书' });
  await sleep(1100); // 等页面切换过渡/渲染完成
  if (await page.locator('.mem-unit-btn').count() === 0) {
    await bookHead.click({ force: true });
    await sleep(500);
    await page.locator('.mem-unit-btn').first().waitFor({ timeout: 5000 }).catch(() => {});
    if (await page.locator('.mem-unit-btn').count() === 0) await bookHead.click({ force: true });
  }
  await sleep(500);
  await page.locator('.mem-unit-btn').nth(1).click();
  await sleep(900);
  const word3 = await page.locator('.review-word').innerText();
  check('已认识的词（10 分钟后到期的学习卡当天不再立即出现）', word3 !== word && word3 !== word2, `first now=${word3}, learned=${word},${word2}`);
  await page.locator('.back-btn-light').first().click();
  await sleep(400);

  // 清空测试数据
  await page.evaluate(() => { indexedDB.deleteDatabase('enWalkmanStore'); localStorage.removeItem('enWalkmanStateV1'); });
  check('无控制台报错', errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.screenshot({ path: path.join(import.meta.dirname, 'verify-memory-home.png') });
  await ctx.close();
}

// ═══ 2) 简单=取消收藏 + 撤销 ═══
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await sleep(900);
  // 收藏考研第一词
  await page.locator('.book-card', { has: page.locator('.book-name', { hasText: /^考研红宝书$/ }) }).click();
  await sleep(200);
  await page.locator('.unit-card').first().click();
  await sleep(500);
  const favWord = await page.locator('.now-kanji-inline').innerText();
  await page.locator('.player-fav').click();
  await sleep(300);
  await page.locator('.back-btn-light').click();
  await sleep(200);
  await page.locator('.back-btn').click();
  await sleep(200);
  await page.locator('.tab', { hasText: '收藏' }).click();
  await sleep(300);
  check('收藏列表有词', await page.locator('.fav-item').count() === 1, favWord);
  // 进入记忆 → 收藏范围 → 学习
  await page.locator('.tab', { hasText: '记忆' }).click();
  await sleep(300);
  await page.locator('.mem-scope', { hasText: favWord }).click().catch(async () => {
    await page.locator('.mem-scope', { hasText: '未分类' }).click();
  });
  await sleep(900);
  const curWord = await page.locator('.review-word').innerText();
  check('从收藏范围进入复习', curWord === favWord, curWord);
  await page.locator('.mem-reveal-btn').click();
  await sleep(400);
  await page.locator('.grade-easy').click();
  await sleep(700);
  const undoBar = await page.locator('.mem-undo-bar').count();
  check('点「简单」出现撤销条', undoBar === 1, (await page.locator('.mem-undo-bar').innerText().catch(() => '')).replace(/\n/g, ' '));
  await page.locator('.mem-undo-bar button', { hasText: '撤销' }).click();
  await sleep(500);
  // 返回收藏页确认词还在
  await page.locator('.back-btn-light').first().click();
  await sleep(300);
  await page.locator('.back-btn-light').first().click().catch(() => {});
  await page.locator('.tab', { hasText: '收藏' }).click().catch(() => {});
  await sleep(400);
  // 若在记忆会话页没有返回按钮到收藏，用底栏（会话中已隐藏）→ 用页面内返回首页再点收藏
  const favText = await page.locator('body').innerText();
  check('撤销后收藏保留', favText.includes(favWord), favText.includes(favWord) ? 'ok' : 'not found');
  check('无控制台报错(流程2)', errors.length === 0, errors.slice(0, 3).join(' | '));
  await ctx.close();
}

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\n== ${results.length - failed.length}/${results.length} passed ==`);
if (failed.length) process.exit(1);
