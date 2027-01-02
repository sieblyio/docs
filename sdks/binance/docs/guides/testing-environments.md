---
title: "Binance Testnet API and Demo Trading in TypeScript & JavaScript"
description: "Use the Binance Testnet API in Node.js for Spot, USD-M Futures and COIN-M Futures. Compare prices, check demo balances, place and cancel test orders and stream WebSocket data."
faq:
  - q: "Does Binance have a testnet?"
    a: "Yes. Binance Spot Testnet is a separate environment with virtual balances and independent order books. For USD-M and COIN-M Futures, Binance Demo Trading provides the testing environment."
  - q: "What is the difference between Binance Testnet and Binance demo trading?"
    a: "Spot Testnet has its own prices and order books, and its balances reset monthly. Spot Demo Trading has prices and order books similar to the live exchange, and you can reset your demo balance in the Binance interface."
  - q: "Can I use the Binance Testnet API without an API key?"
    a: "Yes. Public market data, including order books, exchange information and public WebSocket streams, does not require an API key. Reading an account or placing and cancelling orders requires credentials created in that test environment."
  - q: "Can I use my Binance API key on Testnet?"
    a: "No. Create separate API keys for Spot Testnet, Binance Demo Trading and production. Restrict each key with a strict IP whitelist where the environment supports it, and grant only the permissions your application needs."
  - q: "How do I connect to the Binance Futures testnet?"
    a: "Create a USDMClient or CoinMClient with demoTrading: true and testnet: false. Use the same settings on WebsocketClient and supply futures credentials from Binance Demo Trading."
  - q: "How do I reset Binance Testnet funds?"
    a: "Binance resets Spot Testnet balances every month. In Binance Demo Trading, you can reset your balance from the Binance interface."
---

# Binance Testnet API and demo trading {#testing-environments}

