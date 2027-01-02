---
title: "Hyperliquid API: market data, accounts and trading in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "The Hyperliquid API provides market data, public account information, WebSocket streams and signed trading. Use @siebly/hyperliquid-api to find markets, inspect API wallets and check orders."
faq:
  - q: "How do I download Hyperliquid deposits, withdrawals and funding history?"
    a: "Use getUserNonFundingLedgerUpdates() for deposits, withdrawals and transfers, and getUserFundingHistory() for funding payments. Both take a public account address and a time range. Combine them with getUserFillsByTime() to export a single account statement."
  - q: "How do I use the Hyperliquid API in Node.js?"
    a: "Install @siebly/hyperliquid-api and create a RestClient. Use it to read market data and account state, and WebsocketClient to stream live updates."
  - q: "Does the Hyperliquid API need an API key?"
    a: "Market data and account queries do not need credentials. To place or cancel orders, approve a dedicated API wallet for your main account and pass its private key together with the main account address. Hyperliquid does not issue API key and secret pairs."
  - q: "Can one package handle Hyperliquid perpetuals and Spot?"
    a: "Yes. The same RestClient and WebsocketClient cover perpetual and Spot markets. Use nameToCoin() to turn a readable Spot pair such as HYPE/USDC into the coin name used by the API."
  - q: "How do I test Hyperliquid orders without real funds?"
    a: "Set testnet: true and use a Testnet account with test USDC and an API wallet approved on Testnet. Mainnet and Testnet accounts, balances and approvals are separate."
  - q: "Which Hyperliquid client do I use for live prices?"
    a: "Use WebsocketClient. It connects to public and private streams, reconnects after unexpected disconnects and restores subscriptions automatically."
  - q: "What is the Hyperliquid API?"
    a: "The Hyperliquid API is an HTTP and WebSocket interface to Hyperliquid perpetual, Spot and HIP-3 markets. The /info endpoint reads market and account data, /exchange accepts signed trading actions, and WebSocket subscriptions send live updates."
  - q: "How do I find the main account for a Hyperliquid API wallet?"
    a: "Call RestClient.getUserRole() with the API wallet address. For an approved API wallet, the response has role agent and the main account address in data.user. Use that main account address for positions, balances and order queries."
  - q: "How do I check a Hyperliquid order after a timeout?"
    a: "Call getOrderStatus() with the main account address and the exchange order ID or client order ID. Then read the account fills to see how much executed. Do not resend an order solely because the first request timed out."
---

# Hyperliquid API: market data, accounts and trading {#hyperliquid-api-in-node-js-and-typescript}

