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
**Demo shops:** ten shops are created automatically the first time the app runs (groceries, a chicken takeaway,
a pharmacy, an airtime hub, a fresh market, a barber, hardware, a bakery, print and stationery, a juice bar). Each has
its own icon, colour, tagline, opening hours, rating and order count, and products with icons, "Popular" and "New"
badges, stock counts and some sold-out items. Their orders move along by themselves (preparing, then ready), and
you pay a ready order from your own phone, so one person can try the whole flow alone. They are accounts nobody can
log in to. Set `DEMO_SHOPS` to `"false"` in `wrangler.jsonc` to hide them before a real pilot.

**Customer**
- **Shops:** a directory with search, category chips, sorting (A–Z, top rated, quickest, busiest), favourites and a
  *Surprise me* dice. Open a shop to see its figures, menu and badges (sold-out items are marked); tap a row to add it,
  add a note and *Place order*. You pay when you collect.
- **My orders:** a progress bar (sent, preparing, ready, collected), *Cancel* for a new order, *Order again* in one tap,
  and *Pay K..* for a ready demo order.
- **Pay:** load an offline wallet, scan the shop's code, pay with no network. Works for orders and for walk-in sales.
- **Activity:** statement with this month's totals, filters (sent, received, problems), a *By shop* view, and a shareable
  receipt for every payment, including the items.
- **Me:** personal limits (never higher than the server's caps), colours, log out.

**Shop**
- **Sell:** set up a shop with a name, tagline, category and icon, then products with prices and icons. Counter sales: tap items, *Charge*. It works offline.
- **Orders queue:** incoming orders with *Start*, *Ready*, *Cancel* and *Collect K..*. *Collect* shows the code for that
  order; when the customer's payment is accepted the order is completed, even with no network on either phone.
- **Open/closed** switch, **stock counts** (drop on every sale and order) and a **sold-out** toggle.
- **Close the day:** today's takings, sales by product, cash taken, a note, and a list of earlier days.
- **Helpers:** add a helper by phone number. Their *Sell* tab becomes your till (charge and handle orders) and never shows
  your balance, takings or edit controls.

**Admin (`/admin`):** people, money held, payments, orders, blocked accounts, add play money, block/unblock, audit log.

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
1. Make a customer account and a shop account. Shop: *Sell*, set up the shop, add 2 products (give one a stock count).
   Customer: *Me* then set limits if you like, *Pay* then load K200.
2. Customer: *Shops*, open the shop, add items, *Place order*. Shop: *Orders* shows it; tap *Start* then *Ready*.
3. Put both phones in aeroplane mode.
4. Shop: *Collect K..* on the order. Customer: scan, *Pay now*. Shop: scan the customer's code. The order completes.
5. Walk-in sale: shop taps items and *Charge*, customer pays the same way.
6. Turn the network on. *Activity* shows both payments as paid; tap one for the receipt. Shop: *Close the day*.

See [docs/DESIGN.md](docs/DESIGN.md) for the stack and the limits.
