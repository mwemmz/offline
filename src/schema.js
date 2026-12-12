// The database schema. Every statement is IF NOT EXISTS, so it is safe to run repeatedly.
// To add features later, add new tables here rather than altering old ones. The Worker runs this on first use,
// so a freshly provisioned empty D1 database works without any CLI step.
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users ( id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL, pin_hash TEXT NOT NULL, pin_salt TEXT NOT NULL, balance INTEGER NOT NULL CHECK (balance >= 0), flagged INTEGER NOT NULL DEFAULT 0, fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL )`,
  `CREATE TABLE IF NOT EXISTS sessions ( token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL )`,
  `CREATE TABLE IF NOT EXISTS certs ( id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), device_key TEXT NOT NULL, amount INTEGER NOT NULL, remaining INTEGER NOT NULL CHECK (remaining >= 0), expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL )`,
  `CREATE INDEX IF NOT EXISTS certs_user ON certs(user_id)`,
  `CREATE TABLE IF NOT EXISTS vouchers ( hash TEXT PRIMARY KEY, cert_id TEXT NOT NULL REFERENCES certs(id), seq INTEGER NOT NULL, payer_id INTEGER NOT NULL, merchant_id INTEGER NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('paid','recovered','rejected')), nonce TEXT NOT NULL, created_at INTEGER NOT NULL )`,
  `CREATE INDEX IF NOT EXISTS vouchers_cert ON vouchers(cert_id, seq)`,
  `CREATE INDEX IF NOT EXISTS vouchers_payer ON vouchers(payer_id)`,
  `CREATE INDEX IF NOT EXISTS vouchers_merchant ON vouchers(merchant_id)`,
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS settings ( user_id INTEGER PRIMARY KEY REFERENCES users(id), pay_limit INTEGER, wallet_limit INTEGER )`,
  `CREATE TABLE IF NOT EXISTS shops ( user_id INTEGER PRIMARY KEY REFERENCES users(id), name TEXT NOT NULL, area TEXT NOT NULL DEFAULT '' )`,
  `CREATE TABLE IF NOT EXISTS products ( id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, price INTEGER NOT NULL CHECK (price > 0), created_at INTEGER NOT NULL )`,
  `CREATE INDEX IF NOT EXISTS products_user ON products(user_id)`,
  `CREATE TABLE IF NOT EXISTS audit ( id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor_id INTEGER NOT NULL, action TEXT NOT NULL, target_id INTEGER, detail TEXT NOT NULL DEFAULT '' )`,
  `CREATE TABLE IF NOT EXISTS orders ( id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES users(id), customer_id INTEGER NOT NULL REFERENCES users(id), items TEXT NOT NULL, total INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK (status IN ('placed','preparing','ready','collected','cancelled')), paid_hash TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL )`,
  `CREATE INDEX IF NOT EXISTS orders_shop ON orders(shop_id, status)`,
  `CREATE INDEX IF NOT EXISTS orders_customer ON orders(customer_id)`,
  `CREATE TABLE IF NOT EXISTS favorites ( user_id INTEGER NOT NULL, shop_id INTEGER NOT NULL, PRIMARY KEY (user_id, shop_id) )`,
  `CREATE TABLE IF NOT EXISTS staff ( shop_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (shop_id, user_id) )`,
  `CREATE TABLE IF NOT EXISTS sale_items ( hash TEXT NOT NULL, shop_id INTEGER NOT NULL, product_id INTEGER NOT NULL, name TEXT NOT NULL, qty INTEGER NOT NULL, price INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (hash, product_id) )`,
  `CREATE TABLE IF NOT EXISTS closings ( shop_id INTEGER NOT NULL, day TEXT NOT NULL, app_total INTEGER NOT NULL, app_count INTEGER NOT NULL, cash INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', closed_by INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (shop_id, day) )`,
];

// Columns added after the first release. Each runs once; "duplicate column" means it is already there.
export const ALTERS = [
  `ALTER TABLE shops ADD COLUMN is_open INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE products ADD COLUMN available INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE products ADD COLUMN stock INTEGER`,
  `ALTER TABLE shops ADD COLUMN icon TEXT`,
  `ALTER TABLE shops ADD COLUMN color INTEGER`,
  `ALTER TABLE shops ADD COLUMN tagline TEXT`,
  `ALTER TABLE shops ADD COLUMN category TEXT`,
  `ALTER TABLE shops ADD COLUMN rating INTEGER`,
  `ALTER TABLE shops ADD COLUMN hours TEXT`,
  `ALTER TABLE shops ADD COLUMN prep_min INTEGER`,
  `ALTER TABLE shops ADD COLUMN base_orders INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE products ADD COLUMN icon TEXT`,
  `ALTER TABLE products ADD COLUMN tag TEXT`,
];
