import { SCHEMA, ALTERS } from './schema.js';
import { demoRows } from './demo.js';
import { CATEGORIES, SHOP_ICONS, PRODUCT_ICONS, hueFor } from '../public/catalog.js';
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
  ready ??= (async () => {
    await env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q)));
    for (const q of ALTERS) {
      try { await env.DB.prepare(q).run(); } catch (e) { if (!/duplicate column/i.test(String(e))) throw e; }
    }
    if (env.DEMO_SHOPS !== 'false') await seedDemo(env);
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

// Fill the directory with demo shops, once. Safe to run again: every insert skips what is already there.
async function seedDemo(env) {
  const rows = demoRows();
  const have = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE phone LIKE 'DEMO-%'").first();
  const done = await env.DB.prepare("SELECT COUNT(*) AS n FROM products p JOIN users u ON u.id = p.user_id WHERE u.phone LIKE 'DEMO-%'").first();
  if (have.n >= rows.length && done.n >= rows.reduce((n, s) => n + s.products.length, 0)) return;
  // These accounts cannot be logged in to: the phone is not a number and the PIN hash is random.
  await env.DB.batch(rows.map((s) => env.DB.prepare(
    'INSERT OR IGNORE INTO users (phone, name, pin_hash, pin_salt, balance, created_at) VALUES (?, ?, ?, ?, 0, ?)')
    .bind(s.phone, s.name, randomId(32), randomId(16), now())));
  const more = [];
  for (const s of rows) {
    more.push(env.DB.prepare(`INSERT OR IGNORE INTO shops (user_id, name, area, is_open, icon, color, tagline, category, rating, hours, prep_min, base_orders)
        SELECT id, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12 FROM users WHERE phone = ?1`)
      .bind(s.phone, s.name, s.area, s.open, s.icon, s.hue, s.tagline, s.category, s.rating, s.hours, s.prep, s.base));
    for (const p of s.products) {
      more.push(env.DB.prepare(`INSERT INTO products (user_id, name, price, created_at, icon, tag, stock, available)
          SELECT u.id, ?2, ?3, ?4, ?5, ?6, ?7, ?8 FROM users u
          WHERE u.phone = ?1 AND NOT EXISTS (SELECT 1 FROM products x WHERE x.user_id = u.id AND x.name = ?2)`)
        .bind(s.phone, p.name, p.price, now(), p.icon, p.tag, p.stock, p.available));
    }
  }
  await env.DB.batch(more);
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
    `SELECT v.hash, v.amount, v.status, v.created_at, v.payer_id, p.name AS payer, COALESCE(ms.name, m.name) AS merchant, o.id AS order_id, o.items AS order_items
     FROM vouchers v JOIN users p ON p.id = v.payer_id JOIN users m ON m.id = v.merchant_id
     LEFT JOIN shops ms ON ms.user_id = v.merchant_id LEFT JOIN orders o ON o.paid_hash = v.hash
     WHERE v.payer_id = ?1 OR v.merchant_id = ?1 ORDER BY v.created_at DESC LIMIT 200`).bind(userId).all();
  const shop = await env.DB.prepare('SELECT name, area, is_open FROM shops WHERE user_id = ?').bind(userId).first();
  const work = await workShop(env, userId);
  const sell = work && await env.DB.prepare('SELECT user_id AS ownerId, name, area, is_open, icon, category, tagline FROM shops WHERE user_id = ?').bind(work.shopId).first();
  const products = sell ? (await env.DB.prepare(
    'SELECT id, name, price, available, stock, icon, tag FROM products WHERE user_id = ? ORDER BY id').bind(work.shopId).all()).results : [];
  const staff = shop ? (await env.DB.prepare(
    'SELECT u.id, u.name, u.phone FROM staff s JOIN users u ON u.id = s.user_id WHERE s.shop_id = ? ORDER BY s.created_at').bind(userId).all()).results : [];
  const place = sell && { ...sell, isOpen: !!sell.is_open, products };
  if (place) delete place.is_open;
  return {
    user, held: held.total, serverKey: (await serverKeys(env)).publicJwk, activity: results.map(({ order_items, ...a }) => ({ ...a, items: order_items ? itemsText(JSON.parse(order_items)) : null })),
    shop: work?.role === 'owner' ? { ...place, staff } : null, till: work?.role === 'staff' ? place : null,
    limits: await limitsFor(env, userId), isAdmin: isAdminPhone(env, user.phone),
  };
}


