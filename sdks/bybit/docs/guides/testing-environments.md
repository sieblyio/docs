---
title: "Bybit Testnet and Demo Trading API in TypeScript & JavaScript"
description: "Use the Bybit Testnet and demo trading API in Node.js with bybit-api. Compare prices, check balances, request demo funds, stream updates and test Spot and perpetual orders."
faq:
  - q: "Does Bybit have a testnet?"
    a: "Yes. Bybit Testnet is a separate environment with its own accounts, API keys, order books and test funds. In bybit-api, connect to it with testnet: true."
  - q: "What is the difference between Bybit Testnet and Bybit demo trading?"
    a: "Bybit Testnet has separate market data and order books. Bybit Demo Trading uses Mainnet market data and simulates the orders and account. Create Demo Trading credentials from the Demo Trading mode of your Mainnet account."
  - q: "Can I use the Bybit Testnet API without an API key?"
    a: "Yes. You can read Testnet tickers, order books, candles and trading rules, and subscribe to public WebSocket prices, without an API key. Account queries and orders require Testnet credentials."
  - q: "Why does Bybit Testnet say my API key is invalid?"
    a: "Check where the API key was created. Create the key on Bybit Testnet for testnet: true, or in Bybit Demo Trading for demoTrading: true. Check that both the REST and WebSocket clients use the same environment."
  - q: "How do I get Bybit demo trading funds through the API?"
    a: "Call requestDemoTradingFunds() on a RestClientV5 configured with demoTrading: true and a Demo Trading API key. Bybit limits this request to once per minute."
  - q: "Can I use WebSocket trading on Bybit Demo Trading?"
    a: "No. Bybit Demo Trading does not support the WebSocket Trade API. Send demo orders through REST with submitOrder(), amendOrder() and cancelOrder(). Private WebSocket updates for demo orders are supported."
---

# Bybit Testnet and demo trading API {#testing-environments}

