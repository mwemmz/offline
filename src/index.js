import { SCHEMA } from './schema.js';
import { b64u, unb64u, randomId, signCert, verifyPayment, importPrivate, importPublicJwk } from '../public/protocol.js';

const enc = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);
const SESSION_SECONDS = 14 * 24 * 3600;

class Fail extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

const sha = async (s) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)));

async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  return b64u(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: unb64u(salt), iterations: 100000 }, key, 256));
}

let ready;
// Create tables on first use (once per isolate). Retries on the next request if it fails.
function setup(env) {
  ready ??= env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q))).catch((e) => { ready = null; throw e; });
  return ready;
}

let keys;
// The SIGNING_KEY secret wins if set; otherwise a key is generated once and kept in the database.
async function loadJwk(env) {
  if (env.SIGNING_KEY) return JSON.parse(env.SIGNING_KEY);
  const get = () => env.DB.prepare("SELECT v FROM meta WHERE k = 'signing_key'").first();
  let row = await get();
  if (!row) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
    await env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('signing_key', ?)").bind(jwk).run();
    row = await get();
  }
  return JSON.parse(row.v);
}

async function serverKeys(env) {
  keys ??= loadJwk(env).then(async (jwk) => {
    const pub = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
    return { sign: await importPrivate(jwk), verify: await importPublicJwk(pub), publicJwk: pub };
  }).catch((e) => { keys = null; throw e; });
  return keys;
}

async function startSession(env, userId) {
  const token = randomId(32);
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha(token), userId, now() + SESSION_SECONDS).run();
  return { 'set-cookie': `session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_SECONDS}` };
}

const cookieToken = (request) => /(?:^|;\s*)session=([\w-]+)/.exec(request.headers.get('cookie') || '')?.[1];

