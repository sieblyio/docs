---
title: "Crypto testnet API in TypeScript: demo trading and sandboxes for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Test crypto exchange API integrations in TypeScript on Hyperliquid Testnet, Binance, Bybit, OKX, Bitget, Coinbase and Gate.io, with order validation and local simulations for KuCoin, Kraken and HTX."
faq:
  - q: "Which crypto exchanges have testnet APIs?"
    a: "This program connects to Testnet on Hyperliquid, Binance, Bybit and Gate.io, demo trading on OKX and Bitget, and the Coinbase Exchange sandbox. Binance and Bybit also offer separate demo environments. The Siebly SDKs have no test trading environment for KuCoin or HTX, and Kraken Spot has no public testnet."
  - q: "Can I use production API keys on a crypto testnet?"
    a: "Create separate keys for each test or demo environment. The program reads test credentials from variables beginning with `TEST_` and alternate Binance and Bybit demo credentials from variables beginning with `DEMO_`. It never falls back to production credentials."
  - q: "Is crypto demo trading the same as local paper trading?"
    a: "Exchange testnets and demo services receive orders through the exchange API and manage virtual account funds. Local paper trading simulates order states within your application. Coinbase's Advanced Trade static sandbox returns fixed sample responses."
  - q: "Why does a testnet price differ from the live crypto price?"
    a: "Most testnets have separate order books, so test prices and spreads can differ from production prices and some levels can be empty. Bybit demo trading uses production public market data."
  - q: "Can this program send a real order?"
    a: "Its `cycle` and `recover` commands send orders or cancellations only to test, demo or sandbox environments. The optional `validate --submit` command sends an authenticated validation request to KuCoin or Kraken production, which does not place the order on the market."
---

# Crypto testnet API in TypeScript for 10 exchanges {#crypto-testnet-api}

