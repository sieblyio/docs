---
title: "OKX Demo Trading API in TypeScript and Node.js"
description: "Use the OKX demo trading API in TypeScript and Node.js to compare demo prices, place Spot and perpetual orders, stream updates, amend and cancel orders."
faq:
  - q: "Does OKX have a testnet?"
    a: "OKX provides Demo Trading, which uses simulated funds. Enable it in the OKX TypeScript SDK by setting `demoTrading: true` on each REST and WebSocket client."
  - q: "Can I use OKX demo market data without an API key?"
    a: "Yes. The `compare` and `preview` commands and the public ticker stream read demo market data without credentials."
  - q: "Can I use the same API key for OKX live and demo trading?"
    a: "No. Use separate API keys created in each environment."
  - q: "How do I switch from OKX demo trading to live trading?"
    a: "The complete program always sends orders to demo trading. To implement live trading with the same SDK, create separate clients with live credentials and set `demoTrading: false`, or omit that option."
---

# OKX demo trading API {#testing-environments}

## Available environments

OKX supports **production** and **demo trading**. Regional selection and simulation are separate settings: `market` chooses the account's regional service, while `demoTrading` chooses demo routing. Do not use `market: 'demo'`.

## Demo trading {#demo-trading}

Create an API key, secret and passphrase from OKX Demo Trading. Set `demoTrading: true` independently on `RestClient`, `WebsocketClient` and `WebsocketAPIClient` as needed. Use the same account region on each client.

<<< @/../examples/demo-clients.ts