The Hyperliquid API lets applications read perpetual, Spot and HIP-3 markets, query public account data, receive live updates and submit signed orders. Market and account queries do not require a key. To use it from Node.js, install the open-source [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK from Siebly and create a `RestClient`. The SDK gives you typed methods for Hyperliquid market data and accounts, signs trading actions, and manages WebSocket connections. TypeScript definitions are included.

This guide walks through a complete integration: read perpetual and Spot market data, stream live prices and order book updates, check an account's positions and balances, and then place and cancel a limit order on Testnet. If you only want a single request, see the shorter [Node.js quickstart](/getting-started).

## How the Hyperliquid API works {#hyperliquid-api-structure}

Hyperliquid sends read requests and signed actions to two HTTP endpoints. Both accept POST requests containing JSON. A WebSocket connection delivers updates between requests and also supports request-response calls.

| Hyperliquid interface | What it does | SDK client |
| --- | --- | --- |
| `POST /info` | Reads prices, order books, candles, funding, positions, balances and order history. | `RestClient` |
| `POST /exchange` | Accepts signed actions to place, modify or cancel orders and change leverage. | `RestClient` configured with a signer |
| WebSocket subscriptions | Pushes market and account updates to subscribed applications. | `WebsocketClient` |
| WebSocket requests | Sends info requests or signed actions over a persistent connection and returns one response per request. | `WebsocketAPIClient` |

The `type` field of an info request selects the data to return. For example, `{"type":"allMids"}` returns mid prices, and `{"type":"l2Book","coin":"BTC"}` returns the BTC order book. The SDK converts method arguments into these request bodies. See the [Hyperliquid REST API guide](/guides/hyperliquid-rest-api) for a mapping from request bodies to SDK methods.

Account queries take the public address of the main account, subaccount or vault. An API wallet can sign trading actions, but querying the API wallet's own address does not return its main account's positions. If you only know the API wallet address, [resolve it to its main account](#inspect-account).

Mainnet and Testnet hold separate markets, balances and API wallet approvals. Create both REST and WebSocket clients with the same `testnet` setting.

## What you need for each task {#api-overview}

| Task | SDK client and method | Credentials needed |
| --- | --- | --- |
| Order book | `RestClient.getOrderBook()` | No |
| Candles | `RestClient.getCandles()` | No |
| Mark price, funding and open interest | `RestClient.getPerpAssetContexts()` | No |
| Mid prices for Spot and perpetuals | `RestClient.getAllMids()` | No |
| Live prices and order book | `WebsocketClient.subscribe()` | No for public topics |
| Positions and balances | `RestClient.getPerpAccountSummary()`, `RestClient.getSpotBalances()` | Account address only |
| Place and cancel orders | `RestClient.submitLimitOrder()`, `RestClient.cancelOrders()` | Approved API wallet |

For a single snapshot of HyperCore across perpetual DEXs and Spot, see the [Hyperliquid HyperCore API guide](/guides/hyperliquid-hypercore-api).

## Install the Hyperliquid SDK {#install}

Use Node.js 24, which can run TypeScript files directly.

```sh
mkdir hyperliquid-api-guide
cd hyperliquid-api-guide
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
npm install --save-dev typescript @types/node
```

The SDK chooses the exchange hosts from its configuration, so your code does not need to set any URLs.

## Read Hyperliquid market data {#market-data}

For every perpetual, HIP-3 and Spot market, with CSV and JSON exports and a local API, see the [Hyperliquid market data explorer](https://docs.siebly.com/hyperliquid/guides/market-data.html#hyperliquid-market-data-api).

Save this program as `hyperliquid-market-data.ts`. It reads the BTC perpetual order book, hourly candles, mark price, funding and open interest, plus the HYPE/USDC Spot price.

<<< @/../examples/hyperliquid-api-nodejs-market-data.ts

Run it and check its types:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node hyperliquid-market-data.ts
node hyperliquid-market-data.ts
```

Hyperliquid returns most prices and sizes as strings. Keep them as strings when storing or sending values, and convert them only for calculations. In an order book, `levels[0]` contains bids and `levels[1]` contains asks, best price first. The funding rate returned for a perpetual is an hourly rate.

## Stream live Hyperliquid prices {#stream}

Save this program as `hyperliquid-stream.ts`.

<<< @/../examples/hyperliquid-api-nodejs-stream.ts

Run it with `node hyperliquid-stream.ts`. It prints mid prices and BTC order book updates for 15 seconds and then closes. Add listeners before subscribing. Each `l2Book` message is a full snapshot, so replace your stored book with the new levels. The client reconnects after unexpected disconnects and restores subscriptions. For more channels, see [WebSocket streams](/guides/websockets).

## Read Hyperliquid positions and balances {#account-balance}

Hyperliquid account queries use the public address of the main account. Do not load a private key into an application that only reads account data.

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
```

Replace the example address with your own main account or subaccount address. Save the following as `hyperliquid-account.ts`.

<<< @/../examples/hyperliquid-api-nodejs-account.ts

Add `.env` to `.gitignore`, then run:

```sh
echo .env >> .gitignore
node --env-file=.env hyperliquid-account.ts
```

The program uses Mainnet by default. Add `HYPERLIQUID_TESTNET=true` to read a Testnet account. For unified accounts or portfolio margin, the Spot balances include collateral shared across Spot and perpetuals.

## Place and cancel a Hyperliquid limit order on Testnet {#place-order}

[Testnet](/guides/testing-environments#testnet) is a separate network. You need a Testnet account with test USDC and an API wallet approved on Testnet. See [API wallet setup](/guides/api-key).

Use a separate API wallet for each trading process, set an expiry, and give it only the minimum permissions needed. Never use your main wallet's private key for a trading application. Keep the API wallet key on a server you control, and apply strict IP whitelists on your servers and infrastructure wherever supported.

Save this program as `hyperliquid-order.ts`.

<<< @/../examples/hyperliquid-api-nodejs-order.ts

First, print the order without sending it:

```sh
HYPERLIQUID_ORDER_SIZE=0.001 HYPERLIQUID_LIMIT_PRICE=20000 node hyperliquid-order.ts
```

These values are illustrative. Choose a price below the current Testnet bid and check the exchange's tick and lot size rules. Orders worth less than 10 USDC are rejected. The SDK converts prices and sizes to the canonical decimal format before signing; see [canonical decimal strings](/guides/orders#canonical-decimal-strings).

To send the order to Testnet, use a private `.env` file with your Testnet details:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_KEY=your_testnet_api_wallet_key
HYPERLIQUID_ORDER_SIZE=0.001
HYPERLIQUID_LIMIT_PRICE=20000
```

Then place and cancel the order:

```sh
node --env-file=.env hyperliquid-order.ts place
HYPERLIQUID_ORDER_ID=the_returned_order_id node --env-file=.env hyperliquid-order.ts cancel
```

The order is a post-only limit buy. Hyperliquid rejects it if it would execute immediately. A resting order can fill before you cancel it, and cancelling does not reverse a fill. Closing the program does not cancel an open order.

If a request times out, check open orders and fills before sending another order, because the original request may have reached Hyperliquid. For continuous tracking, start [account updates](/guides/private-streams) before placing orders. This order program always uses Testnet. When moving your own integration to Mainnet, use a separate Mainnet API wallet with an expiry and the minimum permissions needed, and restrict access to the server with strict IP whitelists wherever supported.

## Find Hyperliquid markets and inspect accounts {#hyperliquid-api-discovery}

The [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/) includes the methods used by the reusable module below. Save the [complete module](#hyperliquid-api-discovery-program) as `hyperliquid-api-discover.mts` in the project you installed earlier.

### Find market identifiers {#find-markets}

```sh
node hyperliquid-api-discover.mts markets BTC
node hyperliquid-api-discover.mts markets HYPE --testnet
```

`listMarkets()` returns the main perpetual markets, markets on each HIP-3 DEX and Spot pairs, excluding delisted perpetuals. Each result includes the readable name, the `coin` identifier used in market requests, the numeric `assetId`, size precision and current mid price. Use `coin` for order books and WebSocket subscriptions; the SDK resolves coin names to asset IDs when it signs orders.

| Market type | Numeric asset ID |
| --- | --- |
| Main perpetuals | Index of the asset in the default perpetual metadata |
| Spot | 10,000 plus the Spot pair index |
| HIP-3 perpetuals | 100,000 plus 10,000 times the DEX index, plus the asset index |

Listing every market makes two requests per HIP-3 DEX. Cache the result in your application and refresh it when you need to pick up new listings. To resolve one market, call `RestClient.resolveAsset()` instead.

<<< @/../examples/hyperliquid-api-discover.ts#markets

### Check an API wallet and its account {#inspect-account}

```sh
node hyperliquid-api-discover.mts account 0x1111111111111111111111111111111111111111
```

Replace the address with a main account, subaccount, vault or API wallet address. For an API wallet, `inspectAccount()` follows the owner address returned by `getUserRole()`. A subaccount keeps its own address, and the result also names its master account. The output lists approved API wallets with their expiry times, the account's request limits and open orders on the main DEX and every HIP-3 DEX.

These requests use public addresses only. If your application also signs orders, use a dedicated API wallet with the minimum permissions required, and apply strict IP whitelists on your servers wherever supported. See [API wallet setup](/guides/api-key).

<<< @/../examples/hyperliquid-api-discover.ts#address

### Check an order after a timeout {#check-order}

```sh
node hyperliquid-api-discover.mts order 0x1111111111111111111111111111111111111111 123456789
```

Pass an exchange order ID or a client order ID (`0x` followed by 32 hexadecimal characters). `checkOrder()` reads the order status, then collects the account's fills for that order and calculates the filled size and average fill price. It starts at the order's creation time and reads up to five pages, removing duplicate fills where pages overlap.

Hyperliquid keeps only the latest 10,000 fills available through the API, so the returned fills may not cover an older order. If `paginationComplete` is false, use the [trade history guide](/guides/hyperliquid-trade-history-api) to investigate further. An `unknown` status means the exchange has no matching order to return; check open orders and fills before sending a replacement.

### Use the module in your application {#import-discovery}

```typescript
import { createHyperliquidInspector } from './hyperliquid-api-discover.mts';

const hyperliquid = createHyperliquidInspector({ testnet: true });
const markets = await hyperliquid.listMarkets('ETH');
console.log(markets.map(({ name, coin, assetId }) => ({ name, coin, assetId })));
```

## Hyperliquid API discovery and order lookup module {#hyperliquid-api-discovery-program}

::: details Show hyperliquid-api-discover.mts

<<< @/../examples/hyperliquid-api-discover.ts

:::

## Export Hyperliquid account history to JSON or CSV {#account-statement}

Use the [statement module](#account-statement-program) to combine an account's fills, funding payments, deposits, withdrawals and transfers into one timeline. It also reads the account value and PnL history returned by \`getPortfolio()\`. Only the public address of the main account, subaccount or vault is needed. Save the module as \`hyperliquid-account-statement.mts\` in the project you installed earlier.

```sh
node hyperliquid-account-statement.mts 0x1111111111111111111111111111111111111111 --days 7
node hyperliquid-account-statement.mts 0x1111111111111111111111111111111111111111 --from 2026-12-01 --to 2027-01-01 --output december.csv
node hyperliquid-account-statement.mts 0x1111111111111111111111111111111111111111 --days 30 --subaccounts --output all-accounts.json
```

The \`--from\` and \`--to\` dates are midnight UTC. The first date is included and the second is excluded. With \`--subaccounts\`, the program writes a separate statement for each subaccount of the master account. Add \`--testnet\` to read Testnet. If the address belongs to an API wallet, first [find its main account](#inspect-account).

| Data | SDK method | Rows per response |
| --- | --- | --- |
| Fills | \`getUserFillsByTime()\` | Up to 2,000 |
| Funding payments | \`getUserFundingHistory()\` | Up to 500 |
| Deposits, withdrawals and transfers | \`getUserNonFundingLedgerUpdates()\` | Up to 2,000 |
| Account value and PnL history | \`getPortfolio()\` | Sampled series for each portfolio period |

### Read each page of account history {#account-statement-pagination}

When a response is full, the module requests the next page starting at the last timestamp received. That timestamp is inclusive, so records already collected at the boundary are skipped on the next page. Each source reads up to 10 pages. If it reaches that limit, \`collection\` marks the source as incomplete, the command saves the available records and exits with code 2. Run it again with a shorter date range to collect the rest.

<<< @/../examples/hyperliquid-account-statement.ts#pagination

Hyperliquid makes only the most recent 10,000 fills available through the API. Save statements regularly if you need to retain older fills.

### Understand the statement totals {#account-statement-fields}

In the CSV file, \`amount\` is the executed price multiplied by the executed size for a fill. For this converted value, \`currency\` is empty, because Spot markets can use different quote tokens; the original price, size and other fields remain in \`details\`. Funding amounts are in USDC. Ledger entries retain their original \`delta.type\`, and the JSON export preserves every ledger field.

\`fundingReceived\` is the signed sum of funding payments. Deposits and withdrawals in the summary count only ledger entries of type \`deposit\` and \`withdraw\`. Internal transfers between Spot and perpetual balances, transfers to subaccounts and vault transactions remain separate events, so moving funds within an account does not increase those totals. Trading costs are grouped by the token in which each fill incurred them. Do not add ledger amounts across different currencies.

The portfolio series has its own sampling and periods. The module keeps only the portfolio points whose timestamps fall within your date range, so a short range can contain few or no points.

### Import the statement module {#account-statement-import}

```typescript
import { createHyperliquidStatements } from './hyperliquid-account-statement.mts';

const api = createHyperliquidStatements();
const end = Date.now();
const statement = await api.getStatement(
  '0x1111111111111111111111111111111111111111',
  end - 7 * 24 * 60 * 60 * 1000,
  end,
);
const transfers = statement.events.filter((event) => event.source === 'ledger');
console.table(transfers.map(({ time, kind, amount, currency }) => ({
  time: new Date(time).toISOString(), kind, amount, currency,
})));
```

Keep exported account files private or publish only the fields your application needs. For a combined export from other exchanges, see the [crypto transaction history guide](/guides/crypto-transaction-history-api).

### Hyperliquid account statement module {#account-statement-program}

::: details Show hyperliquid-account-statement.mts

<<< @/../examples/hyperliquid-account-statement.ts

:::

## Handle Hyperliquid API errors and rate limits

| Problem | What to check |
| --- | --- |
| User or API wallet does not exist | The API wallet is approved for this account on the selected network and has not expired. |
| Account query fails when a signer is set | `accountAddress` is the main account, not the API wallet. |
| Invalid or rejected order | Price and size rules, the minimum order value, and whether a post-only order would have traded immediately. |
| Rate limit | Pause requests, use WebSocket streams for live data, and retry read requests with bounded backoff. |
| Timeout while placing an order | Check open orders and fills before sending another order. |

Log the operation and error messages rather than environment variables or signed request details. See [Error handling](/guides/errors), [Rate limits](/guides/rate-limits) and [Production usage](/guides/production).

## Frequently asked questions

### How do I use the Hyperliquid API in Node.js?

Install @siebly/hyperliquid-api and create a RestClient. Use it to read market data and account state, and WebsocketClient to stream live updates.

### Does the Hyperliquid API need an API key?

Market data and account queries do not need credentials. To place or cancel orders, approve a dedicated API wallet for your main account and pass its private key together with the main account address. Hyperliquid does not issue API key and secret pairs.

### Can one package handle Hyperliquid perpetuals and Spot?

Yes. The same RestClient and WebsocketClient cover perpetual and Spot markets. Use nameToCoin() to turn a readable Spot pair such as HYPE/USDC into the coin name used by the API.

### How do I test Hyperliquid orders without real funds?

Set testnet: true and use a Testnet account with test USDC and an API wallet approved on Testnet. Mainnet and Testnet accounts, balances and approvals are separate.

### Which Hyperliquid client do I use for live prices?

Use WebsocketClient. It connects to public and private streams, reconnects after unexpected disconnects and restores subscriptions automatically.

### What is the Hyperliquid API?

The Hyperliquid API is an HTTP and WebSocket interface to Hyperliquid perpetual, Spot and HIP-3 markets. The /info endpoint reads market and account data, /exchange accepts signed trading actions, and WebSocket subscriptions send live updates.

### How do I find the main account for a Hyperliquid API wallet?

Call RestClient.getUserRole() with the API wallet address. For an approved API wallet, the response has role agent and the main account address in data.user. Use that main account address for positions, balances and order queries.

### How do I check a Hyperliquid order after a timeout?

Call getOrderStatus() with the main account address and the exchange order ID or client order ID. Then read the account fills to see how much executed. Do not resend an order solely because the first request timed out.

### How do I download Hyperliquid deposits, withdrawals and funding history?

Use `getUserNonFundingLedgerUpdates()` for deposits, withdrawals and transfers, and `getUserFundingHistory()` for funding payments. Both take a public account address and a time range. Combine them with `getUserFillsByTime()` to export a single [account statement](#account-statement).

## Where to go next

- [Draw a Hyperliquid market depth chart and liquidity heatmap](/guides/crypto-depth-chart-api)
- [Hyperliquid API over WebSocket requests](/guides/websocket-api)
- [Build a live dashboard with the Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk)
- [Migrate Hyperliquid API code from another npm package](/guides/hyperliquid-sdk-migration)
- [Hyperliquid API reference](/reference)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
- [Build a Hyperliquid trading bot in TypeScript](/guides/trading-bot)
- [Binance API in Node.js and TypeScript](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Use crypto exchange APIs in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)

## Add other exchanges to a Hyperliquid application

- [List crypto trading pairs and map symbols](/guides/crypto-trading-pairs-api)
- [Get Bitcoin and crypto prices](/guides/crypto-price-api)
- [Stream live crypto prices over WebSocket](/guides/crypto-websocket-api)
- [Read crypto portfolio balances](/guides/crypto-portfolio-api)
- [Place, check and cancel crypto orders](/guides/crypto-trading-api)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](/guides/tradingview-webhook)
- [Use crypto exchange data in an MCP server](/guides/mcp-server)

For take profit and stop loss, batch orders, modifications and position closing, see the [Hyperliquid order manager](/guides/orders#hyperliquid-order-manager).

The [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/) includes a reusable module for market snapshots, account queries and live order books across perpetual, Spot and HIP-3 markets.
