// Makes the server signing key. --local writes .dev.vars; otherwise prints it for "wrangler secret put".
import { existsSync, writeFileSync } from 'node:fs';

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
if (process.argv.includes('--local')) {
  if (existsSync('.dev.vars')) console.log('.dev.vars already exists, keeping it');
  else writeFileSync('.dev.vars', `SIGNING_KEY='${jwk}'\n`);
} else {
  process.stdout.write(jwk);
}
