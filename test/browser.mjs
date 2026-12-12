// Two "phones": load a wallet online, pay and accept with the network off, then sync.
// Needs Playwright with Chromium, and "npm run dev" running.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:8787';
const browser = await chromium.launch();
const errors = [];
const SHOP = `Bwalya Shop ${Math.floor(1000 + Math.random() * 9000)}`;   // unique, so old test data cannot interfere

async function phone(name) {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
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

// Limits live on the Me tab (they apply to the next wallet load).
await customer.page.click('[data-tab=me]');
await customer.page.fill('#limits-form [name=wallet]', '300');
await customer.page.fill('#limits-form [name=pay]', '100');
await customer.page.click('#limits-form button');
await customer.page.waitForSelector('#toast:has-text("Limits saved")');
await customer.page.click('[data-tab=pay]');
await customer.page.fill('#load-form input', '200');
await customer.page.click('#load-form button');
await customer.page.waitForFunction(() => document.querySelector('#offline').textContent === 'K200.00');

// The shop owner sets up a shop with two products while online.
await shop.page.click('[data-tab=receive]');
await shop.page.click('#shop-open-setup');
await shop.page.fill('#shop-form [name=name]', SHOP);
await shop.page.fill('#shop-form [name=area]', 'Chelston');
await shop.page.click('#shop-form button');
await shop.page.waitForSelector('#product-editor:visible');
for (const [name, price] of [['Bread', '15'], ['Airtime K5', '5']]) {
  await shop.page.fill('#product-form [name=name]', name);
  await shop.page.fill('#product-form [name=price]', price);
  await shop.page.click('#product-form button');
  await shop.page.waitForSelector(`#product-list li:has-text("${name}")`);
}
await shop.page.click('#shop-close');
assert.match(await shop.page.textContent('#shop-name'), new RegExp(`${SHOP} · Chelston`));

// Network off on both phones; reload to prove the app still opens.
for (const p of [customer, shop]) {
  await p.context.setOffline(true);
  await p.page.reload();
  await p.page.waitForSelector('#app:visible');
}

// Offline: two taps on Bread and one on Airtime = K35, then charge.
await shop.page.click('[data-tab=receive]');
await shop.page.click('[aria-label="Add Bread"]');
await shop.page.click('[aria-label="Add Bread"]');
await shop.page.click('[aria-label="Add Airtime K5"]');
assert.equal(await shop.page.textContent('#charge'), 'Charge K35.00');
await shop.page.click('#charge');
const request = await shop.page.inputValue('#code-text');
await shop.page.click('#code-close');

await customer.page.click('[data-panel=pay] summary');
await customer.page.fill('#request-text', request);
await customer.page.click('#use-request');
assert.match(await customer.page.textContent('#confirm-text'), new RegExp(`Pay K35.00 to ${SHOP}\\?`));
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

// Statement summary, receipt with the items sold, today's sales, and the filter.
assert.equal(await shop.page.textContent('#sum-in'), 'K35.00');
await shop.page.click('li:has-text("From Customer")');
await shop.page.waitForSelector('#receipt[open]');
assert.match(await shop.page.textContent('#receipt-rows'), /2 × Bread, 1 × Airtime K5/);
if (process.env.SHOT) await shop.page.screenshot({ path: `${process.env.SHOT}-receipt.png` });
await shop.page.click('#receipt-close');
await shop.page.click('[data-tab=receive]');
assert.equal(await shop.page.textContent('#today'), 'Today: 1 sale · K35.00');
if (process.env.SHOT) await shop.page.screenshot({ path: `${process.env.SHOT}-shopscreen.png` });
await shop.page.click('[data-tab=activity]');
await shop.page.click('[data-filter=sent]');
assert.equal(await shop.page.locator('#list li').count(), 0);
await customer.page.click('[data-tab=activity]');
assert.equal(await customer.page.textContent('#sum-out'), 'K35.00');


// ---- Order ahead -> queue -> ready -> collected with an offline payment
await customer.context.setOffline(false);
await customer.page.reload();
await customer.page.waitForSelector('#app:visible');
await customer.page.click('[data-tab=shops]');
await customer.page.click(`#shops li:has-text("${SHOP}")`);
await customer.page.waitForSelector('#shop-view[open]');
await customer.page.click('#sv-products [aria-label="Add Bread"]');
await customer.page.click('#sv-order');
await customer.page.waitForSelector('#toast:has-text("Order #")');
await customer.page.waitForSelector('#my-orders li:has-text("Sent to the shop")');

await shop.page.click('[data-tab=activity]');
await shop.page.click('#sync');
await shop.page.click('[data-tab=receive]');
await shop.page.waitForSelector('#queue li:has-text("Customer")');
await shop.page.click('#queue li button:has-text("Ready")');
await shop.page.waitForSelector('#queue li:has-text("Ready to collect")');
if (process.env.SHOT) await shop.page.screenshot({ path: `${process.env.SHOT}-queue.png` });
await customer.page.click('[data-tab=shops]');
await customer.page.click('[data-tab=pay]');
await customer.page.click('[data-tab=shops]');
await customer.page.waitForSelector('#my-orders li:has-text("Ready to collect")');
if (process.env.SHOT) await customer.page.screenshot({ path: `${process.env.SHOT}-shops.png` });

for (const p of [customer, shop]) await p.context.setOffline(true);
await shop.page.click('#queue li button:has-text("Collect")');
const orderRequest = await shop.page.inputValue('#code-text');
await shop.page.click('#code-close');
await customer.page.click('[data-tab=pay]');
await customer.page.evaluate(() => { document.querySelector('[data-panel=pay] details').open = true; });
await customer.page.fill('#request-text', orderRequest);
await customer.page.click('#use-request');
assert.match(await customer.page.textContent('#confirm-text'), new RegExp(`Pay K15.00 to ${SHOP} for order #\\d+\\?`));
await customer.page.click('#confirm-pay');
await customer.page.waitForSelector('#code[open]');
const orderPayment = await customer.page.inputValue('#code-text');
await customer.page.click('#code-close');
await shop.page.evaluate(() => { document.querySelector('[data-panel=receive] details').open = true; });
await shop.page.fill('#payment-text', orderPayment);
await shop.page.click('#use-payment');
await shop.page.waitForSelector('#toast:has-text("Accepted K15.00")');
await shop.page.waitForSelector('#queue-empty:visible');           // collected: off the queue even before it syncs

for (const p of [customer, shop]) await p.context.setOffline(false);
await shop.page.click('[data-tab=activity]');
await shop.page.click('[data-filter=all]');
await shop.page.click('#sync');
await shop.page.waitForSelector('li:has-text("+K15.00 · paid")', { timeout: 8000 }).catch(async (e) => {
  console.log('LIST:', await shop.page.innerText('#list'), '| TOAST:', await shop.page.textContent('#toast'));
  throw e;
});
await customer.page.click('[data-tab=activity]');
await customer.page.click('#sync');
await customer.page.waitForSelector('li:has-text("-K15.00 · paid")');
await customer.page.click('[data-filter=shop]');
await customer.page.waitForSelector(`#list li:has-text("${SHOP}")`);
await customer.page.click('[data-tab=shops]');
await customer.page.click('#my-orders li:has-text("Collected") button:has-text("Order again")');
await customer.page.waitForSelector('#shop-view[open] li.picked');   // repeat order pre-fills the basket
await customer.page.click('#sv-close');

// ---- One person, no shop phone: demo shops are browsable, orders move along, and the customer pays alone
const solo = await phone('Solo Visitor');
await solo.page.fill('#load-form input', '200');
await solo.page.click('#load-form button');
await solo.page.waitForFunction(() => document.querySelector('#offline').textContent === 'K200.00');
await solo.page.click('[data-tab=shops]');
await solo.page.waitForSelector('#shops li:has-text("Lusaka Bakery & Coffee")');
assert.ok(await solo.page.locator('#shops li.shopcard').count() >= 10);
await solo.page.click('#shop-cats button:has-text("Health")');                  // category chips filter
assert.equal(await solo.page.locator('#shops li.shopcard').count(), 1);
assert.match(await solo.page.textContent('#shops li.shopcard'), /Kabwata Pharmacy/);
await solo.page.click('#shop-cats button:has-text("Food & drink")');
await solo.page.click('[data-sort=rating]');                                    // top rated first
assert.match(await solo.page.locator('#shops li.shopcard').first().textContent(), /Lusaka Bakery & Coffee/);
await solo.page.click('#shop-cats button:has-text("All")');
await solo.page.fill('#shop-search', 'kamwala');
await solo.page.click('#shops li:has-text("Kamwala Fresh Market")');
await solo.page.waitForSelector('#shop-view[open]');
assert.match(await solo.page.textContent('#sv-figs'), /★ 4\.5/);
await solo.page.click('#sv-products li:has-text("Rape bundle")');             // tapping a row adds one
await solo.page.click('#sv-products li:has-text("Rape bundle")');
await solo.page.click('#sv-products li:has-text("Mangoes")');
assert.match(await solo.page.textContent('#sv-order'), /3 items · K37\.00/);
if (process.env.SHOT) await solo.page.screenshot({ path: `${process.env.SHOT}-view.png` });
await solo.page.click('#sv-order');
await solo.page.waitForSelector('#my-orders li:has-text("Sent to the shop")');
// the demo shop prepares the order by itself (1 second steps in tests)
await solo.page.waitForSelector('#my-orders li:has-text("Ready to collect")', { timeout: 15000 }).catch(async () => {
  await solo.page.click('[data-tab=activity]'); await solo.page.click('#sync'); await solo.page.click('[data-tab=shops]');
  await solo.page.waitForSelector('#my-orders li:has-text("Ready to collect")', { timeout: 15000 });
});
if (process.env.SHOT) await solo.page.screenshot({ path: `${process.env.SHOT}-solo-orders.png` });
await solo.page.click('#my-orders li button:has-text("Pay K37.00")');
assert.match(await solo.page.textContent('#confirm-text'), /Pay K37\.00 to Kamwala Fresh Market for order #\d+\?/);
await solo.page.click('#confirm-pay');
await solo.page.waitForSelector('#toast:has-text("Paid")');
await solo.page.click('[data-tab=shops]');
await solo.page.waitForSelector('#my-orders li:has-text("Collected")', { timeout: 15000 });
await solo.page.click('[data-tab=activity]');
await solo.page.waitForSelector('li:has-text("-K37.00 · paid")');
await solo.page.click('li:has-text("-K37.00")');
assert.match(await solo.page.textContent('#receipt-rows'), /2 × Rape bundle, 1 × Mangoes \(4\)/);
await solo.page.click('#receipt-close');

// A normal account is refused by the admin page.
await customer.context.setOffline(false);
await customer.page.goto(`${BASE}/admin`);
await customer.page.waitForSelector('#denied:visible');
assert.match(await customer.page.textContent('#denied'), /not an admin/);

assert.deepEqual(errors, []);
console.log('browser flow passed:', request.length, 'char request,', payment.length, 'char payment code');
await browser.close();