// Spending limits: each person can only lower the limits the server sets.
async function limitsFor(env, userId) {
  const s = await env.DB.prepare('SELECT pay_limit, wallet_limit FROM settings WHERE user_id = ?').bind(userId).first();
  const maxPay = Number(env.MAX_PER_PAYMENT), maxWallet = Number(env.MAX_HELD);
  return {
    payLimit: Math.min(s?.pay_limit ?? maxPay, maxPay), walletLimit: Math.min(s?.wallet_limit ?? maxWallet, maxWallet),
    maxPay, maxWallet,
  };
}

const isAdminPhone = (env, phone) =>
  String(env.ADMIN_PHONES ?? '').split(',').map((p) => p.trim()).filter(Boolean).includes(phone);

async function adminUser(request, env) {
  const user = await currentUser(request, env);
  if (!isAdminPhone(env, user.phone)) throw new Fail('Admins only', 403);
  return user;
}

const audit = (env, actorId, action, targetId, detail = '') =>
  env.DB.prepare('INSERT INTO audit (at, actor_id, action, target_id, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(now(), actorId, action, targetId, detail);

const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const whole = (v, min, max, what) => {
  if (!Number.isSafeInteger(v) || v < min || v > max) throw new Fail(`${what} must be between K${min / 100} and K${max / 100}`);
  return v;
};

// How a shop looks in the directory and on its page.
const shopCard = (r) => ({
  id: r.id, name: r.name, area: r.area, isOpen: !!r.isOpen, icon: r.icon || '🏪', hue: r.color ?? hueFor(r.name),
  tagline: r.tagline || '', category: r.category || '', rating: r.rating == null ? null : r.rating / 10,
  hours: r.hours || '', prepMin: r.prepMin ?? null, orders: r.orders ?? 0, items: r.items, fav: !!r.fav, demo: !!r.demo,
});

const CAT = 2 * 3600;   // Lusaka is UTC+2 all year
const dayStart = (t) => Math.floor((t + CAT) / 86400) * 86400 - CAT;
const dayName = (t) => new Date((t + CAT) * 1000).toISOString().slice(0, 10);
const itemsText = (items) => items.map((i) => `${i.qty} × ${i.name}`).join(', ');
const inStock = (p) => p.available && (p.stock === null || p.stock > 0);

// The shop a person works at: their own, or one they were added to as staff.
async function workShop(env, userId) {
  if (await env.DB.prepare('SELECT 1 FROM shops WHERE user_id = ?').bind(userId).first()) return { shopId: userId, role: 'owner' };
  const s = await env.DB.prepare('SELECT shop_id FROM staff WHERE user_id = ? LIMIT 1').bind(userId).first();
  return s ? { shopId: s.shop_id, role: 'staff' } : null;
}
const canRun = async (env, userId, shopId) => (await workShop(env, userId))?.shopId === shopId;

// Put stock back (an order was cancelled or could not be completed).
const restock = (env, items) => Promise.all(items.map((i) =>
  env.DB.prepare('UPDATE products SET stock = stock + ? WHERE id = ? AND stock IS NOT NULL').bind(i.qty, i.id).run()));

// Today's takings for a shop (counted when payments reach the server, Lusaka time).
async function dayReport(env, shopId) {
  const t = now(), start = dayStart(t), day = dayName(t);
  const app = await env.DB.prepare(
    "SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total FROM vouchers WHERE merchant_id = ? AND status IN ('paid','recovered') AND created_at >= ?")
    .bind(shopId, start).first();
  const byProduct = new Map();
  const add = (name, qty, price) => {
    const r = byProduct.get(name) || { name, qty: 0, total: 0 };
    r.qty += qty; r.total += qty * price; byProduct.set(name, r);
  };
  for (const r of (await env.DB.prepare('SELECT name, qty, price FROM sale_items WHERE shop_id = ? AND created_at >= ?').bind(shopId, start).all()).results) add(r.name, r.qty, r.price);
  const orders = (await env.DB.prepare("SELECT items FROM orders WHERE shop_id = ? AND status = 'collected' AND updated_at >= ?").bind(shopId, start).all()).results;
  for (const o of orders) for (const i of JSON.parse(o.items)) add(i.name, i.qty, i.price);
  const cancelled = await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE shop_id = ? AND status = 'cancelled' AND updated_at >= ?").bind(shopId, start).first();
  const closing = await env.DB.prepare('SELECT app_total, app_count, cash, note, created_at FROM closings WHERE shop_id = ? AND day = ?').bind(shopId, day).first();
  const recent = (await env.DB.prepare('SELECT day, app_total, app_count, cash, note FROM closings WHERE shop_id = ? ORDER BY day DESC LIMIT 14').bind(shopId).all()).results;
  return {
    day, app, orders: { collected: orders.length, cancelled: cancelled.n },
    byProduct: [...byProduct.values()].sort((a, b) => b.total - a.total), closing, recent,
  };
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
      throw new Fail('Wrong phone number or PIN. New here? Tap "Create an account".', 401);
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

    const limits = await limitsFor(env, user.id);
    const certId = randomId(12);
    const expires = now() + Number(env.ALLOWANCE_HOURS) * 3600;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO certs (id, user_id, device_key, amount, remaining, expires_at, created_at)
          SELECT ?1, ?2, ?3, ?4, ?4, ?5, ?6
          WHERE (SELECT balance FROM users WHERE id = ?2 AND flagged = 0) >= ?4
            AND (SELECT COALESCE(SUM(remaining), 0) FROM certs WHERE user_id = ?2) + ?4 <= ?7`)
        .bind(certId, user.id, deviceKey, amount, expires, now(), limits.walletLimit),
      env.DB.prepare('UPDATE users SET balance = balance - ?1 WHERE id = ?2 AND EXISTS (SELECT 1 FROM certs WHERE id = ?3)')
        .bind(amount, user.id, certId),
    ]);
    if (!await env.DB.prepare('SELECT 1 FROM certs WHERE id = ?').bind(certId).first()) {
      throw new Fail(`Not enough balance, or over your K${limits.walletLimit / 100} offline limit`);
    }
    const { sign } = await serverKeys(env);
    const cert = await signCert(sign, {
      certId, payerId: user.id, name: user.name, deviceKey, limit: amount,
      perPayment: Math.min(amount, limits.payLimit), expires,
    });
    return json({ cert, ...(await me(env, user.id)) }, 201);
  },

  async 'POST /api/settings'(request, env, body) {
    const user = await currentUser(request, env);
    const { maxPay, maxWallet } = await limitsFor(env, user.id);
    const pay = whole(body.payLimit, 100, maxPay, 'Most per payment');
    const wallet = whole(body.walletLimit, 100, maxWallet, 'Most offline');
    await env.DB.prepare(`INSERT INTO settings (user_id, pay_limit, wallet_limit) VALUES (?1, ?2, ?3)
        ON CONFLICT(user_id) DO UPDATE SET pay_limit = ?2, wallet_limit = ?3`).bind(user.id, pay, wallet).run();
    return json(await me(env, user.id));
  },

  async 'POST /api/shop'(request, env, body) {
    const user = await currentUser(request, env);
    const name = text(body.name, 24);
    if (!name) throw new Fail('Enter a shop name');
    const icon = SHOP_ICONS.includes(body.icon) ? body.icon : null;
    const category = CATEGORIES.includes(body.category) ? body.category : null;
    await env.DB.prepare(`INSERT INTO shops (user_id, name, area, icon, category, tagline) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT(user_id) DO UPDATE SET name = ?2, area = ?3, icon = COALESCE(?4, icon), category = COALESCE(?5, category),
          tagline = COALESCE(?6, tagline)`)
      .bind(user.id, name, text(body.area, 30), icon, category, body.tagline === undefined ? null : text(body.tagline, 40)).run();
    return json(await me(env, user.id));
  },

  async 'POST /api/product'(request, env, body) {
    const user = await currentUser(request, env);
    if (!await env.DB.prepare('SELECT 1 FROM shops WHERE user_id = ?').bind(user.id).first()) throw new Fail('Set up your shop first');
    const name = text(body.name, 30);
    if (!name) throw new Fail('Enter a product name');
    const price = whole(body.price, 1, Number(env.MAX_PER_PAYMENT), 'Price');
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM products WHERE user_id = ?').bind(user.id).first();
    if (count.n >= 40) throw new Fail('A shop can list up to 40 products');
    await env.DB.prepare('INSERT INTO products (user_id, name, price, created_at, icon) VALUES (?, ?, ?, ?, ?)')
      .bind(user.id, name, price, now(), PRODUCT_ICONS.includes(body.icon) ? body.icon : null).run();
    return json(await me(env, user.id), 201);
  },

  async 'POST /api/product/delete'(request, env, body) {
    const user = await currentUser(request, env);
    await env.DB.prepare('DELETE FROM products WHERE id = ? AND user_id = ?').bind(Number(body.id), user.id).run();
    return json(await me(env, user.id));
  },

  // ---- Customer side: shop directory, favourites, orders
  async 'GET /api/shops'(request, env) {
    const user = await currentUser(request, env);
    const { results } = await env.DB.prepare(
      `SELECT s.user_id AS id, s.name, s.area, s.is_open AS isOpen, s.icon, s.color, s.tagline, s.category, s.rating, s.hours, s.prep_min AS prepMin,
         s.base_orders + (SELECT COUNT(*) FROM orders o WHERE o.shop_id = s.user_id AND o.status = 'collected') AS orders,
         (SELECT COUNT(*) FROM products p WHERE p.user_id = s.user_id AND p.available = 1 AND (p.stock IS NULL OR p.stock > 0)) AS items,
         EXISTS (SELECT 1 FROM favorites f WHERE f.user_id = ?1 AND f.shop_id = s.user_id) AS fav,
         u.phone LIKE 'DEMO-%' AS demo
       FROM shops s JOIN users u ON u.id = s.user_id
       WHERE s.user_id != ?1 AND (?2 = 1 OR u.phone NOT LIKE 'DEMO-%')
       ORDER BY fav DESC, s.name COLLATE NOCASE LIMIT 200`).bind(user.id, env.DEMO_SHOPS === 'false' ? 0 : 1).all();
    return json({ shops: results.map(shopCard) });
  },

  async 'GET /api/shop/view'(request, env) {
    const user = await currentUser(request, env);
    const id = Number(new URL(request.url).searchParams.get('id'));
    const row = await env.DB.prepare(
      `SELECT s.user_id AS id, s.name, s.area, s.is_open AS isOpen, s.icon, s.color, s.tagline, s.category, s.rating, s.hours, s.prep_min AS prepMin,
         s.base_orders + (SELECT COUNT(*) FROM orders o WHERE o.shop_id = s.user_id AND o.status = 'collected') AS orders,
         EXISTS (SELECT 1 FROM favorites f WHERE f.user_id = ? AND f.shop_id = s.user_id) AS fav, u.phone LIKE 'DEMO-%' AS demo
       FROM shops s JOIN users u ON u.id = s.user_id WHERE s.user_id = ?`).bind(user.id, id).first();
    if (!row) throw new Fail('Shop not found', 404);
    const { results } = await env.DB.prepare('SELECT id, name, price, available, stock, icon, tag FROM products WHERE user_id = ? ORDER BY id').bind(id).all();
    return json({
      shop: shopCard(row),
      products: results.map((p) => ({
        id: p.id, name: p.name, price: p.price, icon: p.icon, tag: p.tag,
        soldOut: !inStock(p), left: p.stock !== null && p.stock <= 5 ? p.stock : null,
      })),
    });
  },

  async 'POST /api/favorite'(request, env, body) {
    const user = await currentUser(request, env);
    const q = body.on
      ? 'INSERT OR IGNORE INTO favorites (user_id, shop_id) VALUES (?, ?)'
      : 'DELETE FROM favorites WHERE user_id = ? AND shop_id = ?';
    await env.DB.prepare(q).bind(user.id, Number(body.shopId)).run();
    return json({ ok: true });
  },

  // Order ahead. Pay when collecting: the shop shows a code for this order.
  async 'POST /api/order'(request, env, body) {
    const user = await currentUser(request, env);
    const shopId = Number(body.shopId);
    const shop = await env.DB.prepare('SELECT is_open FROM shops WHERE user_id = ?').bind(shopId).first();
    if (!shop) throw new Fail('Shop not found', 404);
    if (!shop.is_open) throw new Fail('This shop is closed right now');
    if (await canRun(env, user.id, shopId)) throw new Fail('You work at this shop');
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 20) throw new Fail('Pick at least one item');
    const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND status IN ('placed','preparing','ready')").bind(user.id).first();
    if (open.n >= 5) throw new Fail('You have 5 open orders. Collect or cancel one first.');

    const wanted = new Map();
    for (const i of body.items) {
      const qty = Number(i.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 20) throw new Fail('Quantity must be 1 to 20');
      wanted.set(Number(i.id), (wanted.get(Number(i.id)) || 0) + qty);
    }
    const items = [];
    for (const [id, qty] of wanted) {
      const p = await env.DB.prepare('SELECT id, name, price, available, stock FROM products WHERE id = ? AND user_id = ?').bind(id, shopId).first();
      if (!p) throw new Fail('An item is no longer on the menu');
      if (!inStock(p) || (p.stock !== null && p.stock < qty)) throw new Fail(`${p.name} is sold out or short`);
      items.push({ id: p.id, name: p.name, price: p.price, qty });
    }
    const total = items.reduce((n, i) => n + i.price * i.qty, 0);
    if (total > Number(env.MAX_PER_PAYMENT)) throw new Fail(`Orders over K${Number(env.MAX_PER_PAYMENT) / 100} cannot be paid offline. Split it in two.`);

    // Reserve stock item by item; undo if one fails.
    const taken = [];
    for (const i of items) {
      const r = await env.DB.prepare('UPDATE products SET stock = stock - ?1 WHERE id = ?2 AND stock IS NOT NULL AND stock >= ?1').bind(i.qty, i.id).run();
      const tracked = await env.DB.prepare('SELECT stock FROM products WHERE id = ?').bind(i.id).first();
      if (r.meta.changes) taken.push(i);
      else if (tracked.stock !== null) { await restock(env, taken); throw new Fail(`${i.name} just sold out`); }
    }
    const row = await env.DB.prepare(
      `INSERT INTO orders (shop_id, customer_id, items, total, note, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'placed', ?, ?) RETURNING id`)
      .bind(shopId, user.id, JSON.stringify(items), total, text(body.note, 80), now(), now()).first();
    return json({ id: row.id, total }, 201);
  },

  // My orders, and (for a shop owner or helper) the shop's incoming orders.
  async 'GET /api/orders'(request, env) {
    const user = await currentUser(request, env);
    const parse = (o) => ({ ...o, items: JSON.parse(o.items) });
    // Demo shops have nobody behind them, so their orders move along on their own, one step every DEMO_STEP_SECONDS.
    const t = now();
    const step = Number(env.DEMO_STEP_SECONDS ?? 12);
    const demoShop = "shop_id IN (SELECT id FROM users WHERE phone LIKE 'DEMO-%')";
    await env.DB.batch([
      env.DB.prepare(`UPDATE orders SET status = 'preparing', updated_at = ?1 WHERE status = 'placed' AND customer_id = ?2 AND created_at <= ?1 - ?3 AND ${demoShop}`).bind(t, user.id, step),
      env.DB.prepare(`UPDATE orders SET status = 'ready', updated_at = ?1 WHERE status = 'preparing' AND customer_id = ?2 AND updated_at <= ?1 - ?3 AND ${demoShop}`).bind(t, user.id, step),
    ]);
    const mine = (await env.DB.prepare(
      `SELECT o.id, o.shop_id AS shopId, s.name AS shop, s.icon, s.color AS hue, u.phone LIKE 'DEMO-%' AS demo,
         o.items, o.total, o.note, o.status, o.created_at, o.updated_at
       FROM orders o JOIN shops s ON s.user_id = o.shop_id JOIN users u ON u.id = o.shop_id
       WHERE o.customer_id = ? ORDER BY o.id DESC LIMIT 50`).bind(user.id).all()).results
      .map((o) => ({ ...parse(o), demo: !!o.demo, icon: o.icon || '🏪', hue: o.hue ?? hueFor(o.shop) }));
    const work = await workShop(env, user.id);
    const incoming = work ? (await env.DB.prepare(
      `SELECT o.id, o.customer_id AS customerId, u.name AS customer, o.items, o.total, o.note, o.status, o.created_at, o.updated_at
       FROM orders o JOIN users u ON u.id = o.customer_id
       WHERE o.shop_id = ?1 AND (o.status IN ('placed','preparing','ready') OR o.updated_at > ?2) ORDER BY o.id DESC LIMIT 100`)
      .bind(work.shopId, now() - 86400).all()).results.map(parse) : [];
    return json({ mine, incoming });
  },

  async 'POST /api/order/status'(request, env, body) {
    const user = await currentUser(request, env);
    const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(Number(body.id)).first();
    if (!order) throw new Fail('Order not found', 404);
    const next = String(body.status);
    const isShop = await canRun(env, user.id, order.shop_id);
    if (!isShop && order.customer_id !== user.id) throw new Fail('Not your order', 403);
    const allowed = isShop
      ? { placed: ['preparing', 'ready', 'cancelled'], preparing: ['ready', 'cancelled'], ready: ['cancelled'] }
      : { placed: ['cancelled'] };
    if (!allowed[order.status]?.includes(next)) throw new Fail(`This order is ${order.status}`);
    const done = await env.DB.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND status = ?')
      .bind(next, now(), order.id, order.status).run();
    if (done.meta.changes && next === 'cancelled') await restock(env, JSON.parse(order.items));
    return json({ ok: true });
  },

  // ---- Shop side: open/closed, stock, helpers, sales items, end of day
  async 'POST /api/shop/open'(request, env, body) {
    const user = await currentUser(request, env);
    await env.DB.prepare('UPDATE shops SET is_open = ? WHERE user_id = ?').bind(body.open ? 1 : 0, user.id).run();
    return json(await me(env, user.id));
  },

  async 'POST /api/product/update'(request, env, body) {
    const user = await currentUser(request, env);
    const stock = body.stock === null || body.stock === undefined ? null : body.stock;
    if (stock !== null && (!Number.isInteger(stock) || stock < 0 || stock > 9999)) throw new Fail('Stock must be 0 to 9999, or empty for no count');
    await env.DB.prepare('UPDATE products SET available = ?, stock = ? WHERE id = ? AND user_id = ?')
      .bind(body.available ? 1 : 0, stock, Number(body.id), user.id).run();
    return json(await me(env, user.id));
  },

  async 'POST /api/staff/add'(request, env, body) {
    const user = await currentUser(request, env);
    if (!await env.DB.prepare('SELECT 1 FROM shops WHERE user_id = ?').bind(user.id).first()) throw new Fail('Set up your shop first');
    const phone = String(body.phone ?? '').replace(/\s/g, '');
    const helper = await env.DB.prepare('SELECT id FROM users WHERE phone = ?').bind(phone).first();
    if (!helper) throw new Fail('No account with that number. Ask them to sign up first.', 404);
    if (helper.id === user.id) throw new Fail('That is you');
    if (await env.DB.prepare('SELECT 1 FROM shops WHERE user_id = ?').bind(helper.id).first()) throw new Fail('They run their own shop');
    if (await env.DB.prepare('SELECT 1 FROM staff WHERE user_id = ? AND shop_id != ?').bind(helper.id, user.id).first()) throw new Fail('They already work at another shop');
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM staff WHERE shop_id = ?').bind(user.id).first();
    if (n.n >= 5) throw new Fail('Up to 5 helpers');
    await env.DB.prepare('INSERT OR IGNORE INTO staff (shop_id, user_id, created_at) VALUES (?, ?, ?)').bind(user.id, helper.id, now()).run();
    return json(await me(env, user.id), 201);
  },

  async 'POST /api/staff/remove'(request, env, body) {
    const user = await currentUser(request, env);
    await env.DB.prepare('DELETE FROM staff WHERE shop_id = ? AND user_id = ?').bind(user.id, Number(body.userId)).run();
    return json(await me(env, user.id));
  },

  // The shop phone reports which products a settled counter sale contained. Safe to repeat.
  async 'POST /api/sale/items'(request, env, body) {
    const user = await currentUser(request, env);
    const work = await workShop(env, user.id);
    if (!work) throw new Fail('No shop', 403);
    const hash = String(body.hash ?? '');
    const sale = await env.DB.prepare("SELECT 1 FROM vouchers WHERE hash = ? AND merchant_id = ? AND status IN ('paid','recovered')").bind(hash, work.shopId).first();
    if (!sale) throw new Fail('That payment has not settled yet', 409);
    if (!Array.isArray(body.items) || body.items.length > 40) throw new Fail('Bad items');
    for (const i of body.items) {
      const qty = Number(i.qty);
      const p = await env.DB.prepare('SELECT id, name, price FROM products WHERE id = ? AND user_id = ?').bind(Number(i.id), work.shopId).first();
      if (!p || !Number.isInteger(qty) || qty < 1 || qty > 99) continue;
      const r = await env.DB.prepare('INSERT OR IGNORE INTO sale_items (hash, shop_id, product_id, name, qty, price, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(hash, work.shopId, p.id, p.name, qty, p.price, now()).run();
      if (r.meta.changes) await env.DB.prepare('UPDATE products SET stock = MAX(stock - ?, 0) WHERE id = ? AND stock IS NOT NULL').bind(qty, p.id).run();
    }
    return json({ ok: true });
  },

  async 'GET /api/close/today'(request, env) {
    const user = await currentUser(request, env);
    if (!await env.DB.prepare('SELECT 1 FROM shops WHERE user_id = ?').bind(user.id).first()) throw new Fail('Set up your shop first');
    return json(await dayReport(env, user.id));
  },

  async 'POST /api/close'(request, env, body) {
    const user = await currentUser(request, env);
    if (!await env.DB.prepare('SELECT 1 FROM shops WHERE user_id = ?').bind(user.id).first()) throw new Fail('Set up your shop first');
    const cash = body.cash === undefined || body.cash === '' ? 0 : body.cash;
    if (!Number.isSafeInteger(cash) || cash < 0 || cash > 100000000) throw new Fail('Enter the cash counted, or leave it empty');
    const r = await dayReport(env, user.id);
    await env.DB.prepare(`INSERT INTO closings (shop_id, day, app_total, app_count, cash, note, closed_by, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?1, ?7)
        ON CONFLICT(shop_id, day) DO UPDATE SET app_total = ?3, app_count = ?4, cash = ?5, note = ?6, created_at = ?7`)
      .bind(user.id, r.day, r.app.total, r.app.count, cash, text(body.note, 120), now()).run();
    return json(await dayReport(env, user.id), 201);
  },

  // ---- Admin (phones listed in ADMIN_PHONES)
  async 'GET /api/admin/summary'(request, env) {
    await adminUser(request, env);
    const t = now();
    const users = await env.DB.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(balance), 0) AS balance, COALESCE(SUM(flagged), 0) AS flagged FROM users WHERE phone NOT LIKE 'DEMO-%'").first();
    const held = await env.DB.prepare('SELECT COALESCE(SUM(remaining), 0) AS total FROM certs WHERE expires_at > ?').bind(t).first();
    const byStatus = (await env.DB.prepare('SELECT status, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total FROM vouchers GROUP BY status').all()).results;
    const day = await env.DB.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total FROM vouchers WHERE created_at > ? AND status != ?').bind(t - 86400, 'rejected').first();
    const shops = await env.DB.prepare("SELECT COUNT(*) AS n FROM shops WHERE user_id IN (SELECT id FROM users WHERE phone NOT LIKE 'DEMO-%')").first();
    const orders = (await env.DB.prepare('SELECT status, COUNT(*) AS count FROM orders GROUP BY status').all()).results;
    return json({ users, heldNow: held.total, payments: byStatus, last24h: day, shops: shops.n, orders });
  },

  async 'GET /api/admin/users'(request, env) {
    await adminUser(request, env);
    const { results } = await env.DB.prepare(
      `SELECT u.id, u.name, u.phone, u.balance, u.flagged, u.created_at, s.name AS shop,
              (SELECT COALESCE(SUM(remaining), 0) FROM certs c WHERE c.user_id = u.id AND c.expires_at > ?) AS held
       FROM users u LEFT JOIN shops s ON s.user_id = u.id WHERE u.phone NOT LIKE 'DEMO-%' ORDER BY u.created_at DESC LIMIT 300`).bind(now()).all();
    return json({ users: results });
  },

  async 'GET /api/admin/payments'(request, env) {
    await adminUser(request, env);
    const { results } = await env.DB.prepare(
      `SELECT v.hash, v.amount, v.status, v.created_at, p.name AS payer, m.name AS merchant
       FROM vouchers v JOIN users p ON p.id = v.payer_id JOIN users m ON m.id = v.merchant_id
       ORDER BY v.created_at DESC LIMIT 150`).all();
    return json({ payments: results });
  },

  async 'GET /api/admin/audit'(request, env) {
    await adminUser(request, env);
    const { results } = await env.DB.prepare(
      `SELECT a.at, a.action, a.detail, x.name AS actor, t.name AS target FROM audit a
       LEFT JOIN users x ON x.id = a.actor_id LEFT JOIN users t ON t.id = a.target_id ORDER BY a.id DESC LIMIT 100`).all();
    return json({ audit: results });
  },

  // Adds play money to an account (pilot use). Always recorded in the audit log.
  async 'POST /api/admin/credit'(request, env, body) {
    const admin = await adminUser(request, env);
    const amount = whole(body.amount, 100, 500000, 'Amount');
    const done = await env.DB.batch([
      env.DB.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').bind(amount, Number(body.userId)),
      audit(env, admin.id, 'credit', Number(body.userId), `K${amount / 100}${body.note ? ` · ${text(body.note, 80)}` : ''}`),
    ]);
    if (!done[0].meta.changes) throw new Fail('No such user', 404);
    return json({ ok: true });
  },

  async 'POST /api/admin/flag'(request, env, body) {
    const admin = await adminUser(request, env);
    const flagged = body.flagged ? 1 : 0;
    const done = await env.DB.batch([
      env.DB.prepare('UPDATE users SET flagged = ? WHERE id = ?').bind(flagged, Number(body.userId)),
      audit(env, admin.id, flagged ? 'block' : 'unblock', Number(body.userId)),
    ]);
    if (!done[0].meta.changes) throw new Fail('No such user', 404);
    return json({ ok: true });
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
    if (user.id !== voucher.merchantId && user.id !== cert.payerId && !await canRun(env, user.id, voucher.merchantId)) {
      throw new Fail('This payment is not yours', 403);
    }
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
      // A payment whose reference is "o<order id>" completes that order when shop, customer and amount all match.
      env.DB.prepare(`UPDATE orders SET status = 'collected', paid_hash = ?1, updated_at = ?7
          WHERE id = ?3 AND shop_id = ?4 AND customer_id = ?5 AND total = ?6 AND status IN ('placed','preparing','ready')
            AND EXISTS (SELECT 1 FROM vouchers WHERE hash = ?1 AND nonce = ?2 AND status IN ('paid','recovered'))`)
        .bind(hash, nonce, Number(/^o(\d+)$/.exec(voucher.requestId)?.[1] ?? 0), voucher.merchantId, cert.payerId, voucher.amount, now()),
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