A crypto testnet API lets you place and cancel orders with virtual funds before connecting an application to a live account. This TypeScript program uses the [Siebly SDKs](https://siebly.io/) to compare test and production markets, stream Hyperliquid Testnet prices, and run a test order through submission, status lookup and cancellation. Without additional options, it only reads public data.

## Crypto exchange testnet, demo and sandbox APIs {#exchanges}

| Exchange | SDK package | Value for `--exchange` | Testing available in this program | SDK setting |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | Testnet perpetual market | `testnet: true` |
| Binance | `binance` | `binance` | Spot Testnet; Spot demo with `--demo` | `testnet: true` or `demoTrading: true` |
| Bybit | `bybit-api` | `bybit` | Spot Testnet; Spot demo with `--demo` | `testnet: true` or `demoTrading: true` |
| OKX | `okx-api` | `okx` | Spot demo trading | `demoTrading: true` |
| Bitget | `bitget-api` | `bitget` | Unified Trading Account Spot demo trading | `demoTrading: true` |
| KuCoin | `kucoin-api` | `kucoin` | Order validation on production; local simulation | `SpotClient.submitHFOrderTest()` |
| Gate.io | `gateio-api` | `gateio` | Spot TestNet | `useTestnet: true` |
| Coinbase | `coinbase-api` | `coinbase` | Coinbase Exchange sandbox; separate static Advanced Trade mock responses | `useSandbox: true` |
| Kraken | `@siebly/kraken-api` | `kraken` | Order validation on production; local simulation | `validate: true` |
| HTX | `@siebly/htx-api` | `htx` | Local simulation using production market data | No test environment in the SDK |

The default market is BTC. Hyperliquid uses the BTC perpetual market, Coinbase uses BTC-USD Spot, Kraken uses XBTUSD Spot, and the other exchanges use BTCUSDT Spot pairs. Coinbase's production comparison uses Advanced Trade public data, while its test order cycle uses the separate Coinbase Exchange sandbox. Some test environments list fewer markets than production, and Coinbase Exchange sandbox supports only a subset of Coinbase markets.

## Install the SDKs and compare testnet prices {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-testnet-api
cd crypto-testnet-api
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-testnet-api.mts` and run:

```sh
node crypto-testnet-api.mts environments
node crypto-testnet-api.mts compare --asset BTC --out btc-comparison.csv
node crypto-testnet-api.mts compare --exchange hyperliquid,binance,okx --asset ETH
node crypto-testnet-api.mts compare --exchange binance,bybit --demo
```

`compare` is the default command. For each exchange it reads production and test market data concurrently and reports the bid, ask, midpoint and spread. `differenceBps` is the test midpoint minus the production midpoint, divided by the production midpoint and multiplied by 10,000. `changedRules` lists differences in price ticks, quantity steps, minimum order sizes, minimum order values and trading status.

If a test order book is empty on one side, the corresponding price and midpoint are `null`. KuCoin, Kraken and HTX have a `null` test result because this program has no matching test market for them. An error on one exchange does not stop the others; the program prints the complete report and exits with status 1. Output files are created only if the specified filename does not already exist. Use `.json` or `.csv` for comparison reports.

## Check the Hyperliquid Testnet WebSocket {#stream}

```sh
node crypto-testnet-api.mts stream --asset BTC --seconds 10
node crypto-testnet-api.mts stream --asset BTC --seconds 10 --production
```

Both commands subscribe to `l2Book` and print the number of updates received and the latest best bid and ask. The first connects to Testnet. Add `--production` to check the Mainnet stream.

## Configure separate testnet API keys {#credentials}

Run `node crypto-testnet-api.mts environments` to print the environment variable names for every exchange. Store the values in a file named `.env` that you exclude from version control:

| Environment | Variables |
| --- | --- |
| Hyperliquid Testnet | `TEST_HYPERLIQUID_ACCOUNT_ADDRESS`, and `TEST_HYPERLIQUID_API_WALLET_KEY` for orders |
| Binance Spot Testnet | `TEST_BINANCE_API_KEY`, `TEST_BINANCE_API_SECRET` |
| Bybit Testnet | `TEST_BYBIT_API_KEY`, `TEST_BYBIT_API_SECRET` |
| OKX demo | `TEST_OKX_API_KEY`, `TEST_OKX_API_SECRET`, `TEST_OKX_API_PASSPHRASE` |
| Bitget demo | `TEST_BITGET_API_KEY`, `TEST_BITGET_API_SECRET`, `TEST_BITGET_API_PASSPHRASE` |
| Gate.io TestNet | `TEST_GATEIO_API_KEY`, `TEST_GATEIO_API_SECRET` |
| Coinbase Exchange sandbox | `TEST_COINBASE_EXCHANGE_API_KEY`, `TEST_COINBASE_EXCHANGE_API_SECRET`, `TEST_COINBASE_EXCHANGE_API_PASSPHRASE` |
| Binance or Bybit demo | The same Binance or Bybit names with `DEMO_` instead of `TEST_` |
| KuCoin, Kraken or HTX production checks | `VALIDATION_KUCOIN_API_KEY`, `VALIDATION_KUCOIN_API_SECRET`, `VALIDATION_KUCOIN_API_PASSPHRASE`; `VALIDATION_KRAKEN_API_KEY`, `VALIDATION_KRAKEN_API_SECRET`; `VALIDATION_HTX_API_KEY`, `VALIDATION_HTX_API_SECRET` |

Create credentials in the same environment that the command uses. Apply strict IP whitelists wherever the exchange supports them, grant only the minimum permissions required, and leave withdrawals disabled. For Hyperliquid, use a dedicated API wallet approved by the Testnet account.

List open orders for BTC on a test account:

```sh
node --env-file=.env crypto-testnet-api.mts orders --exchange hyperliquid
node --env-file=.env crypto-testnet-api.mts orders --exchange binance --demo
node --env-file=.env crypto-testnet-api.mts orders --exchange htx --production
```

The Hyperliquid command needs only the public account address. The HTX command reads production orders and does not change them. OKX and Coinbase Exchange return up to 100 orders per request; Bitget follows the pagination cursor to collect more.

## Place, check and cancel a crypto testnet order {#cycle}

Preview a post-only buy order first:

```sh
node crypto-testnet-api.mts cycle --exchange hyperliquid --asset BTC --value 25 --distance 10
```

The default price is 10% below the best bid. The default value is 25 units of the quote currency, increased if the market requires a larger minimum order. The program rounds the price and quantity to the market's increments and rejects an order above `--max-value`, which defaults to 100.

To send the test order, add `--submit` and a new journal filename:

```sh
node --env-file=.env crypto-testnet-api.mts cycle --exchange hyperliquid --asset BTC --submit --journal hyperliquid-test-1.json
node --env-file=.env crypto-testnet-api.mts cycle --exchange okx --asset ETH --submit --journal okx-test-1.json
```

The program writes the client order ID to the journal before submitting the order. It then saves the exchange order ID, waits one second, reads the order status, cancels any remaining order and checks the final status. A post-only order can still fill after it reaches the order book if the price falls. The journal records the final filled quantity, so check that value and the test account before starting another cycle.

The cycle command supports Hyperliquid, Binance, Bybit, OKX, Bitget, Gate.io and Coinbase Exchange. It has no option to place or cancel production orders. Ctrl+C during a cycle waits for the current cycle to finish its cancellation check.

## Recover a test order after a timeout {#recover}

The program never retries order submission. After a timeout, the exchange may already have accepted the order. Read the saved order without changing it:

```sh
node --env-file=.env crypto-testnet-api.mts recover --journal hyperliquid-test-1.json
```

To cancel the remaining order and verify its status:

```sh
node --env-file=.env crypto-testnet-api.mts recover --journal hyperliquid-test-1.json --cancel
```

The journal stores the exchange and environment, and Hyperliquid journals also store the account address. If no exchange order ID was saved, recovery searches the open orders for the saved client order ID. If it cannot find that order, check the test account's order history yourself. Use the same test account credentials that created the journal.

## Test KuCoin, Kraken, HTX and Coinbase alternatives {#alternatives}

Run a local order simulation on any or all of the 10 exchanges:

```sh
node crypto-testnet-api.mts simulate
node crypto-testnet-api.mts simulate --exchange htx,kraken,kucoin --asset ETH
```

`simulate` prepares an order from current market data and returns a local sequence of prepared, open and cancelled states. It sends no order and does not reproduce exchange matching. For a saved paper trading account, see the [crypto paper trading API](/guides/crypto-paper-trading-api).

KuCoin and Kraken can validate a signed order request on production without putting the order on the market:

```sh
# Show the validation request locally
node crypto-testnet-api.mts validate --exchange kraken

# Send only the validation request
node --env-file=.env crypto-testnet-api.mts validate --exchange kraken --submit
node --env-file=.env crypto-testnet-api.mts validate --exchange kucoin --submit
```

Kraken receives `validate: true`; KuCoin receives a request through `submitHFOrderTest()`. These requests need credentials permitted to validate orders on the production account.

Coinbase Advanced Trade also has a static sandbox. Read its predefined account response without credentials:

```sh
node crypto-testnet-api.mts coinbase-mock
```

The returned accounts are mock data. Coinbase Advanced Trade has no WebSocket sandbox.

## Compare crypto testnets from your TypeScript application {#import}

```ts
import { compareExchange } from './crypto-testnet-api.mts';

const hyperliquid = await compareExchange('hyperliquid', 'ETH');
console.log(hyperliquid.production, hyperliquid.test);

const binanceDemo = await compareExchange('binance', 'ETH', true);
console.log(binanceDemo.differenceBps, binanceDemo.changedRules);
```

## Crypto testnet API questions {#faq}

### Which crypto exchanges have testnet APIs?

This program connects to Testnet on Hyperliquid, Binance, Bybit and Gate.io, demo trading on OKX and Bitget, and the Coinbase Exchange sandbox. Binance and Bybit also offer separate demo environments. The Siebly SDKs have no test trading environment for KuCoin or HTX, and Kraken Spot has no public testnet.

### Can I use production API keys on a crypto testnet?

Create separate keys for each test or demo environment. The program reads test credentials from variables beginning with `TEST_` and alternate Binance and Bybit demo credentials from variables beginning with `DEMO_`. It never falls back to production credentials.

### Is crypto demo trading the same as local paper trading?

Exchange testnets and demo services receive orders through the exchange API and manage virtual account funds. Local paper trading simulates order states within your application. Coinbase's Advanced Trade static sandbox returns fixed sample responses.

### Why does a testnet price differ from the live crypto price?

Most testnets have separate order books, so test prices and spreads can differ from production prices and some levels can be empty. Bybit demo trading uses production public market data.

### Can this program send a real order?

Its `cycle` and `recover` commands send orders or cancellations only to test, demo or sandbox environments. The optional `validate --submit` command sends an authenticated validation request to KuCoin or Kraken production, which does not place the order on the market.

## Complete crypto testnet API program {#complete-program}

<<< @/../examples/crypto-testnet-api.ts

## Testing guides for each exchange {#exchange-guides}

- [Hyperliquid Testnet](/guides/testing-environments)
- [Binance Testnet and demo trading](https://docs.siebly.com/binance/guides/testing-environments.html)
- [Bybit Testnet and demo trading](https://docs.siebly.com/bybit/guides/testing-environments.html)
- [OKX Demo Trading](https://docs.siebly.com/okx/guides/testing-environments.html)
- [Bitget Demo trading](https://docs.siebly.com/bitget/guides/testing-environments.html)
- [KuCoin testing environments](https://docs.siebly.com/kucoin/guides/testing-environments.html)
- [Gate.io TestNet](https://docs.siebly.com/gateio/guides/testing-environments.html)
- [Coinbase Sandboxes](https://docs.siebly.com/coinbase/guides/testing-environments.html)
- [Kraken testing without orders](https://docs.siebly.com/kraken/guides/testing-environments.html)
- [HTX integration testing without orders](https://docs.siebly.com/htx/guides/testing-environments.html)

## Related crypto testing and trading guides {#related}

- [Crypto trading API](/guides/crypto-trading-api): place, check and cancel orders on 10 exchanges.
- [Hyperliquid API testing and mocking](/guides/hyperliquid-api-testing): test application code with mocked responses.
- [Crypto paper trading API](https://docs.siebly.com/hyperliquid/guides/crypto-paper-trading-api.html): save simulated orders across exchanges.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
- [Siebly](https://siebly.io/): explore the TypeScript SDKs.
