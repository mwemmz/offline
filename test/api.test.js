// Run "npm run setup:local" and "npm run dev" first, then "npm test".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newDeviceKey, readCert, unb64u, makePayment, randomId } from '../public/protocol.js';

const BASE = process.env.BASE || 'http://localhost:8787';
const phone = () => `09${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;

async function call(path, body, cookie, expected) {
  const res = await fetch(`${BASE}/api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'content-type': 'application/json' }), ...(cookie && { cookie }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (expected) assert.equal(res.status, expected, JSON.stringify(data));
  return { ...data, status_code: res.status, setCookie: res.headers.get('set-cookie')?.split(';')[0] };
}

async function account(name) {
  const r = await call('register', { name, phone: phone(), pin: '123456' }, null, 201);
  return { id: r.user.id, phone: r.user.phone, cookie: r.setCookie };
}

async function wallet(user, amount) {
  const device = await newDeviceKey();
  const r = await call('allowance', { amount, deviceKey: device.publicKey }, user.cookie, 201);
  const cert = readCert(JSON.parse(Buffer.from(unb64u(r.cert.split('.')[0]))));
  return (merchant, value, seq) => makePayment(device.privateKey, r.cert, {
    certId: cert.certId, seq, merchantId: merchant.id, amount: value,
    requestId: randomId(), time: Math.floor(Date.now() / 1000),
  });
}

const balance = async (u) => (await call('me', null, u.cookie, 200)).user.balance;

test('settles once, even when both sides upload it', async () => {
  const [a, b] = [await account('Payer'), await account('Shop')];
  const pay = await wallet(a, 20000);
  assert.equal(await balance(a), 80000);
  const payment = await pay(b, 5000, 1);
  const results = await Promise.all([
    call('settle', { payment }, b.cookie, 200), call('settle', { payment }, a.cookie, 200),
    call('settle', { payment }, b.cookie, 200),
  ]);
  assert.deepEqual(results.map((r) => r.status), ['paid', 'paid', 'paid']);
  assert.equal(await balance(b), 105000);
  assert.equal(await balance(a), 80000);
});

test('spending the same money twice is caught and the payer is blocked', async () => {
  const [a, b, c] = [await account('Cheat'), await account('Shop1'), await account('Shop2')];
  const pay = await wallet(a, 20000);
  assert.equal((await call('settle', { payment: await pay(b, 20000, 1) }, b.cookie, 200)).status, 'paid');
  assert.equal((await call('settle', { payment: await pay(c, 20000, 1) }, c.cookie, 200)).status, 'recovered');
  assert.equal(await balance(c), 120000);
  assert.equal(await balance(a), 60000);
  const device = await newDeviceKey();
  await call('allowance', { amount: 100, deviceKey: device.publicKey }, a.cookie, 403);
});

test('rejects tampering, strangers, over-limit loads and bad logins', async () => {
  const [a, b, c] = [await account('A'), await account('B'), await account('C')];
  const pay = await wallet(a, 10000);
  const payment = await pay(b, 1000, 1);
  await call('settle', { payment: `${payment.slice(0, -3)}AAA` }, b.cookie, 400);
  await call('settle', { payment }, c.cookie, 403);
  await call('settle', { payment: await pay(b, 10001, 2) }, b.cookie, 400);
  const device = await newDeviceKey();
  await call('allowance', { amount: 45000, deviceKey: device.publicKey }, a.cookie, 400);
  await call('me', null, null, 401);
  for (let i = 0; i < 5; i++) await call('login', { phone: a.phone, pin: '000000' }, null, 401);
  await call('login', { phone: a.phone, pin: '123456' }, null, 429);
});

test('personal limits lower the wallet size and per-payment cap, never raise them', async () => {
  const a = await account('Careful');
  await call('settings', { payLimit: 5000, walletLimit: 30000 }, a.cookie, 200);
  await call('settings', { payLimit: 30000, walletLimit: 30000 }, a.cookie, 400);   // over the server maximum
  await call('settings', { payLimit: 5000, walletLimit: 60000 }, a.cookie, 400);
  const device = await newDeviceKey();
  await call('allowance', { amount: 35000, deviceKey: device.publicKey }, a.cookie, 400);
  const r = await call('allowance', { amount: 30000, deviceKey: device.publicKey }, a.cookie, 201);
  assert.equal(readCert(JSON.parse(Buffer.from(unb64u(r.cert.split('.')[0])))).perPayment, 5000);
  assert.equal(r.limits.payLimit, 5000);
});

test('a shop has products, and only its owner can change them', async () => {
  const [a, b] = [await account('Mama Bwalya'), await account('Other')];
  await call('product', { name: 'Bread', price: 1500 }, a.cookie, 400);              // no shop yet
  const shop = await call('shop', { name: ' Mama   Bwalya Groceries ', area: 'Chelston' }, a.cookie, 200);
  assert.equal(shop.shop.name, 'Mama Bwalya Groceries');
  await call('product', { name: 'Bread', price: 1500 }, a.cookie, 201);
  const list = await call('product', { name: 'Airtime K5', price: 500 }, a.cookie, 201);
  assert.deepEqual(list.shop.products.map((p) => p.name), ['Bread', 'Airtime K5']);
  await call('product', { name: 'Free', price: 0 }, a.cookie, 400);
  await call('product/delete', { id: list.shop.products[0].id }, b.cookie, 200);       // someone else's: no effect
  assert.equal((await call('me', null, a.cookie, 200)).shop.products.length, 2);
  const after = await call('product/delete', { id: list.shop.products[0].id }, a.cookie, 200);
  assert.deepEqual(after.shop.products.map((p) => p.name), ['Airtime K5']);
  assert.equal((await call('me', null, b.cookie, 200)).shop, null);
});

test('admin pages are for listed phones only, and money changes are audited', async () => {
  const user = await account('Plain');
  for (const p of ['summary', 'users', 'payments', 'audit']) await call(`admin/${p}`, null, user.cookie, 403);
  await call('admin/credit', { userId: user.id, amount: 1000 }, user.cookie, 403);
  assert.equal((await call('me', null, user.cookie, 200)).isAdmin, false);

  const reg = await call('register', { name: 'Boss', phone: '0970000001', pin: '123456' });
  const admin = reg.status_code === 201 ? reg.setCookie : (await call('login', { phone: '0970000001', pin: '123456' }, null, 200)).setCookie;
  assert.equal((await call('me', null, admin, 200)).isAdmin, true);
  await call('admin/credit', { userId: user.id, amount: 25000, note: 'pilot top-up' }, admin, 200);
  assert.equal(await balance(user), 125000);
  await call('admin/credit', { userId: user.id, amount: 9999999 }, admin, 400);
  await call('admin/flag', { userId: user.id, flagged: true }, admin, 200);
  const device = await newDeviceKey();
  await call('allowance', { amount: 100, deviceKey: device.publicKey }, user.cookie, 403);
  await call('admin/flag', { userId: user.id, flagged: false }, admin, 200);
  await call('allowance', { amount: 100, deviceKey: device.publicKey }, user.cookie, 201);

  const summary = await call('admin/summary', null, admin, 200);
  assert.ok(summary.users.count >= 2 && summary.heldNow >= 100);
  assert.ok((await call('admin/users', null, admin, 200)).users.some((u) => u.id === user.id));
  const log = (await call('admin/audit', null, admin, 200)).audit.map((a) => a.action);
  assert.deepEqual(log.slice(0, 3), ['unblock', 'block', 'credit']);
});
