---
title: "TradingView webhook to crypto exchange orders in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Turn TradingView webhook alerts into crypto exchange orders with the `@siebly/hyperliquid-api` Hyperliquid API SDK and the Siebly TypeScript SDKs for Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Includes a Node.js webhook receiver that runs as a dry run on Hyperliquid Testnet first."
faq:
  - q: "Can TradingView place crypto exchange orders directly?"
    a: "No. A TradingView alert can send an HTTP POST webhook to a URL you choose, but TradingView does not hold exchange API keys or sign orders. You run a small server that receives the alert, checks it, and places the order through the exchange API, for example with a Siebly TypeScript SDK."
  - q: "How do I connect a TradingView webhook to Hyperliquid?"
    a: "Run a Node.js server with a public HTTPS URL, paste that URL with a secret token into the TradingView alert's webhook field, and send a JSON alert message with an id, symbol, side and size. The server validates the alert and calls RestClient.submitMarketOrder() from `@siebly/hyperliquid-api`, signed by an approved API wallet."
  - q: "How do I secure a TradingView webhook?"
    a: "TradingView cannot send custom headers, so put a long random token in the webhook URL path and compare it in constant time. Accept only known symbols and capped sizes, ignore repeated alert ids, serve the endpoint over HTTPS, and optionally allow only the TradingView source IP addresses. Keep exchange keys on the server with a strict IP whitelist, minimum permissions and withdrawals disabled."
  - q: "Can one TradingView webhook server trade on several exchanges?"
    a: "Yes. Validate the alert once, then route it by an exchange field or by symbol to a small order function for each exchange. The Siebly SDKs for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX each provide a typed order method."
---

# TradingView webhook to crypto exchange orders in TypeScript

A TradingView webhook sends an HTTP POST request to your server when an alert fires. TradingView does not place exchange orders itself, so you run a small receiver that checks each alert and places the order through the exchange API. With the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK, the receiver calls a typed order method and the SDK handles signing, nonces and asset IDs. The same pattern works for the other Siebly SDKs, so one receiver can route TradingView alerts to Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX.

The example on this page is a Node.js webhook receiver built on `node:http` and `RestClient`. It checks a secret token in the URL, validates the alert, ignores repeats, and either prints the Hyperliquid order it would place or submits a market order. It runs as a dry run on [Testnet](/guides/testing-environments) by default.

## How a TradingView webhook reaches an exchange

1. A TradingView alert fires and TradingView posts the alert message to your webhook URL.
2. Your server checks the secret token, parses the JSON message and validates the symbol, side and size.
3. Your server maps the alert to an exchange order and sends it with the Siebly SDK for that exchange.
4. Your server logs the order result and follows account updates for fills.

## What TradingView sends

