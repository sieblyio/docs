---
title: "Crypto order history API in TypeScript: export orders from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Download crypto order history from Hyperliquid, Binance, Bybit, OKX and six other exchanges in TypeScript. Export filled, cancelled and rejected orders to CSV or JSON and keep a local archive."
---

# Crypto order history API in TypeScript: export orders from 10 exchanges {#crypto-order-history-api}

Download your crypto orders from 10 exchanges with the [Siebly SDKs](https://siebly.io/). The [complete program](#complete-program) returns filled, cancelled, rejected and expired orders in one format, together with open orders on Hyperliquid, Gate.io, Coinbase and Kraken. Export the results to CSV, JSON or JSONL, or maintain a local archive.

Use order history to find out what happened to an order, including orders that never executed. For each individual execution of an order, use the [crypto trade history API](/guides/crypto-trade-history-api).

## Supported crypto exchange order history APIs {#exchanges}

| Exchange | SDK | Methods | Orders returned |
| --- | --- | --- | --- |
| Hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `getOrderHistory()`, `getFrontendOpenOrders()` | Recent historical orders and open orders on the default DEX and Spot markets |
| Binance | [binance](https://www.npmjs.com/package/binance) | `getAllOrders()` | All orders for selected Spot pairs |
| Bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | `getHistoricOrders()` | Spot history; optional USDT linear and inverse derivatives |
| OKX | [okx-api](https://www.npmjs.com/package/okx-api) | `getOrderHistoryArchive()` | Spot history from the last 90 days; optional swaps and futures |
| Bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | `getSpotHistoricOrders()` | Spot history from the last 90 days |
| KuCoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | `getHFCompletedOrders()` | Completed high-frequency Spot orders for selected pairs |
| Gate.io | [gateio-api](https://www.npmjs.com/package/gateio-api) | `getSpotOrders()` | Open and finished orders for selected Spot pairs |
| Coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | `getOrders()` | Coinbase Advanced Trade Spot orders; optional futures |
| Kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | `getClosedOrders()`, `getOpenOrders()` | Closed and open Spot orders |
| HTX | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | `getOrderHistory()` | Filled and cancelled orders for selected Spot pairs, within the last 180 days |

## Install and set up read-only access {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-order-history-api.mts`. Hyperliquid needs only the public address of the main account. For centralised exchanges, use read-only API keys, disable trading and withdrawals, and restrict each key with a strict IP whitelist.

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0xYOUR_PUBLIC_WALLET

export BINANCE_API_KEY=YOUR_BINANCE_API_KEY
export BINANCE_API_SECRET=YOUR_BINANCE_API_SECRET
```

Replace `BINANCE` with `BYBIT`, `OKX`, `BITGET`, `KUCOIN`, `GATEIO`, `COINBASE`, `KRAKEN` or `HTX` to configure another exchange. OKX, Bitget and KuCoin also need a passphrase: `OKX_API_PASSPHRASE`, `BITGET_API_PASSPHRASE` or `KUCOIN_API_PASSPHRASE`.

## Download crypto order history to CSV or JSON {#download}

```sh
node crypto-order-history-api.mts download --exchange hyperliquid --days 7 --out exports/hyperliquid.json

node crypto-order-history-api.mts download --pairs BTC/USDT,ETH/USDT --days 7 --out exports/orders.csv

node crypto-order-history-api.mts download --from 2026-12-01T00:00:00Z --to 2026-12-15T00:00:00Z --derivatives --out exports/orders.jsonl
```

Without `--exchange`, the program queries every exchange that has at least one credential variable set. The default range is the last seven days, and the maximum is 180 days. Dates without a time zone are read as UTC. Orders are filtered by their creation time.

Binance, KuCoin, Gate.io and HTX require a symbol for each request. Pass those pairs with `--pairs`; the default is `BTC/USDT`. The other exchanges return orders across their supported markets. Add `--derivatives` to include Bybit USDT linear and inverse contracts, OKX swaps and futures, and Coinbase futures.

The program divides longer ranges into the windows accepted by each exchange: one day for Binance, two days for HTX, seven days for Bybit, KuCoin and finished Gate.io orders, and 30 days for Bitget. It downloads up to 10 pages per query. If more pages remain, it prints a warning. Increase the limit with `--pages 50` or shorten the date range.

If an exchange request fails, the program saves the results from the other exchanges and exits with a non-zero status.

## Read the exported order fields {#fields}

Each order contains `orderId`, `clientOrderId`, `symbol`, `side`, `type`, `createdAt` and `updatedAt`. The native symbol is preserved, except that Hyperliquid Spot identifiers are converted to pair names such as `HYPE/USDC`.

| Field | Meaning |
| --- | --- |
| `status` | `open`, `partially-filled`, `filled`, `cancelled`, `rejected`, `expired` or `other` |
| `exchangeStatus` | The original status returned by the exchange |
| `price` | The price specified when the order was placed |
| `quantity` | The original order size in base currency, or in contracts for derivative orders that use them |
| `quoteQuantity` | The original size of a market order specified in the quote currency |
| `filledQuantity` | The executed quantity in base currency, or contracts where applicable |
| `filledValue` | The executed value, or price multiplied by the executed quantity for contracts |
| `averagePrice` | The average execution price |
| `filledPercent` | `filledQuantity` as a percentage of `quantity` |

Hyperliquid's order history does not include average execution prices, so `averagePrice` is empty for Hyperliquid orders. An order cancelled after a partial fill keeps the status `cancelled` and retains its executed quantity.

## Find cancelled and partially filled orders {#filter}

Save a JSON export, then filter it without making another exchange request:

```sh
node crypto-order-history-api.mts report --input exports/hyperliquid.json --status cancelled,rejected --out exports/cancelled.csv

node crypto-order-history-api.mts report --input exports/hyperliquid.json --partial

node crypto-order-history-api.mts report --input exports/hyperliquid.json --id YOUR_CLIENT_ORDER_ID

node crypto-order-history-api.mts report --input exports/hyperliquid.json --summary
```

`--partial` returns orders that were cancelled, expired or rejected after some quantity executed. `--id` accepts an exchange order ID or a client order ID. Use it after an order submission times out to check whether the exchange received that request. An empty result alone does not prove that the order was never received.

Additional filters are `--exchange`, `--symbols`, `--side`, `--from` and `--to`. Filters also work with the `download` command. `--symbols` matches native symbols exactly, for example `--symbols ETH,BTCUSDT,XXBTZUSD`.

The `--summary` option counts orders by exchange and status. Its `closedFillRatePercent` is the percentage of closed orders that were fully filled.

## Archive crypto orders before the exchange removes them {#archive}

```sh
node crypto-order-history-api.mts download --days 2 --archive private/orders-archive.json --out exports/recent.csv

node crypto-order-history-api.mts report --input private/orders-archive.json --summary
```

Hyperliquid returns at most its 2,000 most recent order status changes. HTX no longer returns cancelled API orders through this endpoint two hours after cancellation. Run the first command regularly to keep these records.

The archive merges orders using the exchange, symbol and order ID, and replaces existing records with newer versions. Display filters do not remove orders from the archive. If one exchange fails, its previously archived orders remain unchanged. Run only one process at a time against the same archive file. The program writes exports and archives with permissions that allow only the file owner to read or write them.

## Frequently asked questions {#faq}

### How do I get my crypto order history in TypeScript?

Install the Siebly SDK for your exchange and call its order history method, such as `getAllOrders()` on Binance or `getHistoricOrders()` on Bybit. To combine exchanges, run the complete program on this page.

### Why does Bybit order history omit cancelled orders?

Bybit's default order history response excludes cancelled, rejected and deactivated orders from the last 24 hours. The program makes separate requests for each of those statuses and merges the results.

### Can I download Hyperliquid order history without an API key?

Yes. Call `getOrderHistory()` with the public wallet address. Hyperliquid returns several status changes for the same order, and the program keeps the latest one.

### Which file formats can I export?

Choose the extension of `--out`: `.csv`, `.json` or `.jsonl`. Use JSON for files that you want to read again with `report`.

## Complete crypto order history API program {#complete-program}

<<< @/../examples/crypto-order-history-api.ts

## Related order and trade guides {#next-steps}

- [Place and manage Hyperliquid orders](/guides/orders)
- [Trade on 10 exchanges](/guides/crypto-trading-api)
- [Export crypto trade history](/guides/crypto-trade-history-api)
- [Stream Hyperliquid account updates](/guides/private-streams)
