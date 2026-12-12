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
];
