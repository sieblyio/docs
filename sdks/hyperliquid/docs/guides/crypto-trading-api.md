---
title: "Crypto trading API in TypeScript: buy and sell on 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Use a crypto trading API in TypeScript and Node.js with the Siebly SDKs. Place limit, post-only and market orders on Hyperliquid, Binance and eight other exchanges, list open orders, check filled quantities and cancel orders."
faq:
  - q: "How do I buy and sell crypto with an API in TypeScript?"
    a: "Install the Siebly SDK for the exchange, create a REST client with your credentials and call its order method. On Hyperliquid, use `RestClient.submitLimitOrder()` or `submitMarketOrder()`. On Binance Spot, use `MainClient.submitNewOrder()`."
  - q: "Is there a crypto trading API for multiple exchanges?"
    a: "The Siebly SDKs cover Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. The program on this page turns the same command-line options into the order request each SDK expects."
  - q: "Can I test a crypto trading API without placing an order?"
    a: "Yes. Run `node crypto-trading.mts preview` to generate orders from public market data. To place orders with simulated funds, use `--test` on a supported exchange with test credentials."
  - q: "Does an accepted crypto order mean it has filled?"
    a: "No. An accepted limit order can remain open or fill partially. Check its status and filled quantity with the `status` command or a private WebSocket stream."
  - q: "Why does an exchange reject a crypto order for invalid precision?"
    a: "Each exchange defines increments for price and quantity. Read the current market rules from the exchange and round the order to those increments. Hyperliquid perpetual prices also have a limit of five significant figures, except for integer prices."
---

# Crypto trading API in TypeScript: buy and sell on 10 exchanges

