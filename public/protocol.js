// Offline payment format. Shared by the browser (merchant checks) and the Worker (settlement).
const enc = new TextEncoder();
const dec = new TextDecoder();
const ALG = { name: 'ECDSA', namedCurve: 'P-256' };
const SIG = { name: 'ECDSA', hash: 'SHA-256' };

export const b64u = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = (s) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const pack = (value) => b64u(enc.encode(JSON.stringify(value)));
const unpack = (s) => JSON.parse(dec.decode(unb64u(s)));

export const randomId = (n = 9) => b64u(crypto.getRandomValues(new Uint8Array(n)));

// The private key is not extractable: page code can use it but cannot read it out.
export async function newDeviceKey() {
  const pair = await crypto.subtle.generateKey(ALG, false, ['sign', 'verify']);
  return { privateKey: pair.privateKey, publicKey: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}

export const importPrivate = (jwk) => crypto.subtle.importKey('jwk', jwk, ALG, false, ['sign']);
export const importPublicJwk = ({ kty, crv, x, y }) =>
  crypto.subtle.importKey('jwk', { kty, crv, x, y }, ALG, false, ['verify']);
const importRaw = (s) => crypto.subtle.importKey('raw', unb64u(s), ALG, false, ['verify']);

async function signBody(key, value) {
  const body = pack(value);
  return `${body}.${b64u(await crypto.subtle.sign(SIG, key, enc.encode(body)))}`;
}

async function openSigned(key, token) {
  const [body, sig] = String(token).split('.');
  if (!body || !sig || !(await crypto.subtle.verify(SIG, key, unb64u(sig), enc.encode(body)))) {
    throw new Error('Signature check failed');
  }
  return { body, value: unpack(body) };
}

export const signCert = (serverKey, c) =>
  signBody(serverKey, [1, c.certId, c.payerId, c.name, c.deviceKey, c.limit, c.perPayment, c.expires]);

export function readCert(value) {
  const [v, certId, payerId, name, deviceKey, limit, perPayment, expires] = value;
  if (v !== 1) throw new Error('Unknown wallet version');
  return { certId, payerId, name, deviceKey, limit, perPayment, expires };
}

export const makeRequest = (r) => `OP1R|${pack([r.merchantId, r.name, r.amount, r.requestId])}`;

export function readRequest(text) {
  const [tag, body] = String(text).trim().split('|');
  if (tag !== 'OP1R' || !body) throw new Error('That is not a merchant request code');
  const [merchantId, name, amount, requestId] = unpack(body);
  if (!isAmount(amount) || !Number.isInteger(merchantId)) throw new Error('Bad request code');
  return { merchantId, name: String(name), amount, requestId: String(requestId) };
}

export async function makePayment(privateKey, certToken, v) {
  const voucher = await signBody(privateKey, [v.certId, v.seq, v.merchantId, v.amount, v.requestId, v.time]);
  return `OP1P|${certToken}|${voucher}`;
}

const isAmount = (n) => Number.isSafeInteger(n) && n > 0;

// Works with no network: needs only the server's public key.
export async function verifyPayment(text, serverPublicKey) {
  const [tag, certToken, voucherToken] = String(text).trim().split('|');
  if (tag !== 'OP1P' || !certToken || !voucherToken) throw new Error('That is not a payment code');
  const cert = readCert((await openSigned(serverPublicKey, certToken)).value);
  const signed = await openSigned(await importRaw(cert.deviceKey), voucherToken);
  const [certId, seq, merchantId, amount, requestId, time] = signed.value;
  if (certId !== cert.certId) throw new Error('Payment does not match the wallet');
  if (!isAmount(amount) || !Number.isInteger(seq) || seq < 1) throw new Error('Bad payment values');
  if (amount > cert.perPayment || amount > cert.limit) throw new Error('Amount is over the offline limit');
  if (!Number.isInteger(time) || time > cert.expires) throw new Error('Offline wallet had expired');
  // Identity is the signed content, not the signature bytes.
  const hash = b64u(await crypto.subtle.digest('SHA-256', enc.encode(signed.body)));
  return { cert, hash, voucher: { certId, seq, merchantId, amount, requestId, time } };
}
