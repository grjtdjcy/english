import { chromium } from 'playwright-core';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const file = process.argv[2] || path.resolve(import.meta.dirname, '..', '英语随身听.html');
const url = file.startsWith('http') ? file : pathToFileURL(path.resolve(file)).href;
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
page.on('pageerror', e => errors.push('[pageerror] ' + e.message));

const shot = async (name) => page.screenshot({ path: path.join(import.meta.dirname, `verify-${name}.png`) });
const log = (...a) => console.log(...a);

await page.goto(url);
await page.waitForTimeout(1500);
log('URL:', url);
log('title:', await page.title());
log('body head:', (await page.locator('body').innerText()).slice(0, 300).replace(/\n/g, ' | '));

const hasStorageErr = await page.locator('.lock-title').count();
if (hasStorageErr) {
  log('STORAGE ERROR SCREEN:', await page.locator('.lock-title').innerText());
} else {
  const books = await page.locator('.book-card .book-name').allInnerTexts();
  log('books:', books);
  await shot('1-books');
  await page.locator('.book-card').first().click();
  await page.waitForTimeout(300);
  log('units count:', await page.locator('.unit-card').count());
  log('first unit:', (await page.locator('.unit-card').first().innerText()).replace(/\n/g, ' / '));
  await shot('2-units');
  await page.locator('.unit-card').first().click();
  await page.waitForTimeout(1800);
  log('listening word:', await page.locator('.now-kanji-inline').innerText());
  log('listening phonetic:', await page.locator('.now-phonetic-text').innerText());
  log('meaning:', await page.locator('.now-meaning').innerText(), 'pos:', await page.locator('.now-pos').innerText());
  log('chips:', (await page.locator('.chip-row').innerText()).replace(/\n/g, ' '));
  await shot('3-listening');
  // check audio src
  const audioInfo = await page.evaluate(() => {
    const a = document.querySelector('audio');
    return a ? a.src : '(no audio el in dom, created via new Audio)';
  });
  log('audio in dom:', audioInfo);
  // pause
  await page.locator('.play-btn').click();
  await page.waitForTimeout(300);
  log('after pause playbtn:', await page.locator('.play-btn').innerText());
  // next word
  await page.locator('.ctrl-btn').nth(1).click();
  await page.waitForTimeout(300);
  log('next word:', await page.locator('.now-kanji-inline').innerText());
  // example
  const exBtn = page.locator('.now-card button', { hasText: '例句' }).first();
  if (await exBtn.count()) { await exBtn.click(); await page.waitForTimeout(300); log('example shown:', (await page.locator('.now-ex-en').innerText()).slice(0, 80)); }
  await shot('4-example');
  // favorite
  await page.locator('.player-fav').click();
  await page.waitForTimeout(400);
  log('fav btn text:', await page.locator('.player-fav').innerText());
  // note
  await page.locator('.player-note-btn').click();
  await page.waitForTimeout(300);
  await page.locator('.note-textarea').fill('测试笔记：numerous = many');
  await page.locator('.btn-confirm').click();
  await page.waitForTimeout(400);
  log('note btn:', await page.locator('.player-note-btn').innerText());
  // back twice -> books, mini player
  await page.locator('.back-btn-light').click();
  await page.waitForTimeout(300);
  await page.locator('.back-btn').click();
  await page.waitForTimeout(400);
  log('mini player:', (await page.locator('.mini-player').innerText()).replace(/\n/g, ' / '));
  // favorites tab
  await page.locator('.tab').nth(1).click();
  await page.waitForTimeout(400);
  log('favorites view:', (await page.locator('.fav-list-scroll').innerText()).replace(/\n/g, ' / ').slice(0, 200));
  await shot('5-favorites');
  // create folder & move
  await page.locator('.tool-btn').first().click();
  await page.locator('.modal-input').fill('未掌握');
  await page.locator('.btn-confirm').click();
  await page.waitForTimeout(400);
  log('folder tabs:', (await page.locator('.folder-tabs').innerText()).replace(/\n/g, ' | '));
  // settings
  await page.locator('.tab', { hasText: '设置' }).click();
  await page.waitForTimeout(600);
  log('settings head:', (await page.locator('.screen').innerText()).slice(0, 180).replace(/\n/g, ' | '));
  await shot('6-settings');
  // reload -> auto resume listening
  await page.reload();
  await page.waitForTimeout(2000);
  log('after reload body head:', (await page.locator('body').innerText()).slice(0, 160).replace(/\n/g, ' | '));
  await shot('7-reload');
}
log('ERRORS:', errors.length ? errors.slice(0, 10) : 'none');
await browser.close();
