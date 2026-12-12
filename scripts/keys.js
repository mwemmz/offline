// Local setup writes .dev.vars (the tests use the admin phone below).
// Without --local it prints a signing key for "wrangler secret put SIGNING_KEY" (optional: the Worker makes its own otherwise).
import { existsSync, writeFileSync } from 'node:fs';

if (process.argv.includes('--local')) {
  if (existsSync('.dev.vars')) console.log('.dev.vars already exists, keeping it');
  else writeFileSync('.dev.vars', "ADMIN_PHONES='0970000001'\nDEMO_STEP_SECONDS='1'\n");
} else {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  process.stdout.write(JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)));
}
