# Design

## What similar projects use
| Project | Stack | Taken from it |
|---|---|---|
| [HaloPay POS](https://github.com/HaloPaye/halopay-pos) | Next.js PWA, Stellar USDC, service worker | Installable web app, QR codes, no app store |
| [OFFPAY](https://github.com/anshuraj5679/offlinepay) | Kotlin Android, Solidity on Polygon testnet, BLE/NFC, Express | Signed vouchers, expiry, per-payment limit, locked balance |
| [GhostRail](https://github.com/fanwaz/ghostrail) * | Stellar testnet | Sign offline, queue, settle later |
| [Sozu Offline](https://github.com/Sozu-Capital/sozu-offline) * | Stellar, BLE mesh | A second spend fails at settlement |

\* Based on search result summaries only; the pages could not be opened.

## Our stack
| Part | Choice | Why |
|---|---|---|
| App | Plain HTML/CSS/JS PWA | Small download, runs on cheap Android phones, no build step |
| Offline | Service worker + IndexedDB | App opens and keeps payments with no network |
| Signing | Web Crypto, ECDSA P-256 | Built into browsers and Workers; private key is non-extractable |
| Transfer | QR codes (`qrcode-generator`, `jsQR`, bundled) | Works with a camera only |
| Server | Cloudflare Workers | Serves the app and API from one deploy |
| Database | Cloudflare D1 | Transactions for settlement |
| Money | Server ledger in ngwee | No crypto, no exchange rate, matches kwacha wallets |

No blockchain: a provider like a mobile money operator already keeps the ledger.

## Rules
- Money for offline spending is held up front (default max K500 held, K200 per payment).
- A wallet lasts 24 hours. Merchants have 72 more hours to sync, then unused money returns.
- Each payment has a number. A repeated number with different contents, or spending past the
  held amount, is a double spend: it is taken from the payer's balance if possible (`recovered`),
  otherwise refused (`rejected`), and the payer is blocked.

## Limits (say these in the demo)
- **Double spending is detected, not prevented.** Someone who tampers with the app or its storage
  can pay two offline merchants with the same money. A merchant can be left unpaid if the payer's
  balance cannot cover it. A real product needs secure hardware or a provider guarantee.
- A merchant who does not sync within 96 hours of the wallet load loses the payment.
- Phone numbers are not verified and no NRC is collected. A provider would handle identity.
- Both screens and cameras are needed; there is no feature phone or Bluetooth support.
- Not security reviewed. Handling real money would need Bank of Zambia approval and a licensed partner.


## Pilot features
| Area | How it works |
| --- | --- |
| Schema | `src/schema.js`, every statement `IF NOT EXISTS`, run once per Worker start. Add tables, do not alter old ones. |
| Shops | `shops` and `products` tables. The shop name goes into the request QR, so customers see it. The basket and item names stay on the shop phone and on the receipt. |
| Limits | `settings` table. A person can only lower the server's `MAX_HELD` and `MAX_PER_PAYMENT`. The per-payment limit is signed into the wallet certificate, so the merchant's phone enforces it offline. |
| Admin | Phones in the `ADMIN_PHONES` var. `credit` and `flag` actions write to the `audit` table. |
| Signing key | Stored in the `meta` table unless the `SIGNING_KEY` secret is set (the secret wins). |

## Known gaps before real use
- Registration is open to anyone with the link. Fine for play money, not for a wider pilot.
- Admin has no second factor; it relies on the admin's normal login.
- The signing key sits in the database by default. Move it to a secret before real money.
- Receipts are informal, not tax documents.
