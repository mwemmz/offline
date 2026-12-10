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
