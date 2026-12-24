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
const dec = (u) => decodeURIComponent(u);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function collectTts(page) {
  const reqs = [];
  page.on('request', r => {
    const u = r.url();
    if (/youdao|baidu/.test(u)) reqs.push(dec(u));
  });
  return reqs;
}

async function waitForReqs(reqs, n, timeout = 20000) {
  const t0 = Date.now();
  while (reqs.length < n && Date.now() - t0 < timeout) await sleep(250);
  return reqs.length >= n;
}

// ═══ 1) 考研红宝书：日语标注 + TTS 顺序 ═══
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  const reqs = collectTts(page);
  await page.goto(url);
  await sleep(1000);
  await page.locator('.book-card', { has: page.locator('.book-name', { hasText: /^考研红宝书$/ }) }).click();
  await sleep(300);
  await page.locator('.unit-card').first().click();
  await sleep(500);

  const word = await page.locator('.now-kanji-inline').innerText();
  const jaRow = page.locator('.now-ja-row');
  check('考研词显示日语行', await jaRow.count() === 1, (await jaRow.innerText().catch(() => '')).replace(/\n/g, ' '));
  const jaWord = await page.locator('.now-ja-word').innerText();
  const jaKana = await page.locator('.now-ja-kana').innerText();
  check('日语词与假名非空', !!jaWord && !!jaKana, `${jaWord} / ${jaKana}`);
  const chips = await page.locator('.chip-row').innerText();
  check('播放器出现 日× 与 JA 控件', /日×1/.test(chips) && /JA1×/.test(chips), chips.replace(/\n/g, ' '));

  // 等中文例句请求出现（英文例句走有道/百度回退，段数可能 >5）
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 25000) {
      const rs = reqs.slice();
      const i0 = rs.findIndex(u => /audio=peer\b/.test(u));
      const i1 = rs.findIndex((u, i) => i > i0 && (/le=jap/.test(u) || /lan=jp/.test(u)));
      const i2 = rs.findIndex((u, i) => i > i1 && /baidu.*lan=zh/.test(u));
      const i3 = rs.findIndex((u, i) => i > i2 && /audio=be%20judged|audio=be judged/.test(u));
      const i4 = rs.findIndex((u, i) => i > i3 && /baidu.*lan=zh/.test(u));
      if (i0 >= 0 && i1 >= 0 && i2 >= 0 && i3 >= 0 && i4 >= 0 && i0 < i1 && i1 < i2 && i2 < i3 && i3 < i4) {
        check('考研 TTS 顺序：英→日→中→英例句→中例句', true, [i0,i1,i2,i3,i4].map(i => rs[i].slice(0, 50)).join(' || '));
        break;
      }
      if (Date.now() - t0 >= 24500) check('考研 TTS 顺序：英→日→中→英文例句→中例句', false, rs.slice(0, 10).map(u => u.slice(0, 60)).join(' || '));
      await sleep(300);
    }
  }  await page.screenshot({ path: path.join(import.meta.dirname, 'verify-ja-listening.png') });

  // 设置页：日语朗读设置
  await page.locator('.back-btn-light').click();
  await sleep(200);
  await page.locator('.back-btn').click();
  await sleep(200);
  await page.locator('.tab', { hasText: '设置' }).click();
  await sleep(300);
  const setTxt = await page.locator('.settings-screen').innerText();
  check('设置页有日语朗读次数/语速', setTxt.includes('日语单词朗读次数') && setTxt.includes('日语朗读速度'));
  check('设置页写明朗读顺序', setTxt.includes('英语单词 → 日语单词 → 中文释义 → 英语例句 → 中文例句释义'));
  check('无控制台报错(考研)', errors.length === 0, errors.slice(0, 3).join(' | '));
  await ctx.close();
}