async function currentUser(request, env) {
  const token = cookieToken(request);
  const user = token && await env.DB.prepare(
    'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
    .bind(await sha(token), now()).first();
  if (!user) throw new Fail('Please log in', 401);
  return user;
}

// Return unused held money once a wallet is past its expiry and the merchants' sync window.
async function releaseExpired(env, userId) {
  const cutoff = now() - Number(env.SYNC_GRACE_HOURS) * 3600;
  await env.DB.batch([
    env.DB.prepare(`UPDATE users SET balance = balance + COALESCE(
        (SELECT SUM(remaining) FROM certs WHERE user_id = ?1 AND expires_at < ?2), 0) WHERE id = ?1`).bind(userId, cutoff),
    env.DB.prepare('UPDATE certs SET remaining = 0 WHERE user_id = ? AND expires_at < ?').bind(userId, cutoff),
  ]);
}

async function me(env, userId) {
  await releaseExpired(env, userId);
  const user = await env.DB.prepare('SELECT id, phone, name, balance, flagged FROM users WHERE id = ?').bind(userId).first();
  const held = await env.DB.prepare('SELECT COALESCE(SUM(remaining), 0) AS total FROM certs WHERE user_id = ?').bind(userId).first();
  const { results } = await env.DB.prepare(
    `SELECT v.hash, v.amount, v.status, v.created_at, v.payer_id, p.name AS payer, m.name AS merchant
     FROM vouchers v JOIN users p ON p.id = v.payer_id JOIN users m ON m.id = v.merchant_id
     WHERE v.payer_id = ?1 OR v.merchant_id = ?1 ORDER BY v.created_at DESC LIMIT 30`).bind(userId).all();
  return { user, held: held.total, serverKey: (await serverKeys(env)).publicJwk, activity: results };
}

function checkCredentials(body) {
  const phone = String(body.phone ?? '').replace(/\s/g, '');
  const pin = String(body.pin ?? '');
  if (!/^\+?\d{9,13}$/.test(phone)) throw new Fail('Enter a phone number with 9 to 13 digits');
  if (!/^\d{6,12}$/.test(pin)) throw new Fail('PIN must be 6 to 12 digits');
  return { phone, pin };
}

const routes = {
  async 'POST /api/register'(request, env, body) {
    const { phone, pin } = checkCredentials(body);
    const name = String(body.name ?? '').trim().slice(0, 30);
    if (!name) throw new Fail('Enter your name');
    const salt = randomId(16);
    let row;
    try {
      row = await env.DB.prepare(
        'INSERT INTO users (phone, name, pin_hash, pin_salt, balance, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
        .bind(phone, name, await hashPin(pin, salt), salt, Number(env.STARTING_BALANCE), now()).first();
    } catch (e) {
      if (String(e).includes('UNIQUE')) throw new Fail('That number already has an account', 409);
      throw e;
    }
    return json(await me(env, row.id), 201, await startSession(env, row.id));
  },

  async 'POST /api/login'(request, env, body) {
    const { phone, pin } = checkCredentials(body);
    const user = await env.DB.prepare('SELECT * FROM users WHERE phone = ?').bind(phone).first();
    if (user && user.locked_until > now()) throw new Fail('Too many tries. Wait 15 minutes.', 429);
    if (!user || (await hashPin(pin, user.pin_salt)) !== user.pin_hash) {
      if (user) {
        // 5 wrong PINs locks the account for 15 minutes
        await env.DB.prepare(`UPDATE users SET locked_until = CASE WHEN fails >= 4 THEN ? ELSE locked_until END,
            fails = CASE WHEN fails >= 4 THEN 0 ELSE fails + 1 END WHERE id = ?`).bind(now() + 900, user.id).run();
      }
      throw new Fail('Wrong phone number or PIN', 401);
    }
    await env.DB.prepare('UPDATE users SET fails = 0 WHERE id = ?').bind(user.id).run();
    return json(await me(env, user.id), 200, await startSession(env, user.id));
  },

  async 'POST /api/logout'(request, env) {
    const token = cookieToken(request);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha(token)).run();
    return json({ ok: true }, 200, { 'set-cookie': 'session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0' });
  },

  async 'GET /api/me'(request, env) {
    return json(await me(env, (await currentUser(request, env)).id));
  },

  // Load the offline wallet: the server holds the money and signs a certificate for this device.
  async 'POST /api/allowance'(request, env, body) {
    const user = await currentUser(request, env);
    await releaseExpired(env, user.id);
    const amount = body.amount;
    const deviceKey = String(body.deviceKey ?? '');
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Fail('Enter an amount');
    if (!/^[\w-]{87}$/.test(deviceKey)) throw new Fail('Bad device key');
    if (user.flagged) throw new Fail('Offline payments are blocked on this account', 403);

    const certId = randomId(12);
    const expires = now() + Number(env.ALLOWANCE_HOURS) * 3600;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO certs (id, user_id, device_key, amount, remaining, expires_at, created_at)
          SELECT ?1, ?2, ?3, ?4, ?4, ?5, ?6
          WHERE (SELECT balance FROM users WHERE id = ?2 AND flagged = 0) >= ?4
            AND (SELECT COALESCE(SUM(remaining), 0) FROM certs WHERE user_id = ?2) + ?4 <= ?7`)
        .bind(certId, user.id, deviceKey, amount, expires, now(), Number(env.MAX_HELD)),
      env.DB.prepare('UPDATE users SET balance = balance - ?1 WHERE id = ?2 AND EXISTS (SELECT 1 FROM certs WHERE id = ?3)')
        .bind(amount, user.id, certId),
    ]);
    if (!await env.DB.prepare('SELECT 1 FROM certs WHERE id = ?').bind(certId).first()) {
      throw new Fail(`Not enough balance, or over the K${Number(env.MAX_HELD) / 100} offline limit`);
    }
    const { sign } = await serverKeys(env);
    const cert = await signCert(sign, {
      certId, payerId: user.id, name: user.name, deviceKey, limit: amount,
      perPayment: Math.min(amount, Number(env.MAX_PER_PAYMENT)), expires,
    });
    return json({ cert, ...(await me(env, user.id)) }, 201);
  },

  // Either side can upload a payment once it has a connection. Safe to repeat.
  async 'POST /api/settle'(request, env, body) {
    const user = await currentUser(request, env);
    const keys = await serverKeys(env);
    let payment;
    try {
      payment = await verifyPayment(body.payment, keys.verify);
    } catch (e) {
      throw new Fail(e.message);
    }
    const { cert, voucher, hash } = payment;
    if (user.id !== voucher.merchantId && user.id !== cert.payerId) throw new Fail('This payment is not yours', 403);
    if (voucher.merchantId === cert.payerId) throw new Fail('You cannot pay yourself');
    if (!await env.DB.prepare('SELECT 1 FROM users WHERE id = ?').bind(voucher.merchantId).first()) {
      throw new Fail('Unknown merchant');
    }
    if (now() > cert.expires + Number(env.SYNC_GRACE_HOURS) * 3600) throw new Fail('Too late to settle this payment');

    // One transaction. "paid": covered by held money and the payment number is unused.
    // Otherwise the payer reused money: take it from their balance if possible, and flag them.
    const nonce = randomId();
    const mine = 'EXISTS (SELECT 1 FROM vouchers WHERE hash = ?1 AND nonce = ?2 AND status IN';
    await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO vouchers
          (hash, cert_id, seq, payer_id, merchant_id, amount, status, nonce, created_at)
          SELECT ?1, ?2, ?3, ?4, ?5, ?6,
            CASE
              WHEN NOT EXISTS (SELECT 1 FROM vouchers WHERE cert_id = ?2 AND seq = ?3)
                   AND (SELECT remaining FROM certs WHERE id = ?2) >= ?6 THEN 'paid'
              WHEN (SELECT balance FROM users WHERE id = ?4) >= ?6 THEN 'recovered'
              ELSE 'rejected'
            END, ?7, ?8`)
        .bind(hash, voucher.certId, voucher.seq, cert.payerId, voucher.merchantId, voucher.amount, nonce, now()),
      env.DB.prepare(`UPDATE certs SET remaining = remaining - ?3 WHERE id = ?4 AND ${mine} ('paid'))`)
        .bind(hash, nonce, voucher.amount, voucher.certId),
      env.DB.prepare(`UPDATE users SET balance = balance - ?3 WHERE id = ?4 AND ${mine} ('recovered'))`)
        .bind(hash, nonce, voucher.amount, cert.payerId),
      env.DB.prepare(`UPDATE users SET balance = balance + ?3 WHERE id = ?4 AND ${mine} ('paid', 'recovered'))`)
        .bind(hash, nonce, voucher.amount, voucher.merchantId),
      env.DB.prepare(`UPDATE users SET flagged = 1 WHERE id = ?3 AND ${mine} ('recovered', 'rejected'))`)
        .bind(hash, nonce, cert.payerId),
    ]);
    const saved = await env.DB.prepare('SELECT status, amount FROM vouchers WHERE hash = ?').bind(hash).first();
    return json(saved);
  },
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      const handler = routes[`${request.method} ${url.pathname}`];
      if (!handler) throw new Fail('Not found', 404);
      let body = {};
      if (request.method === 'POST') {
        // Requiring JSON blocks plain cross-site form posts.
        if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Fail('Send JSON', 415);
        body = await request.json().catch(() => { throw new Fail('Bad JSON'); });
        if (!body || typeof body !== 'object') throw new Fail('Bad JSON');
      }
      await setup(env);
      return await handler(request, env, body);
    } catch (e) {
      if (!(e instanceof Fail)) console.error(e);
      return json({ error: e instanceof Fail ? e.message : 'Something went wrong' }, e.status || 500);
    }
  },
};
