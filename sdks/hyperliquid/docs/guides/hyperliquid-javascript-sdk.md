---
title: "Hyperliquid JavaScript SDK: build a live market dashboard without TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use @siebly/hyperliquid-api as a Hyperliquid JavaScript SDK in Node.js without a build step. Export perpetual, Spot and HIP-3 markets, read account and order history, and serve a live browser dashboard."
faq:
  - q: "Can I use the Hyperliquid JavaScript SDK without TypeScript?"
    a: "Yes. Install @siebly/hyperliquid-api and save your program as an .mjs file or, for CommonJS, a .cjs file. Run it directly with Node.js."
  - q: "Do these Hyperliquid JavaScript examples need a wallet?"
    a: "No. Market data is public. The account report needs only a public account address. An approved API wallet is required for placing or cancelling orders."
  - q: "Can the Hyperliquid JavaScript SDK run in a browser?"
    a: "Yes. Public REST requests and public WebSocket subscriptions work in browser apps bundled with Vite or React. Keep signing keys on a server."
  - q: "How do I switch these JavaScript examples to Hyperliquid Testnet?"
    a: "Set HYPERLIQUID_TESTNET=true before running the market export, account report or dashboard. Use a Testnet account address for Testnet account queries."
  - q: "How do I stream Hyperliquid prices in plain JavaScript?"
    a: "Import WebsocketClient from @siebly/hyperliquid-api, add a message listener and call subscribe({ type: 'allMids' }). In CommonJS, load the client with require('@siebly/hyperliquid-api'). Call closeAll() before exiting a long-running process. See the Hyperliquid WebSocket guide."
  - q: "Can I use the Hyperliquid JavaScript SDK in React or Next.js?"
    a: "Yes. Use React or Vite for public browser data. In Next.js, keep any API wallet operations in server-side code. Browser requests still depend on Hyperliquid CORS policy; the dashboard server on this page avoids that dependency by sending its own data to the browser."
  - q: "How do I place Hyperliquid orders from JavaScript?"
    a: "Create a RestClient with the approved API wallet privateKey and the main accountAddress, then call submitLimitOrder() with the coin, side, price and size. Prices and sizes are decimal strings. Follow the JavaScript Testnet order example first. Use a dedicated API wallet with minimum permissions and strict IP whitelists on your server infrastructure wherever supported."
---

# Hyperliquid JavaScript SDK