// ═══ 2) 托业有日语、六级无日语 ═══
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(url);
  await sleep(800);
  await page.locator('.book-card', { has: page.locator('.book-name', { hasText: /^托业词汇$/ }) }).click();
  await sleep(200);
  await page.locator('.unit-card').first().click();
  await sleep(400);
  check('托业词也显示日语行', await page.locator('.now-ja-row').count() === 1, (await page.locator('.now-ja-row').innerText().catch(() => '')).replace(/\n/g, ' '));
  await ctx.close();
}
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(url);
  await sleep(800);
  await page.locator('.book-card', { has: page.locator('.book-name', { hasText: /^大学英语六级词汇$/ }) }).click();
  await sleep(200);
  await page.locator('.unit-card').first().click();
  await sleep(400);
  check('六级不显示日语行', await page.locator('.now-ja-row').count() === 0);
  const chips = await page.locator('.chip-row').innerText();
  check('六级不显示日语控件', !/日×/.test(chips) && !/JA1×/.test(chips), chips.replace(/\n/g, ' '));
  await ctx.close();
}

// ═══ 3) 收藏记忆复习（Anki 式）═══
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  const reqs = collectTts(page);
  await page.goto(url);
  await sleep(900);

  // 收藏考研红宝书前两个词
  await page.locator('.book-card', { has: page.locator('.book-name', { hasText: /^考研红宝书$/ }) }).click();
  await sleep(200);
  await page.locator('.unit-card').first().click();
  await sleep(300);
  const w1 = await page.locator('.now-kanji-inline').innerText();
  await page.locator('.player-fav').click();
  await sleep(200);
  await page.locator('.ctrl-btn', { hasText: '⏭' }).click();
  await sleep(300);
  const w2 = await page.locator('.now-kanji-inline').innerText();
  await page.locator('.player-fav').click();
  await sleep(200);
  check('收藏了两词', !!(w1 && w2 && w1 !== w2), `${w1} / ${w2}`);

  // 返回收藏页
  await page.locator('.back-btn-light').click();
  await sleep(200);
  await page.locator('.back-btn').click();
  await sleep(200);
  await page.locator('.tab', { hasText: '收藏' }).click();
  await sleep(300);
  const favCount = await page.locator('.fav-item').count();
  check('收藏列表显示 2 词', favCount === 2, `count=${favCount}`);
  const favText = await page.locator('.fav-list-scroll').innerText();
  check('收藏列表显示日语标注', /日 /.test(favText), favText.slice(0, 120).replace(/\n/g, ' | '));

  const beforeReview = reqs.length;
  await page.locator('.review-entry-btn').click();
  await sleep(500);
  check('进入记忆复习页', await page.locator('.review-card').count() === 1, (await page.locator('.topbar-title').innerText()).replace(/\n/g, ' | '));
  const gradeTexts = await page.locator('.grade-btn').allInnerTexts();
  check('只有 3 个评分按钮（重复/认识/简单）', gradeTexts.length === 3 && /重复/.test(gradeTexts[0]) && /认识/.test(gradeTexts[1]) && /简单/.test(gradeTexts[2]), gradeTexts.join(' | ').replace(/\n/g, '/'));
  const reviewText = await page.locator('.review-screen').innerText();
  check('无「困难」选项', !/困难/.test(reviewText));
  const rw1 = await page.locator('.review-word').innerText();

  const gotReview5 = await waitForReqs(reqs, beforeReview + 5, 20000);
  await sleep(3500);
  const rvReqs = reqs.slice(beforeReview);
  const iJa = rvReqs.findIndex((u, i) => i > 0 && (/lan=jp/.test(u) || /le=jap/.test(u)));
  const iZhMean = rvReqs.findIndex((u, i) => i > iJa && /baidu.*lan=zh/.test(u));
  const iExEn = rvReqs.findIndex((u, i) => i > iZhMean && (/audio=/.test(u) || /baidu.*lan=en/.test(u)));
  const iExZh = rvReqs.findIndex((u, i) => i > iExEn && /baidu.*lan=zh/.test(u));
  const orderOk = gotReview5 && iJa > 0 && iZhMean > iJa && iExEn > iZhMean && iExZh > iExEn;
  check('复习 TTS: 英→日→中→英例句→中例句', orderOk,
    `idx=${[0, iJa, iZhMean, iExEn, iExZh].join(',')} | ` + rvReqs.slice(0, 7).map(x => x.slice(0, 42)).join(' || '));

  // DOM Touch helpers
  const swipe = async (dy) => {
    await page.evaluate((delta) => {
      const el = document.querySelector('.review-card');
      const mk = (type, y) => {
        const t = new Touch({ identifier: 1, target: el, clientX: 200, clientY: y, pageX: 200, pageY: y, screenX: 200, screenY: y, radiusX: 2, radiusY: 2, force: 0.5 });
        el.dispatchEvent(new TouchEvent(type, {
          bubbles: true, cancelable: true,
          touches: type === 'touchend' ? [] : [t],
          targetTouches: type === 'touchend' ? [] : [t],
          changedTouches: [t],
        }));
      };
      mk('touchstart', 400);
      mk('touchend', 400 + delta);
    }, dy);
  };

  // 向上滑 = 不认识（重复）：当前词压后再出现，切到第二词
  await swipe(-80);
  await sleep(500);
  let topSub = await page.locator('.topbar-sub-dark').innerText();
  const rwAfterUp = await page.locator('.review-word').innerText();
  check('向上滑=不认识(重复)', /重复 1 次/.test(topSub) && /完成 0\/2/.test(topSub), topSub.replace(/\n/g, ' '));
  check('重复后切到下一词', rwAfterUp !== rw1 && (rwAfterUp === w1 || rwAfterUp === w2), `${rw1} → ${rwAfterUp}`);

  // 向下滑 = 认识：完成 +1，回到被重复的词
  await swipe(80);
  await sleep(500);
  topSub = await page.locator('.topbar-sub-dark').innerText();
  const rwAfterDown = await page.locator('.review-word').innerText();
  check('向下滑=认识', /完成 1\/2/.test(topSub), topSub.replace(/\n/g, ' '));
  check('认识后队列继续回到重复过的词', rwAfterDown === rw1, `${rwAfterDown}`);

  // 再点「认识」完成本轮
  await page.locator('.grade-good').click();
  await sleep(500);
  check('完成本轮显示总结', await page.locator('.review-done').count() === 1, (await page.locator('.review-done').innerText().catch(() => '')).replace(/\n/g, ' | '));
  const doneText = await page.locator('.review-done').innerText().catch(() => '');
  check('总结含复习 2 词/重复 1 次', /复习 2 词/.test(doneText) && /重复 1 次/.test(doneText));

  // 返回收藏，SRS 状态落库
  await page.locator('.review-done-btn', { hasText: '返回收藏' }).click();
  await sleep(400);
  const srcText = await page.locator('.fav-list-scroll').innerText();
  check('收藏列表显示下次复习间隔', /下次 1 天后/.test(srcText), srcText.slice(0, 180).replace(/\n/g, ' | '));

  // 第二轮：点简单取消收藏
  await page.locator('.review-entry-btn').click();
  await sleep(400);
  const firstWordRound2 = await page.locator('.review-word').innerText();
  await page.locator('.grade-easy').click();
  await sleep(500);
  topSub = await page.locator('.topbar-sub-dark').innerText();
  check('点简单=取消收藏并进入下一词', /已取消收藏 1/.test(topSub), topSub.replace(/\n/g, ' '));
  await page.locator('.back-btn-light').click();
  await sleep(400);
  const favAfterEasy = await page.locator('.fav-item').count();
  const favTextAfter = await page.locator('.fav-list-scroll').innerText();
  check('简单后收藏词被移除', favAfterEasy === 1 && !favTextAfter.includes(firstWordRound2), `count=${favAfterEasy}, removed=${firstWordRound2}`);
  check('无控制台报错(复习)', errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.screenshot({ path: path.join(import.meta.dirname, 'verify-review-after.png') });
  await ctx.close();
}

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\n== ${results.length - failed.length}/${results.length} passed ==`);
if (failed.length) process.exit(1);