Connect to Bybit Testnet or Bybit Demo Trading with the open-source [`bybit-api`](https://www.npmjs.com/package/bybit-api) SDK. Choose Testnet to work with a separate exchange environment, or Demo Trading to test orders against Mainnet prices.

## Available environments

- **Testnet:** a separate testing service with its own account and credentials.
- **Demo trading:** a demo account created from your mainnet account, with simulated orders and production public market data.

These are different services. Do not create a demo account on Testnet for the configuration below. Production is the default when both flags are false or omitted.

## Testnet {#testnet}

Create credentials in [Bybit Testnet API management](https://testnet.bybit.com/app/user/api-management). Set `testnet: true` and `demoTrading: false` on each `RestClientV5`, `WebsocketClient` or supported `WebsocketAPIClient` you use. Pass Testnet credentials through `key` and `secret`.

## Demo trading {#demo-trading}

Switch your mainnet account to Demo Trading and create an API key there. Set `demoTrading: true` and `testnet: false` on each REST and subscription client, with that demo key and secret:

<<< @/../examples/demo-clients.ts

This example only constructs clients; it does not send requests or place orders. Keep credentials in server-side environment variables and exclude `.env` files from version control.

## Coverage and limitations

Demo REST and private subscriptions use demo endpoints; public subscriptions use mainnet market data. Only the endpoints listed in [Bybit's demo documentation](https://bybit-exchange.github.io/docs/v5/demo) are available. Demo trading does **not** support the WebSocket Trade API: use REST for supported demo order commands, not `WebsocketAPIClient`.

Do not enable `testnet` and `demoTrading` together. In this SDK, that combination can select demo for REST/private streams but Testnet for public streams. Check [Bybit's integration guide](https://bybit-exchange.github.io/docs/v5/guide) for current environment and key requirements.

<!--@include: @/.vitepress/shared/testing/limits.md-->

[Configuration](/guides/configuration) · [Authentication](/guides/authentication) · [Production usage](/guides/production)

## Install the Bybit SDK {#bybit-test-program}

Use Node.js 24 or later and install the [Bybit SDK from Siebly](https://siebly.io/sdk/bybit/javascript):

```sh
mkdir bybit-testnet
cd bybit-testnet
npm install bybit-api
```

Save the [complete Bybit Testnet program](#complete-bybit-testnet-program) as `bybit-testnet.mts`. It defaults to Testnet. Add `--env demo` to any command to use Demo Trading. Account commands read only the credentials for the selected environment.

| Setting | Bybit Testnet | Bybit Demo Trading |
| --- | --- | --- |
| Command-line option | `--env testnet` | `--env demo` |
| Client settings | `testnet: true, demoTrading: false` | `testnet: false, demoTrading: true` |
| Account and API key | Bybit Testnet website | Demo Trading mode of a Mainnet account |
| Market data | Separate Testnet markets | Mainnet market data |
| Order writes in this program | REST | REST |
| Simulated funds | Request from the Testnet website | Request on Bybit or with `requestDemoTradingFunds()` |

## Compare Bybit Testnet, demo and Mainnet prices {#compare-bybit-testnet}

These commands read public data and need no API key:

```sh
node bybit-testnet.mts compare
node bybit-testnet.mts snapshot --env testnet --category spot
node bybit-testnet.mts snapshot --env demo --category linear --symbol ETHUSDT
```

`compare` prints Spot and linear prices for BTCUSDT from Testnet, Demo Trading and Mainnet, together with each instrument's price tick, quantity step and minimum order value. `snapshot` also returns the top five order book levels on each side and the latest three hourly candles, with the oldest candle first.

Trading rules can differ between environments. The program calls `getInstrumentsInfo()` in the selected environment before calculating an order.

## Check Bybit Testnet and demo account balances {#bybit-test-account}

Create an API key for the environment you want to test. Restrict it with a strict IP whitelist containing only your server's addresses, and grant the minimum permissions needed. A read-only key can read balances, orders and positions. For order tests, enable Spot trading or contract trading for the market you use. Keep withdrawals and transfers disabled.

Save the credentials in `.env`:

```dotenv
BYBIT_TESTNET_API_KEY=your_testnet_key
BYBIT_TESTNET_API_SECRET=your_testnet_secret
BYBIT_DEMO_API_KEY=your_demo_key
BYBIT_DEMO_API_SECRET=your_demo_secret
```

Exclude credentials and saved order files from version control, then read the accounts:

```sh
printf '.env\nbybit-*-order.json\n' >> .gitignore
chmod 600 .env
node --env-file=.env bybit-testnet.mts account --env testnet
node --env-file=.env bybit-testnet.mts account --env demo
```

`account` prints nonzero balances in the Unified Trading Account, up to 50 open orders per market category for the selected symbol, and any linear position for that symbol. The program stops if the selected credentials are missing or if the key matches a key configured for another environment.

To request simulated USDT for Demo Trading:

```sh
node --env-file=.env bybit-testnet.mts demo-funds --env demo --amount 1000
node --env-file=.env bybit-testnet.mts demo-funds --env demo --amount 1000 --send
```

The first command prints a preview. The second requests 1,000 USDT. Bybit accepts up to 100,000 USDT per request and allows one demo funds request per minute.

## Place, amend and cancel Bybit test orders {#bybit-test-orders}

Preview a Spot order before sending it:

```sh
node bybit-testnet.mts preview --env testnet --category spot
node bybit-testnet.mts preview --env demo --category linear
```

The preview calculates a post-only limit buy 0.2% below the best bid and a second price, for the amendment, 0.4% below it. Prices are rounded down to the instrument's tick size. The quantity is rounded up to match a target value of 60 in the quote currency, or the instrument minimum if that is higher. Change these values with `--offset` and `--value`. Each preview generates a new `orderLinkId`.

Run a complete order cycle:

```sh
node --env-file=.env bybit-testnet.mts cycle --env testnet --category spot --file bybit-testnet-spot-1-order.json --send
node --env-file=.env bybit-testnet.mts cycle --env demo --category linear --file bybit-demo-linear-1-order.json --send
```

`cycle` connects to the private order and execution streams before submitting anything. It saves the order to disk, sends it, amends the price and then cancels that specific order. Pressing Ctrl+C after submission stops the cycle from starting an amendment, and the program attempts to cancel the order. Cancelling an order does not reverse any part that has already filled.

Linear orders use `positionIdx: 0`, which selects one-way position mode. Check your [Bybit positions](/guides/bybit-positions-api) if the account uses hedge mode. Spot orders disable leverage.

To leave an order open between commands, run each step separately:

```sh
node --env-file=.env bybit-testnet.mts place --env testnet --file bybit-testnet-manual-1-order.json --send
node --env-file=.env bybit-testnet.mts status --env testnet --file bybit-testnet-manual-1-order.json
node --env-file=.env bybit-testnet.mts amend --env testnet --file bybit-testnet-manual-1-order.json --send
node --env-file=.env bybit-testnet.mts cancel --env testnet --file bybit-testnet-manual-1-order.json --send
```

The write commands only preview their action until you add `--send`. If you omit `--file`, the program uses `bybit-<env>-<category>-order.json`. It refuses to overwrite a saved order, and it rejects a saved order if you select a different environment when reading it.

## Recover a Bybit test order after a timeout {#recover-bybit-test-order}

Keep the saved file if a request times out. Bybit may have accepted the order even though the response never arrived. Look up the order using its saved `orderLinkId`:

```sh
node --env-file=.env bybit-testnet.mts status --env testnet --file bybit-testnet-manual-1-order.json
node --env-file=.env bybit-testnet.mts cancel --env testnet --file bybit-testnet-manual-1-order.json --send
node --env-file=.env bybit-testnet.mts history --env testnet --category spot
```

`status` checks open orders, falls back to order history and returns the executions for that order. If the order is still missing, check the account on Bybit before starting another test. Bybit Demo Trading retains orders for seven days, so save any demo records you need for longer. For a persistent archive, see [Bybit trade history](/guides/bybit-trade-history-api).

## Stream Bybit Testnet prices and account updates {#bybit-test-websocket}

```sh
node bybit-testnet.mts stream --env testnet --category spot --seconds 15
node bybit-testnet.mts stream --env testnet --category linear --seconds 15
node --env-file=.env bybit-testnet.mts stream --env demo --category linear --seconds 60 --private
```

The public stream merges linear ticker updates into the latest snapshot and prints changes to the last price, best bid or best ask. With `--private`, the program also prints the current account and listens for order and execution updates. If a public or private connection reconnects, the program reads a fresh REST snapshot before exiting. See [Bybit WebSocket streams](/guides/websockets) for more public topics.

## Fix Bybit Testnet and demo trading API errors {#fix-bybit-test-errors}

| Error or symptom | What to check |
| --- | --- |
| `10003`: API key is invalid | The key was created in the selected environment. Mainnet, Testnet and Demo Trading keys are different. |
| `10002`: request time exceeds the time window | Run `node bybit-testnet.mts clock --env testnet` and synchronise the server clock if it differs substantially. |
| `10004`: error sign | The secret belongs to the API key, and the `.env` values contain no extra spaces. |
| `10005`: permission denied | The key has the minimum trading permission required for that market. |
| `10010`: unmatched IP | The server's outbound IP address is on the key's IP whitelist. Keep the whitelist restricted to your servers. |
| `10006`: too many visits | Reduce the request rate and wait before retrying read requests. Check saved orders before retrying any write. |
| `110003`: order price exceeds the allowable range | Reduce `--offset` so the order is closer to the current bid. |
| `110007` or `170131`: insufficient balance | Check `account` and add simulated funds in the selected environment. |
| `170140`: order value below the minimum | Run `preview` again to read the current minimum, or increase `--value`. |

## Move a Bybit integration to Mainnet {#bybit-test-to-mainnet}

Before changing an integration, cancel any remaining test orders and check Testnet and Demo Trading positions. Create a separate Mainnet API key with a strict IP whitelist and only the permissions the application needs, with withdrawals disabled. In your application, create new REST and WebSocket clients with the Mainnet credentials and both `testnet` and `demoTrading` set to `false`. Recheck the Mainnet instrument rules with `getInstrumentsInfo()`. See [Bybit production usage](/guides/production).

## Import the Bybit test functions {#import-bybit-test}

Save this file as `check-bybit-demo.mts` next to `bybit-testnet.mts`. Importing the program does not run its command-line interface.

```ts
import { account, preview } from './bybit-testnet.mts';

const order = await preview({
  environment: 'demo',
  category: 'linear',
  symbol: 'ETHUSDT',
  value: 60,
  offsetPercent: 0.2,
});
console.log(order.order);

const balances = await account('demo', 'ETHUSDT');
console.table(balances.balances);
```

Run `node --env-file=.env check-bybit-demo.mts` with your Demo Trading credentials.

## Bybit Testnet and demo trading questions {#bybit-test-faq}

### Does Bybit have a testnet?

Yes. Bybit Testnet is a separate environment with its own accounts, API keys, order books and test funds. In bybit-api, connect to it with testnet: true.

### What is the difference between Bybit Testnet and Bybit demo trading?

Bybit Testnet has separate market data and order books. Bybit Demo Trading uses Mainnet market data and simulates the orders and account. Create Demo Trading credentials from the Demo Trading mode of your Mainnet account.

### Can I use the Bybit Testnet API without an API key?

Yes. You can read Testnet tickers, order books, candles and trading rules, and subscribe to public WebSocket prices, without an API key. Account queries and orders require Testnet credentials.

### Why does Bybit Testnet say my API key is invalid?

Check where the API key was created. Create the key on Bybit Testnet for testnet: true, or in Bybit Demo Trading for demoTrading: true. Check that both the REST and WebSocket clients use the same environment.

### How do I get Bybit demo trading funds through the API?

Call requestDemoTradingFunds() on a RestClientV5 configured with demoTrading: true and a Demo Trading API key. Bybit limits this request to once per minute.

### Can I use WebSocket trading on Bybit Demo Trading?

No. Bybit Demo Trading does not support the WebSocket Trade API. Send demo orders through REST with submitOrder(), amendOrder() and cancelOrder(). Private WebSocket updates for demo orders are supported.

## Complete Bybit Testnet and demo trading program {#complete-bybit-testnet-program}

<<< @/../examples/bybit-testnet.ts

## Related testing and API guides

- [Bybit API in Node.js and TypeScript](/guides/bybit-api-nodejs)
- [Bybit SDK overview on Siebly.com](https://siebly.com/sdk/bybit/)
- [Crypto exchange testnet API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-testnet-api.html)