[`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) is an open-source Hyperliquid JavaScript SDK. The three programs below run directly in Node.js, without a TypeScript compiler or bundler: export every listed market to CSV or JSON, save an account report, and serve a browser dashboard with live prices, order books and trades.

None of these programs needs a private key. For signed orders, see the [Hyperliquid API guide](/guides/hyperliquid-api-nodejs#place-order) or the [order management guide](/guides/orders).

## Install the Hyperliquid JavaScript SDK {#install}

Use Node.js 24.

```sh
mkdir hyperliquid-javascript
cd hyperliquid-javascript
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
```

## Export Hyperliquid perpetuals, Spot and HIP-3 markets {#markets}

Save this as `markets.mjs`.

<<< @/../examples/hyperliquid-javascript-markets.mjs

Run the program with an optional search term and output filename:

```sh
node markets.mjs
node markets.mjs HYPE hype.csv
node markets.mjs "" markets.json
```

The program leaves out delisted perpetuals and sorts the remaining markets by 24-hour volume. It prints the first 10 rows and saves every matching row. For Spot markets, `name` is the readable pair, such as `HYPE/USDC`, and `coin` is the identifier returned by Hyperliquid, such as `@107`. HIP-3 names include their DEX prefix, such as `xyz:XYZ100`.

Keep the exported file or cache the result if several parts of your application need the same list. See [rate limits](/guides/rate-limits).

## Read a Hyperliquid account and its order history {#account}

Hyperliquid account data can be read with a public address. Save the following as `account.mjs`.

<<< @/../examples/hyperliquid-javascript-account.mjs

Replace the address below with your own Mainnet account or subaccount address:

```sh
node account.mjs 0x1111111111111111111111111111111111111111
node account.mjs 0x1111111111111111111111111111111111111111 account.json
```

If the address belongs to an approved API wallet, `getUserRole()` returns the master account, and the program reads that account. An order can appear in `getOrderHistory()` several times as its status changes; the report keeps the latest status for each order ID.

The report reads positions from the main perpetual DEX and open orders from that DEX and Spot markets. To query HIP-3 positions separately, pass `dex` to `getPerpAccountSummary()`, as shown in [HIP-3 perp DEXs](/guides/market-data#hip-3). For longer funding or fill histories, see the [crypto portfolio API guide](/guides/crypto-portfolio-api#hyperliquid-history). Account reports contain wallet addresses, so do not publish the saved files.

## Serve a live Hyperliquid dashboard {#dashboard}

Save this as `dashboard.mjs`. The Node.js server opens one set of Hyperliquid WebSocket subscriptions and forwards the latest data to every connected browser using server-sent events.

<<< @/../examples/hyperliquid-javascript-dashboard.mjs

Run it with default markets or pass your own:

```sh
node dashboard.mjs
node dashboard.mjs BTC HYPE/USDC xyz:XYZ100
```

Open `http://127.0.0.1:3000/` and choose a market from the list. The server also provides:

| Path | Response |
| --- | --- |
| `/api/markets` | Current data for all subscribed markets as JSON |
| `/events` | A stream of the same data, sent twice per second |

The dashboard accepts up to 10 markets. It resolves readable Spot names with `nameToCoin()` before subscribing, because stream subscriptions do not resolve those aliases. Set `PORT` to use another port, and press Ctrl+C to close the browser connections and WebSockets.

Browsers receive only the public market data. The server listens on `127.0.0.1`, so other computers cannot connect to it. To build a frontend that calls Hyperliquid directly, follow the [Vite guide](/environments/vite) or [React guide](/environments/react). Direct browser requests depend on Hyperliquid's CORS policy.

To export earlier account activity, use the [Hyperliquid account statement module](/guides/hyperliquid-api-nodejs#account-statement). It writes fills, funding payments, deposits and transfers to JSON or CSV, using the same public account address as the account report above.

## Use the SDK from CommonJS {#commonjs}

Existing CommonJS projects can load the same package with `require()`. Save this as `order-book.cjs`:

```js
const { WebsocketAPIClient } = require('@siebly/hyperliquid-api');

async function main() {
  const client = new WebsocketAPIClient();
  client.on('exception', (event) => {
    console.error('WebSocket error on', event.wsKey);
  });

  try {
    const coin = await client.nameToCoin('HYPE/USDC');
    const book = await client.getOrderBook({ coin });
    console.log({
      coin,
      bestBid: book?.levels[0][0]?.px ?? null,
      bestAsk: book?.levels[1][0]?.px ?? null,
    });
  } finally {
    client.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
```

Run `node order-book.cjs`. This example sends an awaitable request over a WebSocket and closes the connection afterwards. See [WebSocket API requests](/guides/websocket-api) for more.

## Check JavaScript files without converting to TypeScript {#type-checking}

The three main programs start with `// @ts-check`. Editors that support TypeScript use the SDK's included type definitions to check these files. The `@typedef` and `@param` comments describe objects and function arguments; Node.js ignores them when running the program.

To check the files from the terminal, install TypeScript and the Node.js type definitions as development dependencies:

```sh
npm install --save-dev typescript @types/node
npx tsc --noEmit --allowJs --checkJs --strict --skipLibCheck --module nodenext --target es2022 --types node markets.mjs account.mjs dashboard.mjs
```

## Switch to Testnet and fix common errors {#troubleshooting}

Set `HYPERLIQUID_TESTNET=true` to run these programs against [Hyperliquid Testnet](/guides/testing-environments#testnet):

```sh
HYPERLIQUID_TESTNET=true HYPERLIQUID_DEX=main node markets.mjs BTC
HYPERLIQUID_TESTNET=true node dashboard.mjs BTC
```

By default, `markets.mjs` queries every perpetual DEX. Testnet lists hundreds of HIP-3 DEXs, so set `HYPERLIQUID_DEX=main` or a DEX name such as `HYPERLIQUID_DEX=xyz` to read only that DEX. The same option works on Mainnet. When it is set, the export contains only perpetual markets from that DEX.

| Error | Fix |
| --- | --- |
| `Cannot use import statement outside a module` | Save the file with the `.mjs` extension or set `"type": "module"` in `package.json`. |
| `ERR_MODULE_NOT_FOUND` | Install `@siebly/hyperliquid-api` in the project and run the program from that project. |
| `EADDRINUSE` | Stop the other server on that port or start the dashboard with `PORT=3001 node dashboard.mjs`. |
| No Hyperliquid account was found | Check the public address and make sure it belongs to the selected network. |
| HTTP 429 or a timeout | Reduce concurrent requests and avoid polling. Use the dashboard's WebSocket data for live updates. |

See [troubleshooting](/guides/troubleshooting) for other SDK errors.

## Add other exchanges to a JavaScript application {#other-exchanges}

[Siebly](https://siebly.io/) publishes JavaScript and TypeScript SDKs for 10 crypto exchanges:

| Exchange | npm package | API guide |
| --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | [Hyperliquid API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-api-nodejs.html) |
| Binance | `binance` | [Binance API](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) |
| Bybit | `bybit-api` | [Bybit API](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html) |
| OKX | `okx-api` | [OKX API](https://docs.siebly.com/okx/guides/okx-api-nodejs.html) |
| Bitget | `bitget-api` | [Bitget API](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html) |
| KuCoin | `kucoin-api` | [KuCoin API](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html) |
| Gate.io | `gateio-api` | [Gate.io API](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html) |
| Coinbase | `coinbase-api` | [Coinbase API](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html) |
| Kraken | `@siebly/kraken-api` | [Kraken API](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html) |
| HTX | `@siebly/htx-api` | [HTX API](https://docs.siebly.com/htx/guides/htx-api-nodejs.html) |

- [Hyperliquid API SDK overview](/)
- [Hyperliquid API reference](/reference)
- [Stream crypto prices from 10 exchanges](/guides/crypto-websocket-api)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial)

## Frequently asked questions

### Can I use the Hyperliquid JavaScript SDK without TypeScript?

Yes. Install @siebly/hyperliquid-api and save your program as an .mjs file or, for CommonJS, a .cjs file. Run it directly with Node.js.

### Do these Hyperliquid JavaScript examples need a wallet?

No. Market data is public. The account report needs only a public account address. An approved API wallet is required for placing or cancelling orders.

### Can the Hyperliquid JavaScript SDK run in a browser?

Yes. Public REST requests and public WebSocket subscriptions work in browser apps bundled with Vite or React. Keep signing keys on a server.

### How do I switch these JavaScript examples to Hyperliquid Testnet?

Set HYPERLIQUID_TESTNET=true before running the market export, account report or dashboard. Use a Testnet account address for Testnet account queries.

### How do I stream Hyperliquid prices in plain JavaScript?

Import `WebsocketClient` from `@siebly/hyperliquid-api`, add a `message` listener and call `subscribe({ type: 'allMids' })`. In CommonJS, load the client with `require('@siebly/hyperliquid-api')`. Call `closeAll()` before exiting a long-running process. See the [Hyperliquid WebSocket guide](/guides/websockets).

### Can I use the Hyperliquid JavaScript SDK in React or Next.js?

Yes. Use [React](/environments/react) or [Vite](/environments/vite) for public browser data. In [Next.js](/environments/next), keep any API wallet operations in server-side code. Browser requests still depend on Hyperliquid CORS policy; the dashboard server on this page avoids that dependency by sending its own data to the browser.

### How do I place Hyperliquid orders from JavaScript?

Create a `RestClient` with the approved API wallet `privateKey` and the main `accountAddress`, then call `submitLimitOrder()` with the coin, side, price and size. Prices and sizes are decimal strings. Follow the [JavaScript Testnet order example](/getting-started#place-a-testnet-order) first. Use a dedicated API wallet with minimum permissions and strict IP whitelists on your server infrastructure wherever supported.
See [Hyperliquid API in Next.js and React](/guides/hyperliquid-nextjs) to build a Next.js application with server routes and live React updates.

To read Hyperliquid market data with checked TypeScript types, use the [Hyperliquid TypeScript SDK monitor](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor).