A crypto trading API lets your program buy and sell cryptocurrency on an exchange. The open-source [Siebly SDKs](https://siebly.io/) sign order requests for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. The program on this page reads each market's price and quantity increments, prepares an order, and uses the same commands to check and cancel orders on all ten.

## Place a Hyperliquid limit order on Testnet {#hyperliquid}

Install the Hyperliquid SDK with `npm install @siebly/hyperliquid-api`. Save this file as `hyperliquid-trading.mts`. It reads the Hyperliquid Testnet order book and prepares a post-only BTC buy 10% below the best bid, worth approximately 15 USDC.

<<< @/../examples/hyperliquid-trading.ts

With Node.js 24 or later, run the preview without credentials:

```sh
node hyperliquid-trading.mts
```

To submit the order to Testnet, store a Testnet API wallet key and its account address in a private `.env` file and run `node --env-file=.env hyperliquid-trading.mts --submit`. Create a dedicated API wallet with an expiry, as described in [Hyperliquid API wallets and signatures](/guides/authentication). Apply a strict IP whitelist and the minimum required permissions to any exchange API key you use.

## Crypto trading APIs for 10 exchanges {#exchanges}

The combined program trades Hyperliquid perpetual futures collateralised in USDC and Spot markets on the other nine exchanges.

| Exchange | SDK and order guide | BTC market | Place | Check status | Cancel |
| --- | --- | --- | --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) · [orders](https://docs.siebly.com/hyperliquid/guides/orders.html) | `BTC` perpetual | `submitLimitOrder()`, `submitMarketOrder()` | `getOrderStatus()` | `cancelOrders()` |
| Binance | [`binance`](https://www.npmjs.com/package/binance) · [orders](https://docs.siebly.com/binance/guides/orders.html) | `BTCUSDT` | `submitNewOrder()` | `getOrder()` | `cancelOrder()` |
| Bybit | [`bybit-api`](https://www.npmjs.com/package/bybit-api) · [orders](https://docs.siebly.com/bybit/guides/orders.html) | `BTCUSDT` | `submitOrder()` | `getActiveOrders()`, `getHistoricOrders()` | `cancelOrder()` |
| OKX | [`okx-api`](https://www.npmjs.com/package/okx-api) · [orders](https://docs.siebly.com/okx/guides/orders.html) | `BTC-USDT` | `submitOrder()` | `getOrderDetails()` | `cancelOrder()` |
| Bitget | [`bitget-api`](https://www.npmjs.com/package/bitget-api) · [orders](https://docs.siebly.com/bitget/guides/orders.html) | `BTCUSDT` | `submitNewOrder()` | `getOrderInfo()` | `cancelOrder()` |
| KuCoin | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) · [orders](https://docs.siebly.com/kucoin/guides/orders.html) | `BTC-USDT` | `submitHFOrder()` | `getHFOrderDetailsByOrderId()` | `cancelHFOrder()` |
| Gate.io | [`gateio-api`](https://www.npmjs.com/package/gateio-api) · [orders](https://docs.siebly.com/gateio/guides/orders.html) | `BTC_USDT` | `submitSpotOrder()` | `getSpotOrder()` | `cancelSpotOrder()` |
| Coinbase | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) · [orders](https://docs.siebly.com/coinbase/guides/orders.html) | `BTC-USD` | `submitOrder()` | `getOrder()` | `cancelOrders()` |
| Kraken | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) · [orders](https://docs.siebly.com/kraken/guides/orders.html) | `XBTUSD` | `submitOrder()` | `getOrders()` | `cancelOrder()` |
| HTX | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) · [orders](https://docs.siebly.com/htx/guides/orders.html) | `btcusdt` | `submitOrder()` | `getOrder()` | `cancelOrderById()` |

Bitget uses `RestClientV3`, which requires a Bitget Unified Trading Account.

## Preview crypto buy and sell orders {#preview}

Install the SDKs:

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete trading program](#complete-program) as `crypto-trading.mts`. By default, it prepares a BTC buy order worth approximately 20 USD, USDT or USDC on each of the ten exchanges.

```sh
node crypto-trading.mts preview
node crypto-trading.mts preview --asset ETH --side sell --value 30
node crypto-trading.mts preview --exchange hyperliquid,binance --quantity 0.001 --price 40000 --format json
```

The JSON output includes the exchange-specific request that the program would send. Previews use public market data and send no orders. Their client order IDs are for illustration; a submitted order receives a new ID.

By default, a limit buy uses the best bid and a limit sell uses the best ask. The program rounds quantities down to the exchange's size increment. Limit buy prices round down and limit sell prices round up. For Hyperliquid, it also applies the five significant figures rule. It rejects an order below the market's minimum quantity or value, and any order above `--max-value`, which defaults to 100. The program treats the limits as amounts in the selected market's quote currency, whether that is USD, USDT or USDC.

## Place limit, post-only and market orders {#place}

Set only the credentials for the exchanges you use in a server-side `.env` file.

| Exchange | Environment variables |
| --- | --- |
| Hyperliquid | `HYPERLIQUID_ACCOUNT_ADDRESS`, and `HYPERLIQUID_API_WALLET_KEY` for placing or cancelling orders |
| Binance | `BINANCE_API_KEY`, `BINANCE_API_SECRET` |
| Bybit | `BYBIT_API_KEY`, `BYBIT_API_SECRET` |
| OKX | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` |
| Bitget | `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` |
| KuCoin | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` |
| Gate.io | `GATEIO_API_KEY`, `GATEIO_API_SECRET` |
| Coinbase | `COINBASE_API_KEY`, `COINBASE_API_SECRET` |
| Kraken | `KRAKEN_API_KEY`, `KRAKEN_API_SECRET` |
| HTX | `HTX_API_KEY`, `HTX_API_SECRET` |

Give each API key only the read and trading permissions it needs, disable withdrawals, and apply a strict IP whitelist where the exchange supports one. Keep the keys and the `.env` file on your server.

```sh
node crypto-trading.mts place --exchange hyperliquid --test --type post-only --value 20
node --env-file=.env crypto-trading.mts place --exchange hyperliquid --test --type post-only --value 20 --submit
node --env-file=.env crypto-trading.mts place --exchange binance --test --side sell --type market --quantity 0.0005 --submit
```

`place` remains a dry run until you add `--submit`. Each submitted command sends one order to one exchange. Use `--test` with credentials issued for that exchange's test environment. Without `--test`, a submitted order uses real funds.

| Order type | Behaviour |
| --- | --- |
| `--type limit` | Buys at the specified price or lower, or sells at the specified price or higher. Any unfilled quantity remains open. |
| `--type post-only` | Adds a limit order to the order book only if it does not immediately match an existing order. |
| `--type market` | Executes against available orders. Hyperliquid market orders use a maximum slippage of 0.5%. |

### Market order quantities by exchange {#market-orders}

Pass the quantity in the base asset with `--quantity`, or the approximate value in the quote asset with `--value`. The program converts the input when an exchange expects a different unit.

| Market order | Amount sent to the exchange |
| --- | --- |
| Hyperliquid, Binance, OKX, KuCoin, Coinbase, Kraken | Base-asset quantity |
| Bybit | Base-asset quantity, with `marketUnit: 'baseCoin'` |
| Bitget, Gate.io, HTX | Quote-asset amount for buys, rounded down to two decimal places; base-asset quantity for sells |

To check a market order against `--max-value`, the program uses the current best bid or ask. For a Hyperliquid buy, it adds the 0.5% slippage allowance. The final execution value can differ as the order consumes the order book.

## List open orders across exchanges {#open-orders}

```sh
node --env-file=.env crypto-trading.mts open
node --env-file=.env crypto-trading.mts open --asset ETH --format csv > open-orders.csv
node --env-file=.env crypto-trading.mts open --exchange hyperliquid --test --format json
```

The `open` command queries every exchange with configured credentials and skips the others. For Hyperliquid, the account address alone is enough to list orders. Each row contains the exchange, market, order ID, client order ID, side, price, quantity, filled quantity and the exchange's own status. If an exchange request fails, the program reports the error on standard error and exits with a non-zero status.

The command retrieves all pages from Bybit, Bitget and Coinbase. It returns up to 100 orders from OKX and Gate.io and up to 500 from HTX. Coinbase rows include price and original quantity only for regular limit orders.

## Check and cancel a crypto order {#cancel}

Use the `orderId` returned when the order was placed. Include `--asset` and `--test` if the original order used another asset or a test environment.

```sh
node --env-file=.env crypto-trading.mts status --exchange hyperliquid --test --order-id 123456
node --env-file=.env crypto-trading.mts cancel --exchange hyperliquid --test --order-id 123456
node --env-file=.env crypto-trading.mts cancel --exchange hyperliquid --test --order-id 123456 --submit
```

The first cancellation command previews the order. Adding `--submit` requests cancellation of its remaining quantity. Run `status` afterwards to check the final state and any partial fills. For continuous updates, subscribe to the exchange's private WebSocket stream before placing orders; see [Hyperliquid account updates](/guides/private-streams).

## Recover an order after a timeout {#timeouts}

Before sending an order, the program appends its parameters and client order ID to `trading-data/orders.jsonl`. It appends the exchange order ID after receiving the response. The program never automatically retries an order submission.

If a request fails or times out, look for the saved client order ID in open orders and private account updates. The exchange may have accepted the order even though your program received no response. An order missing from one response is not enough to establish that it was rejected.

## Test environments for crypto trading APIs {#testing}

Add `--test` to read and trade on:

- Hyperliquid, Binance and Bybit Testnet
- OKX and Bitget demo trading
- Gate.io TestNet

This program does not configure test environments for KuCoin, Coinbase, Kraken or HTX, and it stops if you combine one of those exchanges with `--test`. Their previews without `--submit` still work on public production data.

## Complete crypto trading program {#complete-program}

<<< @/../examples/crypto-trading.ts

## Frequently asked questions

### How do I buy and sell crypto with an API in TypeScript?

Install the Siebly SDK for the exchange, create a REST client with your credentials and call its order method. On Hyperliquid, use `RestClient.submitLimitOrder()` or `submitMarketOrder()`. On Binance Spot, use `MainClient.submitNewOrder()`.

### Is there a crypto trading API for multiple exchanges?

The Siebly SDKs cover Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. The program on this page turns the same command-line options into the order request each SDK expects.

### Can I test a crypto trading API without placing an order?

Yes. Run `node crypto-trading.mts preview` to generate orders from public market data. To place orders with simulated funds, use `--test` on a supported exchange with test credentials.

### Does an accepted crypto order mean it has filled?

No. An accepted limit order can remain open or fill partially. Check its status and filled quantity with the `status` command or a private WebSocket stream.

### Why does an exchange reject a crypto order for invalid precision?

Each exchange defines increments for price and quantity. Read the current market rules from the exchange and round the order to those increments. Hyperliquid perpetual prices also have a limit of five significant figures, except for integer prices.

## Related crypto trading guides

- [Read crypto order books and estimate execution prices](/guides/crypto-order-book-api).
- [Build a crypto trading bot](/guides/trading-bot).
- [Send TradingView webhooks to crypto exchanges](/guides/tradingview-webhook).
- [Read crypto account balances and portfolio value](/guides/crypto-portfolio-api).
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/).
- [Binance SDK overview](https://siebly.io/sdk/binance/).
- [List crypto trading pairs and detect new listings on 10 exchanges](/guides/crypto-trading-pairs-api).

## SDK documentation for each exchange

Browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).

| Exchange | SDK documentation | Exchange-specific API guide |
| --- | --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](/) | [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) | [Binance API in Node.js](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) | [Bybit API in Node.js](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) | [OKX API in Node.js](https://docs.siebly.com/okx/guides/okx-api-nodejs.html) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) | [Bitget API in Node.js](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) | [KuCoin API in Node.js](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) | [Gate.io API in Node.js](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) | [Coinbase API in Node.js](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) | [Kraken API in Node.js](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) | [HTX API in Node.js](https://docs.siebly.com/htx/guides/htx-api-nodejs.html) |

## Crypto TWAP API for 10 exchanges {#crypto-twap-api}

To schedule and simulate TWAP, VWAP and percentage-of-volume orders on Hyperliquid and nine other exchanges, see the [crypto TWAP API guide](/guides/crypto-twap-api).
