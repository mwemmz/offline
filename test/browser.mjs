// Two "phones": load a wallet online, pay and accept with the network off, then sync.
// Needs Playwright with Chromium, and "npm run dev" running.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:8787';
const browser = await chromium.launch();
const errors = [];

async function phone(name) {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.click('#auth-switch');
  await page.fill('[name=name]', name);
  await page.fill('[name=phone]', `09${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`);
  await page.fill('[name=pin]', '123456');
  await page.click('#auth-form button');
  await page.waitForSelector('#app:visible');
  await page.evaluate(() => navigator.serviceWorker.ready);
  return { context, page };
}

const customer = await phone('Customer');
const shop = await phone('Corner Shop');

await customer.page.fill('#load-form input', '200');
await customer.page.click('#load-form button');
await customer.page.waitForFunction(() => document.querySelector('#offline').textContent === 'K200.00');

// Network off on both phones; reload to prove the app still opens.
for (const p of [customer, shop]) {
  await p.context.setOffline(true);
  await p.page.reload();
  await p.page.waitForSelector('#app:visible');
}

await shop.page.click('[data-tab=receive]');
await shop.page.fill('#request-form input', '35');
await shop.page.click('#request-form button');
const request = await shop.page.inputValue('#code-text');
await shop.page.click('#code-close');

await customer.page.click('[data-panel=pay] summary');
await customer.page.fill('#request-text', request);
await customer.page.click('#use-request');
await customer.page.click('#confirm-pay');
await customer.page.waitForSelector('#code[open]');
const payment = await customer.page.inputValue('#code-text');
// The QR picture itself must decode back to the same text.
assert.equal(await customer.page.evaluate(() => {
  const c = document.querySelector('#code-canvas');
  const i = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  return window.jsQR(i.data, i.width, i.height)?.data;
}), payment);
if (process.env.SHOT) await customer.page.screenshot({ path: `${process.env.SHOT}-pay.png` });
await customer.page.click('#code-close');
assert.equal(await customer.page.textContent('#offline'), 'K165.00');

await shop.page.click('[data-panel=receive] summary');
await shop.page.fill('#payment-text', payment);
await shop.page.click('#use-payment');
await shop.page.waitForSelector('#toast:has-text("Accepted K35.00")');
await shop.page.click('[data-tab=activity]');
await shop.page.waitForSelector('li:has-text("waiting to sync")');
if (process.env.SHOT) await shop.page.screenshot({ path: `${process.env.SHOT}-shop.png` });

await shop.context.setOffline(false);
await shop.page.click('#sync');
await shop.page.waitForSelector('li:has-text("+K35.00 · paid")');
await shop.page.waitForFunction(() => document.querySelector('#balance').textContent === 'K1035.00');

assert.deepEqual(errors, []);
console.log('browser flow passed:', request.length, 'char request,', payment.length, 'char payment code');
await browser.close();
