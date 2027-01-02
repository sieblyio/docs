---
title: "HTX Futures API in Node.js and TypeScript: contracts, orders and positions"
titleTemplate: ":title | Siebly Docs"
description: "Use the HTX Futures API with the @siebly/htx-api TypeScript SDK to list perpetual and delivery contracts, read funding and liquidations, place futures orders and track positions."
faq:
  - q: "How do I connect to the HTX Futures API in Node.js?"
    a: "Install @siebly/htx-api and create a FuturesClient. Public market data does not need an API key. Account data and trading need an API key and secret."
  - q: "What is the difference between btcusdt and BTC-USDT on HTX?"
    a: "btcusdt is an HTX Spot symbol. BTC-USDT is the USDT-margined Bitcoin perpetual contract. Delivery contracts add a date, such as BTC-USDT-270101."
  - q: "How is an HTX futures order size measured?"
    a: "The volume field is the number of contracts. Multiply it by contract_size to get the quantity of the underlying asset for a linear contract."
---

# HTX Futures API in Node.js and TypeScript

Use the open-source [\`@siebly/htx-api\`](https://www.npmjs.com/package/@siebly/htx-api) SDK from [Siebly](https://siebly.io) to build an HTX futures application in TypeScript or JavaScript. The complete program discovers perpetual and delivery contracts, reads order books, funding and liquidations, converts quantities into contracts, and manages orders and positions.

The account and order commands use the current HTX V5 futures API, whose SDK methods include \`MultiAsset\` in their names. HTX requires V5 for private USDT-margined requests on upgraded accounts. Public market data uses the same endpoints for all accounts.

| Task | \`FuturesClient\` method |
| --- | --- |
| Discover linear contracts | \`getLinearSwapContractInfo()\` |
| Discover coin-margined perpetuals | \`getCoinMPerpContractInfo()\` |
| Read order books and open interest | \`getLinearSwapMarketDepth()\`, \`getLinearSwapOpenInterest()\` |
| Read funding rates and liquidations | \`getLinearSwapHistoricalFundingRate()\`, \`getLinearSwapLiquidationOrders()\` |
| Place limit, post-only and market orders | \`submitMultiAssetOrder()\`, \`submitMultiAssetBatchOrders()\` |
| Place conditional orders | \`submitMultiAssetAlgoOrder()\` |
| Read balances and positions | \`getMultiAssetAccountBalance()\`, \`getMultiAssetPositions()\` |
| Read or cancel orders and close positions | \`getMultiAssetOrderInfo()\`, \`cancelMultiAssetOrder()\`, \`closeMultiAssetPosition()\` |

## Install the HTX SDK {#install}

Use Node.js 22 or later.

\`\`\`sh
mkdir htx-futures
cd htx-futures
npm init -y
npm pkg set type=module
npm install @siebly/htx-api
npm install --save-dev typescript @types/node
\`\`\`

Save the [complete program](#complete-program) as \`htx-futures-api.ts\` and compile it:

\`\`\`sh
npx tsc --strict --target es2022 --module nodenext --skipLibCheck --types node --outDir dist htx-futures-api.ts
node dist/htx-futures-api.js --help
\`\`\`

## List HTX perpetual and delivery futures {#contracts}

\`\`\`sh
# Largest contracts by open interest value
node dist/htx-futures-api.js contracts --limit 20

# Bitcoin perpetual and delivery contracts
node dist/htx-futures-api.js contracts --base BTC --format csv

# Delivery contracts in expiry order
node dist/htx-futures-api.js contracts --kind delivery --sort delivery --out delivery.csv

# Coin-margined perpetuals: convert 250 USD at an assumed price of 50,000
node dist/htx-futures-api.js inverse --base BTC --value 250 --price 50000
\`\`\`

The program reads \`contract_size\` and \`price_tick\` from HTX. For a linear contract, \`contract_size\` is the amount of the underlying asset in one contract. For example, one BTC-USDT contract represents 0.001 BTC. Coin-margined perpetual contracts have a fixed value in USD: one BTC-USD contract represents 100 USD.

\`basisPercent\` is the difference between the midpoint of the best bid and ask and the index price, divided by the index price. Funding rates are shown as percentages. Delivery contracts have no funding rate.

## Read order books, funding, candles and liquidations {#market-data}

\`\`\`sh
node dist/htx-futures-api.js book --contract BTC-USDT --contracts 1000
node dist/htx-futures-api.js funding --contract ETH-USDT --limit 100 --out eth-funding.csv
node dist/htx-futures-api.js candles --contract BTC-USDT --interval 60min --limit 24 --out candles.csv
node dist/htx-futures-api.js liquidations --contract BTC-USDT --hours 24 --limit 50
\`\`\`

The default contract is \`BTC-USDT\`. The \`book\` command walks the current order book to estimate average buy and sell prices. If \`complete\` is \`false\`, the snapshot does not contain enough liquidity for the requested size.

The \`funding\` command follows successive pages and returns the newest records up to \`--limit\`, in chronological order. The JSON version also includes the cumulative funding percentage. Candle intervals are \`1min\`, \`5min\`, \`15min\`, \`30min\`, \`60min\`, \`4hour\`, \`12hour\`, \`1day\`, \`1week\` and \`1mon\`. The latest candle can still be open.

The \`liquidations\` command filters the recent public liquidation records returned by HTX. A forced sell closes a long position, and a forced buy closes a short position.

## Preview and place HTX futures orders {#orders}

Specify the size in one of three ways:

- \`--contracts\`: a whole number of contracts.
- \`--quantity\`: a quantity of the underlying asset, such as \`0.002\` Bitcoin.
- \`--value\`: an approximate order value in the quote currency.

Quantity and value are rounded down to whole contracts. Buy limit prices are rounded down and sell limit prices are rounded up to the contract's price increment.

\`\`\`sh
# Post-only limit order with attached take profit and stop loss
node dist/htx-futures-api.js order --contract BTC-USDT --side buy \
  --type post_only --price 45000 --quantity 0.002 \
  --take-profit 47000 --stop-loss 43000

# Market order worth approximately 100
node dist/htx-futures-api.js order --side buy --type market --value 100

# Immediate-or-cancel limit order
node dist/htx-futures-api.js order --side sell --price 52000 --contracts 2 --tif ioc

# Reduce-only order
node dist/htx-futures-api.js order --side sell --type market --contracts 1 --reduce
\`\`\`

Every order, cancellation and closing command prints a preview unless you add \`--execute\`. The released HTX SDK connects to production services, so an executed order uses your real account. The default margin mode is \`cross\`; use \`--margin isolated\` for isolated margin. The program uses the leverage already configured on your account and does not change it.

Create an API key with a strict IP whitelist and the minimum permissions needed. Use a read-only key for account reports, allow futures trading only for keys that send orders, and do not grant withdrawal permissions. Store credentials in an environment file on your server and keep it out of version control:

\`\`\`sh
# .env
HTX_API_KEY=your-api-key
HTX_API_SECRET=your-api-secret
\`\`\`

\`\`\`sh
node --env-file=.env dist/htx-futures-api.js order --contract BTC-USDT \
  --side buy --type post_only --price 45000 --contracts 1 \
  --client-id 100000000000001 --execute
\`\`\`

The client ID is a unique positive integer. The program generates one if you omit it and prints the request before sending it. Save that ID to check the order if the connection fails. An accepted order is not necessarily filled. The program never automatically repeats an order or cancellation.

When executing, the program reads your account's position mode unless you override it with \`--position-mode\`. Preview commands assume \`single_side\`. For a dual-side account, specify the position and use \`--position-mode dual_side\` in previews:

\`\`\`sh
# Preview opening a short position in dual-side mode
node dist/htx-futures-api.js order --side sell --position-side short \
  --position-mode dual_side --price 52000 --contracts 1

# Preview reducing that short position
node dist/htx-futures-api.js order --side buy --position-side short \
  --position-mode dual_side --type market --contracts 1 --reduce
\`\`\`

## Place batch and conditional orders {#batch}

Save up to ten orders in \`orders.json\`:

\`\`\`json
[
  {"contract": "BTC-USDT", "side": "buy", "type": "post_only", "price": 44000, "contracts": 1},
  {"contract": "ETH-USDT", "side": "buy", "type": "limit", "price": 1500, "contracts": 1}
]
\`\`\`

\`\`\`sh
node dist/htx-futures-api.js batch --input orders.json
\`\`\`

The program validates all orders before sending any of them. Add \`--execute\` to send the batch. HTX can accept some orders and reject others, so check each returned result.

To place a conditional order triggered by the mark price:

\`\`\`sh
node dist/htx-futures-api.js trigger --contract BTC-USDT --side sell \
  --contracts 2 --trigger mark --trigger-price 43000 --reduce
\`\`\`

\`--trigger\` accepts \`last\`, \`mark\` or \`index\`. Add \`--price\` to use a limit price after triggering. Otherwise, the order uses HTX's \`optimal_20\` pricing within the available order book. Add \`--execute\` to send it.

## Read and cancel orders {#manage}

\`\`\`sh
node --env-file=.env dist/htx-futures-api.js orders --contract BTC-USDT
node --env-file=.env dist/htx-futures-api.js conditional --contract BTC-USDT --type trigger
node --env-file=.env dist/htx-futures-api.js status --contract BTC-USDT --client-id 100000000000001

node dist/htx-futures-api.js cancel --contract BTC-USDT --client-id 100000000000001
node dist/htx-futures-api.js cancel-trigger --contract BTC-USDT --algo-id 123456789
\`\`\`

Add \`--execute\` to send a cancellation. For attached take profit, stop loss or trailing stop orders, run \`conditional\` with \`--type tp_sl\` or \`--type trailing_stop\`.

## Read balances, positions and account history {#account}

\`\`\`sh
node --env-file=.env dist/htx-futures-api.js account
node --env-file=.env dist/htx-futures-api.js account --out positions.json
node --env-file=.env dist/htx-futures-api.js fills --contract BTC-USDT --hours 24 --out fills.csv
node --env-file=.env dist/htx-futures-api.js bills --hours 24 --limit 100 --out bills.csv

# Preview closing the entire cross-margin position
node --env-file=.env dist/htx-futures-api.js close --contract BTC-USDT --margin cross
\`\`\`

Fills and account balance records cover up to 48 hours and return up to 100 records per command. To close a position at market, add \`--execute\` to the \`close\` command. For a dual-side account, use \`--position-side long\` or \`--position-side short\` to select the position. Review open orders before closing, because another order can change the position after the preview.

## Monitor HTX futures and run a local dashboard {#dashboard}

\`\`\`sh
node dist/htx-futures-api.js watch --contract BTC-USDT,ETH-USDT \
  --count 10 --interval 10 --out snapshots.jsonl

node dist/htx-futures-api.js serve --port 8787
\`\`\`

The \`watch\` command records one JSON line per contract and includes the change in open interest value since the previous snapshot. \`--interval\` is in seconds, with a minimum of five. Press Ctrl+C to stop.

The \`serve\` command starts a dashboard at \`http://127.0.0.1:8787\` and provides \`/api/contracts\`. It listens only on \`127.0.0.1\` and exposes only public market data.

Use \`--format json\` or \`--format csv\` for data commands, or save an export with \`--out\`. Files ending in \`.csv\` contain CSV and other export files contain JSON. The program refuses to overwrite an existing export.

## Complete HTX futures program {#complete-program}

<<< @/../examples/htx-futures-api.ts

## Frequently asked questions

### How do I connect to the HTX Futures API in Node.js?

Install \`@siebly/htx-api\` and create a \`FuturesClient\`. Public market data does not need an API key. Account data and trading need an API key and secret.

### What is the difference between btcusdt and BTC-USDT on HTX?

\`btcusdt\` is an HTX Spot symbol. \`BTC-USDT\` is the USDT-margined Bitcoin perpetual contract. Delivery contracts add a date, such as \`BTC-USDT-270101\`.

### How is an HTX futures order size measured?

The \`volume\` field is the number of contracts. For a linear contract, multiply it by \`contract_size\` to get the quantity of the underlying asset.

### Why does an older HTX futures request return error 6023?

Upgraded HTX accounts require V5 for private USDT-margined requests. Update the SDK and use the \`MultiAsset\` methods shown in this guide.

## Related guides

- [HTX market data API](/guides/market-data)
- [HTX Spot API orders](/guides/orders)
- [HTX WebSocket API](/guides/websockets)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [KuCoin Futures API](https://docs.siebly.com/kucoin/guides/kucoin-futures-api.html)
- [Learn more about Siebly](https://siebly.com)

## HTX Funding Rate API guide {#htx-funding-rate-api}

To read current and historical HTX funding rates and estimate funding payments, see the [HTX Funding Rate API guide](/guides/htx-funding-rate-api).

## HTX Positions API guide {#htx-positions-api}

To read open futures positions, check liquidation distances and monitor position changes, see the [HTX Positions API guide](/guides/htx-positions-api).
