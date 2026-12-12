# Offline Pay (demo)

Pay a merchant when neither phone has a connection. The money settles later.
**Demo only: test balances, no real money, not connected to any mobile money provider.**

## How it works
1. **Online:** the customer loads an offline wallet. The server holds that money and signs a
   certificate for a key created on the phone.
2. **Offline:** the merchant shows a request QR. The customer scans it and shows a signed payment QR.
3. **Offline:** the merchant scans it and checks both signatures on their own phone.
4. **Later:** whichever side gets a connection first uploads it. It is paid once, however often it is sent.

## What is in the app
- **Pay:** load an offline wallet, scan a shop's code, pay with no network.
- **Get paid (shop mode):** set up a shop with products and prices, tap items, charge. Works offline once the
  shop is set up. Shows today's sales. A one-off amount is still available.
- **Activity:** statement with this month's totals, filters (sent, received, problems) and a shareable receipt
  for every payment, including the items sold.
- **Me:** personal limits (most in the offline wallet, most per payment, only ever lower than the server's caps),
  colours, log out.
- **Admin (`/admin`):** people, money held, payments, blocked accounts, add play money, block or unblock, and an
  audit log of every admin action.

## Run on your computer
Needs Node 22 or newer.

    npm install
    npm run setup:local   # writes .dev.vars (test admin phone 0970000001)
    npm run dev           # http://localhost:8787

To try it with one computer, open a normal window and a private window, make two accounts,
and use "Paste the code" in place of the camera.

## Tests
GitHub Actions (`.github/workflows/ci.yml`) runs both suites on every push and pull request. It does not deploy; Cloudflare does that.

With `npm run dev` running:

    npm test                          # server rules
    npx playwright install chromium   # once
    npm run test:browser              # two "phones" with the network switched off

## Deploy to Cloudflare
Nothing to run by hand. Connect the repo in the Cloudflare dashboard (Workers Builds) and push.
Cloudflare creates the D1 database on the first deploy; the Worker creates its own tables and
server signing key the first time it is called.

Admin: put your phone number (exactly as you signed up) in `ADMIN_PHONES` in `wrangler.jsonc`, commit and push.
Your account then shows an "Open admin dashboard" button on the *Me* tab. Several numbers: separate with commas.

Optional hardening (needs Node and `npx wrangler login`): keep the signing key out of the database with
`npm run keys:remote` (the secret then takes priority; do it before anyone loads a wallet, a new key breaks loaded wallets).
The worker name in `wrangler.jsonc` must match the Cloudflare project name (`offline`).
To deploy by hand instead: `npm run deploy`.

Open the `workers.dev` address on two phones. Camera scanning needs HTTPS, which that address has.
Each phone must open the app and log in while online before it can work offline.
Add it to the home screen for the demo.

On the free Workers plan, PIN hashing at login may exceed the CPU limit. If register or login
fails with error 1102, use the paid plan.

## Demo script (2 minutes)
1. Make a customer account and a shop account (set up the shop and 2 products while online). Customer loads K200.
2. Put both phones in aeroplane mode.
3. Shop: *Get paid*, tap two Bread and one Airtime, *Charge*. Customer: scan, *Pay now*. Shop: scan the customer's code.
4. Turn the network on and open *Activity*: the payment shows as paid. Tap it for the receipt.

See [docs/DESIGN.md](docs/DESIGN.md) for the stack and the limits.