This example constructs global demo clients without making requests. For a regional account, set the appropriate `market` on both clients as described in [Configuration](/guides/configuration#environments). Keep demo credentials in server-side environment variables, separate from live credentials.

## Coverage and limitations

The SDK supplies `x-simulated-trading: 1` for REST and selects demo WebSocket routes. No manual simulation header or URL override is needed. The default remains live trading.

Demo trading does not support every API feature. OKX explicitly excludes functions such as deposits, withdrawals and purchase/redemption. Confirm availability for your product and account region in [OKX's demo-trading documentation](https://www.okx.com/docs-v5/en/#overview-demo-trading-services).

<!--@include: @/.vitepress/shared/testing/limits.md-->

[Configuration](/guides/configuration) · [Authentication](/guides/authentication) · [Production usage](/guides/production)

## Run an OKX demo trading program {#okx-demo-program}

Install the [OKX SDK from Siebly](https://siebly.io/sdk/okx/javascript) in a new project using Node.js 24 or later:

```sh
mkdir okx-demo-trading
cd okx-demo-trading
npm install okx-api
```

Save the [complete OKX demo trading program](#complete-okx-demo-program) as `okx-demo-trading.mts`. Every order it sends goes to OKX demo trading. To create demo credentials, switch to Demo Trading in OKX and create an API key in that mode. Store the credentials in a `.env` file on your server and exclude that file from version control:

```dotenv
OKX_DEMO_API_KEY=your_demo_key
OKX_DEMO_API_SECRET=your_demo_secret
OKX_DEMO_API_PASSPHRASE=your_demo_passphrase
OKX_MARKET=GLOBAL
```

Use strict IP whitelists on the API key. Read permission is enough for account data; add trade permission only when sending or cancelling demo orders. Keep withdrawal permission disabled. The program reads only the `OKX_DEMO_*` credentials and stops if those credentials are missing or if the demo key equals `OKX_API_KEY`.

`OKX_MARKET` accepts `GLOBAL`, `OPENAPI_GLOBAL`, `EEA` or `US`. Set it to the region of your account. See [Regional services](/guides/configuration#environments).

## Compare OKX demo and live market data {#compare-okx-demo}

These commands read public data and need no credentials:

```sh
node okx-demo-trading.mts compare --inst BTC-USDT
node okx-demo-trading.mts preview --inst BTC-USDT --side buy --size 0.001 --offset 2
```

`compare` prints the last price, best bid and ask, available size at those prices, tick size, lot size and minimum order size from both environments. It creates an unauthenticated live client solely for these public reads.

`preview` prepares a post-only buy order 2% below the current demo bid. If you omit `--size`, it uses the instrument's minimum size from that environment. A calculated buy price is rounded down to the tick size and a sell price is rounded up. If you supply `--price` or `--size`, the value must match the instrument's increments.

## Place OKX Spot and perpetual demo orders {#place-okx-demo-orders}

Create a separate journal file for each test session with `--journal`, or omit the option to use `okx-demo-orders.json` in the current directory.

```sh
node --env-file=.env okx-demo-trading.mts account --inst BTC-USDT

node --env-file=.env okx-demo-trading.mts place --inst BTC-USDT --side buy --size 0.001 --offset 2 --send
```

`account` prints the account mode, position mode, API key permissions, trading balances, derivative positions and up to 100 open orders for the selected instrument.

| Command or option | Behaviour |
| --- | --- |
| `place`, `batch` | Preview the order unless `--send` is present |
| `--type post_only` | Default. Rejects a limit order that would immediately execute |
| `--type limit` | Places a limit order that can execute immediately at the limit price or better |
| `--type market` | Places a market order; `--size` is the base currency amount for Spot |
| `--inst BTC-USDT` | Spot order with `tdMode: 'cash'` |
| `--inst BTC-USDT-SWAP` | Perpetual swap order with `tdMode: 'cross'`; size is in contracts |

For perpetual swaps, the program reads the account's position mode before sending. In hedge mode it sets `posSide` to `long` or `short`; in net mode it sets `net`. A swap preview with no credentials leaves this field unset.

```sh
node --env-file=.env okx-demo-trading.mts place --inst BTC-USDT-SWAP --side buy --type market --size 1 --send

node --env-file=.env okx-demo-trading.mts place --inst BTC-USDT-SWAP --side sell --type market --size 1 --close --send
```

In net mode, `--close` marks a swap order as reduce-only. In hedge mode, selling with `--close` selects the long position and buying with `--close` selects the short position. The program leaves your account's leverage unchanged. See the [OKX futures API](/guides/okx-futures-api) for contract values and leverage.

## Send a batch of OKX demo orders {#batch-okx-demo-orders}

```sh
node --env-file=.env okx-demo-trading.mts batch --inst BTC-USDT --count 3 --offset 1 --send
```

This sends three post-only buy orders in one call to `submitMultipleOrders()`, at 1%, 2% and 3% below the current bid. A batch accepts 1 to 5 limit or post-only orders. Remove `--send` to preview them.

The program saves each generated client order ID to the journal before submitting the request. It then records the exchange order ID or the rejection returned for each order. One rejected order does not prevent the other orders in a batch from being accepted.

## Amend, inspect and cancel OKX demo orders {#manage-okx-demo-orders}

Replace `CLIENT_ORDER_ID` with a client order ID printed by the program or shown by `list`:

```sh
node --env-file=.env okx-demo-trading.mts list

node --env-file=.env okx-demo-trading.mts status --id CLIENT_ORDER_ID

node --env-file=.env okx-demo-trading.mts amend --id CLIENT_ORDER_ID --price 48000 --send

node --env-file=.env okx-demo-trading.mts cancel --id CLIENT_ORDER_ID --send
```

`status` shows the order state and the recent fills returned by `getFills()`. An amendment keeps the original order if OKX rejects the change. `cancel` first reads the order and sends a cancellation only if it is live or partially filled. It then reads the order again to show its latest state and filled quantity.

To cancel all remaining open orders saved in the journal:

```sh
node --env-file=.env okx-demo-trading.mts cleanup --send
```

`cleanup` leaves other orders on the demo account untouched and does not close positions. It queries each saved order in sequence, so use a new journal file when starting a fresh test session. Authenticated commands lock the journal while running. If a process is forcibly stopped, remove the corresponding `.lock` file only after confirming that no command is still using the journal.

If a submission times out, run `list` or `status` with the saved client order ID. The program never automatically resends an order. If OKX has reset the demo account or the order is older than its available order-details history, the lookup is reported as `unknown`.

## Stream OKX demo prices and order updates {#stream-okx-demo}

```sh
node okx-demo-trading.mts watch --inst BTC-USDT --seconds 10

node --env-file=.env okx-demo-trading.mts watch --inst BTC-USDT --seconds 60
```

The first command streams demo ticker prices. The second loads demo credentials and also subscribes to private `orders` updates for the selected instrument type. Run it while placing or cancelling orders in another terminal. The order channel sends subsequent changes; use `list` to retrieve existing orders.

The watch command stops after 10 seconds by default and accepts up to 300 seconds. If the connection drops, check the saved orders with `list`.

## Fix OKX demo trading API errors {#fix-okx-demo-errors}

| Problem | What to check |
| --- | --- |
| `50119`, API key does not exist | Create the key in Demo Trading and set `OKX_MARKET` to the account's region. |
| Authentication or permission error | Check the demo secret and passphrase, API key permissions and IP whitelist. |
| Instrument is not available | Try another instrument supported by OKX demo trading in your region. |
| Price or size validation fails | Run `compare` to read the demo instrument's tick size, lot size and minimum size. |
| Journal is locked | Wait for the other authenticated command to finish. |

See [OKX error handling](/guides/errors) for other SDK errors.

## OKX demo trading API questions {#okx-demo-faq}

### Does OKX have a testnet?

OKX provides Demo Trading, which uses simulated funds. Enable it in the OKX TypeScript SDK by setting `demoTrading: true` on each REST and WebSocket client.

### Can I use OKX demo market data without an API key?

Yes. The `compare` and `preview` commands and the public ticker stream read demo market data without credentials.

### Can I use the same API key for OKX live and demo trading?

No. Use separate API keys created in each environment.

### How do I switch from OKX demo trading to live trading?

The complete program always sends orders to demo trading. To implement live trading with the same SDK, create separate clients with live credentials and set `demoTrading: false`, or omit that option.

## Complete OKX demo trading program {#complete-okx-demo-program}

<<< @/../examples/okx-demo-trading.ts

- [OKX Spot API](/guides/okx-spot-api)
- [OKX demo trading FAQ](/faq/how-do-i-use-the-okx-demo-trading-api-in-nodejs)
- [Siebly crypto exchange SDKs](https://siebly.com/)