Connect to Binance Spot Testnet and Binance Demo Trading with the open-source [`binance`](https://www.npmjs.com/package/binance) SDK from [Siebly](https://siebly.io/). Test orders in these environments use virtual funds.

## Available environments

| Product | Environment | SDK client | SDK option |
| --- | --- | --- | --- |
| Spot | Spot Testnet | `MainClient` | `testnet: true` |
| Spot | Demo Trading | `MainClient` | `demoTrading: true` |
| USDⓈ-M Futures | Demo Trading | `USDMClient` | `demoTrading: true` |
| COIN-M Futures | Demo Trading | `CoinMClient` | `demoTrading: true` |

Spot Testnet prices and order books are independent of the live exchange, and Binance sometimes releases new features there first. Spot Demo Trading follows the live exchange's features, and its prices and order books are similar to live markets.

Choose the product and environment together. An option on `MainClient` does not imply support for all of its endpoint families. Production is the default when `testnet` and `demoTrading` are false or omitted.

## Spot Testnet {#spot-testnet}

Create API credentials at [Spot Testnet](https://testnet.binance.vision/). Set `testnet: true` and `demoTrading: false` on `MainClient` and any Spot WebSocket clients. Supply the Testnet key and secret as `api_key` and `api_secret`.

Spot Testnet supports `/api` endpoints, not `/sapi`. Its data and virtual balances are periodically reset; consult the [Spot Testnet documentation](https://developers.binance.com/en/docs/products/spot/testnet/general-info) before depending on persistent account state.

## Demo trading {#demo-trading}

Create API credentials in [Binance Demo Trading](https://developers.binance.com/en/docs/products/spot/demo-mode/general-info). Set `demoTrading: true` and `testnet: false` on every client used for that environment:

<<< @/../examples/demo-clients.ts

This example constructs Spot clients without sending requests. For Futures, choose `USDMClient` or `CoinMClient` and the corresponding WebSocket market. Keep demo credentials separate from production and Spot Testnet credentials.

## Futures Testnet and futures demo {#futures-testnet}

Binance's futures documentation calls its demo host a testnet. In the SDK, use `demoTrading: true` on `USDMClient` or `CoinMClient` (and the matching WebSocket clients) with futures demo credentials. Leave `testnet` false or omitted for those clients; the two flags select different environments. Spot Testnet credentials will not work here.

Create a futures demo key in [Binance Demo Trading](https://developers.binance.com/en/docs/products/spot/demo-mode/general-info), then follow the [Futures API guide](/guides/futures-api) and the [USD-M order walkthrough](/guides/usdm-orders).

## Coverage and limitations

Do not enable both flags. The REST and WebSocket clients handle that combination differently. Avoid manual `baseUrl` or `wsUrl` overrides when using the environment flags; overrides can bypass SDK routing.

Use the futures demo key described above when running the futures examples. Follow the [Futures environment documentation](https://developers.binance.com/docs/derivatives/usds-margined-futures/general-info) for the selected product and verify the destination before authenticated operations.

Demo support does not extend automatically to Margin, Portfolio Margin, Options or every account endpoint. The [Spot demo documentation](https://developers.binance.com/en/docs/products/spot/demo-mode/general-info) also cautions that simulated market data and strategy outcomes do not represent live execution.

<!--@include: @/.vitepress/shared/testing/limits.md-->

[Configuration](/guides/configuration) · [Authentication](/guides/authentication) · [Production usage](/guides/production)

## Install the Binance Testnet program {#binance-test-program}

Use Node.js 24 or later and install the SDK:

```sh
mkdir binance-testnet
cd binance-testnet
npm install binance
```

Save the [complete Binance Testnet program](#complete-binance-testnet-program) as `binance-testnet.mts`. Without options, it uses Spot Testnet. Select `--product usdm` or `--product coinm` for futures demo trading. The program rejects production as an environment and never falls back to production credentials.

### Make a first Binance Testnet request in JavaScript {#binance-test-javascript}

To read a Testnet order book without running the full program, save this as `testnet-price.mjs` and run `node testnet-price.mjs`:

```js
import { MainClient } from 'binance';

const client = new MainClient({ testnet: true, demoTrading: false });
const book = await client.getOrderBook({ symbol: 'BTCUSDT', limit: 5 });

console.log({
  bid: book.bids[0],
  ask: book.asks[0],
});
```

## Compare Binance Testnet and demo market data {#compare-binance-testnet}

```sh
node binance-testnet.mts compare --product spot
node binance-testnet.mts compare --product usdm
node binance-testnet.mts compare --product coinm
node binance-testnet.mts snapshot --product spot --env demo --symbol ETHUSDT
```

These commands need no API key. `compare` reads the test environments and production for the same symbol. It prints the best bid and ask, spread, price tick, quantity step and minimum order value. Production is only read for this comparison. The `clockOffsetMs` column estimates how far Binance's clock is ahead of or behind the local clock.

The default symbol is `BTCUSDT` for Spot and USD-M Futures and `BTCUSD_PERP` for COIN-M Futures.

## Check Binance Testnet balances and demo positions {#binance-test-account}

Create the API key in the environment you selected. Where that environment supports IP restrictions, use a strict IP whitelist containing only your server's addresses. Grant the minimum permissions needed: read-only access for account checks, or trading permission for the product you are testing. Keep withdrawals disabled.

Store the HMAC keys in `.env`. You only need the pair for the product and environment you run:

```dotenv
BINANCE_SPOT_TESTNET_API_KEY=your_spot_testnet_key
BINANCE_SPOT_TESTNET_API_SECRET=your_spot_testnet_secret
BINANCE_SPOT_DEMO_API_KEY=your_spot_demo_key
BINANCE_SPOT_DEMO_API_SECRET=your_spot_demo_secret
BINANCE_USDM_DEMO_API_KEY=your_usdm_demo_key
BINANCE_USDM_DEMO_API_SECRET=your_usdm_demo_secret
BINANCE_COINM_DEMO_API_KEY=your_coinm_demo_key
BINANCE_COINM_DEMO_API_SECRET=your_coinm_demo_secret
```

Exclude the credentials and saved orders from version control:

```sh
printf '.env\nbinance-*.json\nbinance-*.json.*\n' >> .gitignore
chmod 600 .env
node --env-file=.env binance-testnet.mts account --product spot
node --env-file=.env binance-testnet.mts account --product usdm
```

`account` prints nonzero balances and open orders for the selected symbol. For futures, it also prints the position mode and any open position in that symbol.

## Place, change and cancel Binance test orders {#binance-test-orders}

Preview an order before sending it:

```sh
node binance-testnet.mts preview --product spot --value 200 --offset 2
node binance-testnet.mts preview --product usdm --value 200 --offset 2
node binance-testnet.mts preview --product coinm --value 200 --offset 2
```

The program calculates a limit buy 2% below the best bid in the selected environment. `--offset` accepts values greater than 0 and up to 5 percent. `--value` is in the quote currency for Spot and USD-M, and in USD for COIN-M. For BTCUSD_PERP, for example, each COIN-M contract is worth 100 USD, so a value of 200 gives two contracts.

Prices are rounded down to the symbol's tick size and quantities to its quantity step. The program then checks the price, quantity and notional limits from that environment's exchange information.

To have Binance validate a signed order without placing it, run:

```sh
node --env-file=.env binance-testnet.mts validate --product spot
node --env-file=.env binance-testnet.mts validate --product usdm
```

This calls `testNewOrder()` for Spot and `testOrder()` for USD-M. For COIN-M, use the local `preview` command.

Run a complete test:

```sh
node --env-file=.env binance-testnet.mts cycle --product spot --file spot-test-1.json --send
node --env-file=.env binance-testnet.mts cycle --product spot --env demo --file spot-demo-1.json --send
node --env-file=.env binance-testnet.mts cycle --product usdm --file usdm-demo-1.json --send
node --env-file=.env binance-testnet.mts cycle --product coinm --file coinm-demo-1.json --send
```

Before sending the order, the program saves its client order ID to the specified file. It then places a buy order, lowers its price by at least 0.5% and cancels the order. If you press Ctrl+C, the program attempts to cancel the saved order before exiting.

On Spot, changing the price calls `replaceOrder()`, which cancels the original order and submits a replacement. Both client order IDs are saved. On futures, `modifyOrder()` changes the existing order. Futures orders are post-only. The program reads the futures position mode and uses `BOTH` in one-way mode or `LONG` in hedge mode.

An order can fill if the market moves down, and cancelling it does not reverse a fill. Check the returned quantities and, for futures, the account's positions.

To manage a single order across several commands:

```sh
node --env-file=.env binance-testnet.mts place --file spot-manual-1.json --send
node --env-file=.env binance-testnet.mts status --file spot-manual-1.json
node --env-file=.env binance-testnet.mts amend --file spot-manual-1.json --send
node --env-file=.env binance-testnet.mts cancel --file spot-manual-1.json --send
```

`place`, `cycle`, `amend` and `cancel` print a preview unless you add `--send`. If you omit `--file`, the name is `binance-<product>-<environment>-<symbol>.json`. The program will not overwrite an existing order file. Start custom file names with `binance-` and end them with `.json`, as in these examples, to exclude them with the ignore rules above. It also rejects a file saved for a different product, environment or symbol.

## Recover a Binance test order after a timeout {#recover-binance-test-order}

If a submission times out, keep the order file. Binance may have accepted the order before the connection failed. Look up the saved client order IDs and cancel any remaining open order:

```sh
node --env-file=.env binance-testnet.mts status --product usdm --file usdm-demo-1.json
node --env-file=.env binance-testnet.mts cancel --product usdm --file usdm-demo-1.json --send
```

The program does not automatically resend orders. If Binance reports that an order does not exist, check the account directly on Binance before starting another test. Testnet resets can remove old orders. A failed Spot replacement can also leave a replacement ID in the file even though Binance never created that order.

If the process was killed, it may leave a `.lock` file beside the order file. Remove that lock only after confirming that no command is still using the order file.

## Stream Binance Testnet order books and account updates {#binance-test-websocket}

```sh
node binance-testnet.mts stream --product spot --seconds 15
node binance-testnet.mts stream --product usdm --seconds 15
node binance-testnet.mts stream --product coinm --seconds 15
node --env-file=.env binance-testnet.mts stream --product spot --seconds 60 --private
```

The public stream prints the best bid and ask from order book updates. Add `--private` to receive order and balance updates from the selected account. Press Ctrl+C to stop early; stopping the stream does not cancel orders. After a reconnection, run `status` or `account` to check for missed updates. See [Binance private WebSocket streams](/guides/private-streams) for details.

## Fix Binance Testnet API errors {#fix-binance-test-errors}

| Error or symptom | What to check |
| --- | --- |
| `-2015`: invalid API key, IP or permissions | The key belongs to the selected environment and product, your server's IP address is allowed, and the key has the required permission. |
| `-1022`: signature invalid | The secret matches the API key. This program uses HMAC keys. |
| `-1021`: timestamp outside the receive window | Run `snapshot` and check `clockOffsetMs`. Synchronise the server clock if needed. |
| `-2010`: new order rejected | Check available balances and the rejection message. |
| `-1013` or `-1111`: order filter or precision error | Run `snapshot` to read the current filters for that environment. |
| `-2013`: order does not exist | Run `status` and check the account on Binance, particularly after a Testnet reset. |
| HTTP 451 | The request came from a location where Binance restricts access to that service. |
| HTTP 429 or 418 | Reduce the request rate and wait before retrying. Check saved orders before sending another write. |
| Symbol is not listed | Choose a symbol available in the selected environment with `--symbol`. |

See [Binance API errors](/guides/errors) and [rate limits](/guides/rate-limits) for further error handling.

## Move from Binance Testnet to production {#binance-test-to-production}

Cancel remaining test orders and check whether any futures demo positions are still open. Create a separate production key with a strict IP whitelist, minimum required permissions and withdrawals disabled. Configure each production REST and WebSocket client with that key and with `testnet: false` and `demoTrading: false`. Read production exchange information again before placing orders. See [Binance production usage](/guides/production).

## Import the Binance test functions {#import-binance-test}

Save this as `check-binance-demo.mts` beside `binance-testnet.mts`, then run `node check-binance-demo.mts`:

```ts
import { createTarget, preview } from './binance-testnet.mts';

const target = createTarget('usdm', 'demo', 'ETHUSDT');
const order = await preview({
  ...target,
  value: 200,
  offsetPercent: 2,
});
console.log(order);
```

Importing the module does not run the command-line interface.

## Binance Testnet and demo trading questions {#binance-test-faq}

### Does Binance have a testnet?

Yes. Binance Spot Testnet is a separate environment with virtual balances and independent order books. For USD-M and COIN-M Futures, Binance Demo Trading provides the testing environment.

### What is the difference between Binance Testnet and Binance demo trading?

Spot Testnet has its own prices and order books, and its balances reset monthly. Spot Demo Trading has prices and order books similar to the live exchange, and you can reset your demo balance in the Binance interface.

### Can I use the Binance Testnet API without an API key?

Yes. Public market data, including order books, exchange information and public WebSocket streams, does not require an API key. Reading an account or placing and cancelling orders requires credentials created in that test environment.

### Can I use my Binance API key on Testnet?

No. Create separate API keys for Spot Testnet, Binance Demo Trading and production. Restrict each key with a strict IP whitelist where the environment supports it, and grant only the permissions your application needs.

### How do I connect to the Binance Futures testnet?

Create a USDMClient or CoinMClient with demoTrading: true and testnet: false. Use the same settings on WebsocketClient and supply futures credentials from Binance Demo Trading.

### How do I reset Binance Testnet funds?

Binance resets Spot Testnet balances every month. In Binance Demo Trading, you can reset your balance from the Binance interface.

## Complete Binance Testnet and demo trading program {#complete-binance-testnet-program}

<<< @/../examples/binance-testnet.ts

## Related Binance testing guides

- [Binance API in Node.js and TypeScript](/guides/binance-api-nodejs)
- [Binance SDK overview on Siebly.com](https://siebly.com/sdk/binance/)
- [Crypto exchange testnet API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-testnet-api.html)
