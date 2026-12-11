# Offline Pay (demo)

Pay a merchant when neither phone has a connection. The money settles later.
**Demo only: test balances, no real money, not connected to any mobile money provider.**

## How it works
1. **Online:** the customer loads an offline wallet. The server holds that money and signs a
   certificate for a key created on the phone.
2. **Offline:** the merchant shows a request QR. The customer scans it and shows a signed payment QR.
3. **Offline:** the merchant scans it and checks both signatures on their own phone.
4. **Later:** whichever side gets a connection first uploads it. It is paid once, however often it is sent.

## Run on your computer
Needs Node 22 or newer.

    npm install
    npm run setup:local   # signing key + local database
    npm run dev           # http://localhost:8787

To try it with one computer, open a normal window and a private window, make two accounts,
and use "Paste the code" in place of the camera.

## Tests
With `npm run dev` running:

    npm test                          # server rules
    npx playwright install chromium   # once
    npm run test:browser              # two "phones" with the network switched off

## Deploy to Cloudflare
One-time, from a computer with Node (the build server cannot do these):

    npm install
    npx wrangler login
    npx wrangler d1 create offline-db     # copy the database_id into wrangler.jsonc, commit, push
    npm run db:remote                     # creates the tables
    npm run keys:remote                   # server signing secret; run once (a new key breaks loaded wallets)

If the repo is connected in the Cloudflare dashboard (Workers Builds), the push then deploys it.
The worker name in `wrangler.jsonc` must match the Cloudflare project name (`offline`).
To deploy by hand instead: `npm run deploy`.

Open the `workers.dev` address on two phones. Camera scanning needs HTTPS, which that address has.
Each phone must open the app and log in while online before it can work offline.
Add it to the home screen for the demo.

On the free Workers plan, PIN hashing at login may exceed the CPU limit. If register or login
fails with error 1102, use the paid plan.

## Demo script (2 minutes)
1. Make a customer account and a shop account. Customer loads K200.
2. Put both phones in aeroplane mode.
3. Shop: *Get paid* K35. Customer: scan, *Pay now*. Shop: scan the customer's code.
4. Turn the network on and open *Activity*: the payment shows as paid.

See [docs/DESIGN.md](docs/DESIGN.md) for the stack and the limits.