TradingView posts the alert message as the request body. The TradingView [webhook documentation](https://www.tradingview.com/support/solutions/43000529348-about-webhooks/) lists these requirements:

- Webhook alerts need two-factor authentication on the TradingView account.
- The webhook URL must use port 80 or 443, so publish it over HTTPS on a standard port.
- TradingView cancels a request if your server takes longer than three seconds to respond.
- Requests come from a fixed list of TradingView IP addresses, which you can allow at your firewall or reverse proxy.

TradingView cannot add custom headers, so the example puts a random token in the URL path. Never put an exchange key or API wallet key in an alert message.

## The alert message

Paste this into the alert's **Message** box. `&#123;&#123;timenow&#125;&#125;` and `&#123;&#123;strategy.order.action&#125;&#125;` are TradingView placeholders. For a plain price alert, use a fixed `"buy"` or `"sell"` instead of the strategy placeholder.

```json
{
  "id": "&#123;&#123;timenow&#125;&#125;",
  "symbol": "BTC",
  "side": "&#123;&#123;strategy.order.action&#125;&#125;",
  "size": "0.001"
}
```

## The webhook receiver

Save the example below as `tradingview-webhook.mts`. It checks the token, validates the alert body, derives a Hyperliquid client order ID from the alert id, and either returns the planned order (dry run) or submits it with `submitMarketOrder()`.

<<< @/../examples/tradingview-webhook.ts

The checks that run before an order:

| Check | Why |
| --- | --- |
| Token in the URL path, compared in constant time | Rejects requests that do not know your webhook URL |
| `ALLOWED_SYMBOLS` | Limits the markets an alert can trade |
| `MAX_ORDER_SIZE` | Caps the size of a single alert |
| Body limited to 2,000 characters | Rejects oversized requests |
| Client order ID derived from the alert id | The same alert always maps to the same client order ID, so each order is traceable to its alert |
| In-memory seen set | Answers a repeated alert with duplicate without placing a second order |

## Run it as a dry run on Testnet

Use Node.js 24, which runs TypeScript files directly.

```sh
npm install @siebly/hyperliquid-api
export WEBHOOK_TOKEN=$(node -e "console.log(require('crypto').randomBytes(18).toString('hex'))")
node tradingview-webhook.mts
```

The receiver defaults to Testnet and a dry run. In another terminal, send an alert the way TradingView would:

```sh
curl -X POST http://127.0.0.1:3000/webhook/$WEBHOOK_TOKEN \
  -H 'Content-Type: application/json' \
  -d '{"id":"2026-12-28T21:10:00Z","symbol":"BTC","side":"buy","size":"0.001"}'
```

A dry run on 28 December 2026 returned:

```json
{"status":"dry-run","network":"testnet","mid":"48721.5","order":{"symbol":"BTC","side":"buy","size":"0.001","maxSlippage":0.01,"clientOrderId":"0x445072e480b27cb28bf5ee82debe3d59"}}
```

Sending the same id again returns `{"status":"duplicate","id":"2026-12-28T21:10:00Z"}`. A symbol outside `ALLOWED_SYMBOLS` returns `{"error":"symbol is not in ALLOWED_SYMBOLS."}`, a size above `MAX_ORDER_SIZE` returns `{"error":"size must be a decimal string above 0 and within MAX_ORDER_SIZE."}`, and a wrong token returns `404`.

## Place Testnet orders

Create a Testnet account, fund it with test USDC and approve a Testnet API wallet on the [Testnet API page](https://app.hyperliquid-testnet.xyz/API), as described in [API wallet setup](/guides/api-key). Then start the receiver with orders enabled:

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0xYourTestnetAccount
export HYPERLIQUID_API_WALLET_KEY=0xYourTestnetApiWalletKey
WEBHOOK_DRY_RUN=false node tradingview-webhook.mts
```

Each accepted alert now signs a market order on Testnet. `submitMarketOrder()` sends an immediate-or-cancel limit order priced from the mid price plus `maxSlippage`. The response lists a status for each order, and the receiver reports filled, resting or rejected, as the [orders guide](/guides/orders) describes. Hyperliquid rejects orders worth less than 10 USDC, so choose a size that clears that minimum at the current price.

## Go public

TradingView needs to reach the receiver over HTTPS on port 443. Run the Node.js process behind a reverse proxy or a hosted tunnel that terminates TLS and forwards `/webhook/` to your port. Use the alert URL `https://your-domain.example/webhook/<token>`, and check the **Webhook status** column in the TradingView alert log after the first alert fires.

If placing an order can take close to three seconds, respond to TradingView as soon as the alert is validated and place the order afterwards, then record the result in your logs.

To trade on Mainnet, set `HYPERLIQUID_TESTNET=false`, use a Mainnet account and API wallet, and keep `MAX_ORDER_SIZE` small until the alert flow is proven. Mainnet orders use real funds.

For a dedicated Hyperliquid receiver that follows Pine Script strategy positions across perpetuals, Spot and HIP-3, see [connect TradingView to the Hyperliquid API](/guides/hyperliquid-tradingview-webhook).

For a dedicated Binance receiver with persistent alert storage, position closing and Spot and USD-M Futures support, see [connect TradingView to the Binance API](https://docs.siebly.com/binance/guides/binance-tradingview-webhook.html).

## Route TradingView alerts to other exchanges

To trade on more than one exchange, add an exchange field to the alert message and call one order function per exchange after the same validation. Each function below places a market order with a client order ID, so a repeated alert can be traced. They use exported SDK types only.

| Exchange | npm package | REST client | Order method |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `RestClient` | `submitMarketOrder()` |
| Binance | `binance` | `MainClient` | `submitNewOrder()` |
| Bybit | `bybit-api` | `RestClientV5` | `submitOrder()` |
| OKX | `okx-api` | `RestClient` | `submitOrder()` |
| Bitget | `bitget-api` | `RestClientV3` | `submitNewOrder()` |
| KuCoin | `kucoin-api` | `SpotClient` | `submitHFOrder()` |
| Gate.io | `gateio-api` | `RestClient` | `submitSpotOrder()` |
| Coinbase | `coinbase-api` | `CBAdvancedTradeClient` | `submitOrder()` |
| Kraken | `@siebly/kraken-api` | `SpotClient` | `submitOrder()` |
| HTX | `@siebly/htx-api` | `SpotClient` | `submitOrder()` |

```typescript
import { MainClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV3 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinSpotClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import { CBAdvancedTradeClient } from 'coinbase-api';
import { SpotClient as KrakenSpotClient } from '@siebly/kraken-api';
import { SpotClient as HtxSpotClient } from '@siebly/htx-api';

type Side = 'buy' | 'sell';

export async function binanceOrder(side: Side, size: string, id: string) {
  const client = new BinanceClient({ api_key: process.env.BINANCE_API_KEY, api_secret: process.env.BINANCE_API_SECRET });
  return client.submitNewOrder({ symbol: 'BTCUSDT', side: side === 'buy' ? 'BUY' : 'SELL', type: 'MARKET', quantity: size, newClientOrderId: id });
}

export async function bybitOrder(side: Side, size: string, id: string) {
  const client = new BybitClient({ key: process.env.BYBIT_API_KEY, secret: process.env.BYBIT_API_SECRET });
  return client.submitOrder({ category: 'spot', symbol: 'BTCUSDT', side: side === 'buy' ? 'Buy' : 'Sell', orderType: 'Market', qty: size, marketUnit: 'baseCoin', orderLinkId: id });
}

export async function okxOrder(side: Side, size: string, id: string) {
  const client = new OkxClient({ apiKey: process.env.OKX_API_KEY, apiSecret: process.env.OKX_API_SECRET, apiPass: process.env.OKX_API_PASSPHRASE });
  return client.submitOrder({ instId: 'BTC-USDT', tdMode: 'cash', side, ordType: 'market', sz: size, tgtCcy: 'base_ccy', clOrdId: id });
}

export async function bitgetOrder(side: Side, size: string, id: string) {
  const client = new BitgetClient({ apiKey: process.env.BITGET_API_KEY, apiSecret: process.env.BITGET_API_SECRET, apiPass: process.env.BITGET_API_PASSPHRASE });
  return client.submitNewOrder({ category: 'SPOT', symbol: 'BTCUSDT', side, orderType: 'market', qty: size, clientOid: id });
}

export async function kucoinOrder(side: Side, size: string, id: string) {
  const client = new KucoinSpotClient({ apiKey: process.env.KUCOIN_API_KEY, apiSecret: process.env.KUCOIN_API_SECRET, apiPassphrase: process.env.KUCOIN_API_PASSPHRASE });
  return client.submitHFOrder({ symbol: 'BTC-USDT', side, type: 'market', size, clientOid: id });
}

export async function gateioOrder(side: Side, size: string, id: string) {
  const client = new GateClient({ apiKey: process.env.GATEIO_API_KEY, apiSecret: process.env.GATEIO_API_SECRET });
  return client.submitSpotOrder({ currency_pair: 'BTC_USDT', account: 'spot', side, type: 'market', amount: size, time_in_force: 'ioc', text: 't-' + id.slice(0, 28) });
}

export async function coinbaseOrder(side: Side, size: string, id: string) {
  const client = new CBAdvancedTradeClient({ apiKey: process.env.COINBASE_API_KEY, apiSecret: process.env.COINBASE_API_SECRET });
  return client.submitOrder({ product_id: 'BTC-USD', side: side === 'buy' ? 'BUY' : 'SELL', client_order_id: id, order_configuration: { market_market_ioc: { base_size: size } } });
}

export async function krakenOrder(side: Side, size: string, id: string) {
  const client = new KrakenSpotClient({ apiKey: process.env.KRAKEN_API_KEY, apiSecret: process.env.KRAKEN_API_SECRET });
  return client.submitOrder({ pair: 'XBTUSD', type: side, ordertype: 'market', volume: size, cl_ord_id: id });
}

export async function htxOrder(accountId: string, side: Side, size: string, id: string) {
  const client = new HtxSpotClient({ apiKey: process.env.HTX_API_KEY, apiSecret: process.env.HTX_API_SECRET });
  return client.submitOrder({ 'account-id': accountId, symbol: 'btcusdt', type: side === 'buy' ? 'buy-market' : 'sell-market', amount: size, 'client-order-id': id });
}
```

Market order size units differ by exchange. On some spot markets a market buy size is the quote currency amount rather than the base currency amount, and Gate.io client order IDs in `text` must start with `t-`. HTX orders also need the spot `account-id` from the account list. Check the minimum size, size unit and client order ID rules in each exchange's order guide before you send live alerts: [Binance](https://docs.siebly.com/binance/guides/orders.html), [Bybit](https://docs.siebly.com/bybit/guides/orders.html), [OKX](https://docs.siebly.com/okx/guides/orders.html), [Bitget](https://docs.siebly.com/bitget/guides/orders.html), [KuCoin](https://docs.siebly.com/kucoin/guides/orders.html), [Gate.io](https://docs.siebly.com/gateio/guides/orders.html), [Coinbase](https://docs.siebly.com/coinbase/guides/orders.html), [Kraken](https://docs.siebly.com/kraken/guides/orders.html) and [HTX](https://docs.siebly.com/htx/guides/orders.html).

## Secure the webhook and your keys

- Use a random `WEBHOOK_TOKEN` of at least 24 characters, serve the endpoint over HTTPS, and rotate the token if the URL leaks.
- Allow only the TradingView source IP addresses at your firewall or reverse proxy where you can.
- Keep `ALLOWED_SYMBOLS` and `MAX_ORDER_SIZE` tight, and log every alert and order result.
- Use a dedicated API wallet for the receiver on Hyperliquid, and give it an expiry.
- On exchanges that use API keys, create a dedicated key for the receiver, apply a strict IP whitelist, grant only the minimum required permissions, and keep withdrawals disabled.
- Keep keys on the server, never in alert messages, browser code or a public repository.

## Frequently asked questions

### Can TradingView place crypto exchange orders directly?

No. A TradingView alert can send an HTTP POST webhook to a URL you choose, but TradingView does not hold exchange API keys or sign orders. You run a small server that receives the alert, checks it, and places the order through the exchange API, for example with a Siebly TypeScript SDK.

### How do I connect a TradingView webhook to Hyperliquid?

Run a Node.js server with a public HTTPS URL, paste that URL with a secret token into the TradingView alert's webhook field, and send a JSON alert message with an id, symbol, side and size. The server validates the alert and calls RestClient.submitMarketOrder() from `@siebly/hyperliquid-api`, signed by an approved API wallet.

### How do I secure a TradingView webhook?

TradingView cannot send custom headers, so put a long random token in the webhook URL path and compare it in constant time. Accept only known symbols and capped sizes, ignore repeated alert ids, serve the endpoint over HTTPS, and optionally allow only the TradingView source IP addresses. Keep exchange keys on the server with a strict IP whitelist, minimum permissions and withdrawals disabled.

### Can one TradingView webhook server trade on several exchanges?

Yes. Validate the alert once, then route it by an exchange field or by symbol to a small order function for each exchange. The Siebly SDKs for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX each provide a typed order method.

## Where to go next

- [Place and cancel Hyperliquid orders](/guides/orders)
- [Build a Hyperliquid trading bot in TypeScript](/guides/trading-bot)
- [Crypto trading bot in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Hyperliquid Testnet](/guides/testing-environments)
- [Hyperliquid API wallet setup](/guides/api-key)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Siebly.io](https://siebly.io/)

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

## Crypto n8n integration for 10 exchanges {#crypto-n8n}

To connect n8n workflows to market data and price alerts on Hyperliquid and nine other exchanges, see the [crypto n8n integration guide](/guides/crypto-n8n).
