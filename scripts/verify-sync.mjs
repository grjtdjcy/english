import { chromium } from 'playwright-core';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const file = pathToFileURL(path.resolve(import.meta.dirname, '..', '英语随身听.html')).href;
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-sandbox', '--mute-audio'] });

async function run(name, setupRoute) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  if (setupRoute) await setupRoute(page);
  await page.goto(file);
  await page.waitForSelector('.book-card');
  console.log(name, 'tabs:', await page.locator('.tab-bar .tab').count(), 'sync label:', await page.locator('.tab-sync .tab-label').innerText());
  return { ctx, page, errs };
}

// 1) 真实云端：表未创建时应给出明确提示
{
  const { ctx, page, errs } = await run('real');
  await page.locator('.tab-sync').click();
  await page.waitForSelector('.sync-toast', { timeout: 12000 });
  console.log('real toast:', await page.locator('.sync-toast').innerText());
  console.log('real tab:', await page.locator('.tab-sync .tab-label').innerText(), 'errors:', errs);
  await ctx.close();
}

// 2) 模拟云端：两台设备先后同步，验证合并与删除墓碑
{
  const store = {};
  const mock = async (page) => {
    await page.route('https://kzomycrockniypoivgwx.supabase.co/rest/v1/en_sync_state**', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'GET') {
        const row = store.default;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(row ? [row] : []) });
        return;
      }
      if (req.method() === 'POST') {
        const body = JSON.parse(req.postData());
        store.default = { payload: body.payload, updated_at: body.updated_at };
        await route.fulfill({ status: 201, contentType: 'application/json', body: '' });
        return;
      }
      await route.fulfill({ status: 404, body: '{}' });
    });
  };

  const A = await run('deviceA', mock);
  // A 收藏一个词、加注释
  await A.page.locator('.book-card').first().click();
  await A.page.locator('.unit-card').first().click();
  await A.page.waitForSelector('.now-kanji-inline');
  await A.page.keyboard.press('Shift');
  await A.page.waitForTimeout(400);
  const wordA = await A.page.locator('.now-kanji-inline').innerText();
  // 返回主界面（点返回两次）
  await A.page.locator('.back-btn-light').click();
  await A.page.waitForTimeout(300);
  await A.page.locator('.back-btn').click();
  await A.page.waitForTimeout(400);
  await A.page.locator('.tab-sync').click();
  await A.page.waitForSelector('.sync-toast', { timeout: 5000 });
  console.log('A sync toast:', await A.page.locator('.sync-toast').innerText());
  console.log('cloud payload:', store.default && { favs: store.default.payload.favorites.length, notes: store.default.payload.notes.length, hasSession: !!store.default.payload.playbackSession });
  const savedWord = store.default.payload.favorites[0]?.word;

  const B = await run('deviceB', mock);
  await B.page.locator('.tab-sync').click();
  await B.page.waitForSelector('.sync-toast', { timeout: 5000 });
  console.log('B sync toast:', await B.page.locator('.sync-toast').innerText());
  await B.page.locator('.tab', { hasText: '收藏' }).click();
  await B.page.waitForTimeout(400);
  const favBody = await B.page.locator('body').innerText();
  console.log('B favorites has word:', savedWord, favBody.includes(savedWord), '| errs:', A.errs, B.errs);
  await A.ctx.close(); await B.ctx.close();
}
await browser.close();
