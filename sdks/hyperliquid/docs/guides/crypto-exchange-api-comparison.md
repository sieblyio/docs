---
title: "Crypto exchange API comparison: 10 exchanges in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Compare crypto exchange APIs for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Review authentication and test environments, then measure live spreads, liquidity and API response times in TypeScript."
---

# Crypto exchange API comparison: 10 exchanges in TypeScript

Compare crypto exchange APIs across ten exchanges using the open-source [Siebly SDKs](https://siebly.io/). The table below lists the credentials, market identifiers and testing support for each integration. The [complete program](#complete-program) adds live measurements of spreads, order book depth, estimated execution and REST response times.

## Compare crypto exchange API authentication and testing {#integration}

| Exchange and TypeScript SDK | BTC market used here | Credentials for trading | Testing support in the SDK |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/guides/authentication.html) | `BTC`, perpetual | Approved API wallet | [Testnet](https://docs.siebly.com/hyperliquid/guides/testing-environments.html) |
| [Binance](https://docs.siebly.com/binance/guides/authentication.html) | `BTCUSDT`, Spot | API key and secret | [Spot Testnet and demo trading](https://docs.siebly.com/binance/guides/testing-environments.html) |
| [Bybit](https://docs.siebly.com/bybit/guides/authentication.html) | `BTCUSDT`, Spot | API key and secret | [Testnet and demo trading](https://docs.siebly.com/bybit/guides/testing-environments.html) |
| [OKX](https://docs.siebly.com/okx/guides/authentication.html) | `BTC-USDT`, Spot | API key, secret and passphrase | [Demo trading](https://docs.siebly.com/okx/guides/testing-environments.html) |
| [Bitget](https://docs.siebly.com/bitget/guides/authentication.html) | `BTCUSDT`, Spot | API key, secret and passphrase | [Demo trading](https://docs.siebly.com/bitget/guides/testing-environments.html) |
| [KuCoin](https://docs.siebly.com/kucoin/guides/authentication.html) | `BTC-USDT`, Spot | API key, secret and passphrase | [Test-order validation](https://docs.siebly.com/kucoin/guides/testing-environments.html) |
| [Gate.io](https://docs.siebly.com/gateio/guides/authentication.html) | `BTC_USDT`, Spot | API key and secret | [TestNet](https://docs.siebly.com/gateio/guides/testing-environments.html) |
| [Coinbase](https://docs.siebly.com/coinbase/guides/authentication.html) | `BTC-USD`, Spot | CDP API key name and private key | [Static Advanced Trade REST sandbox](https://docs.siebly.com/coinbase/guides/testing-environments.html) |
| [Kraken](https://docs.siebly.com/kraken/guides/authentication.html) | `XBTUSD`, Spot | API key and secret | [Spot order validation](https://docs.siebly.com/kraken/guides/testing-environments.html) |
| [HTX](https://docs.siebly.com/htx/guides/authentication.html) | `btcusdt`, Spot | API key and secret | [Local fixtures and read-only requests](https://docs.siebly.com/htx/guides/testing-environments.html) |

All ten exchanges provide the public order books used by the comparison program without credentials. Hyperliquid also exposes account data for a public wallet address. Coinbase Advanced Trade's sandbox returns predefined responses without matching orders.

## Install the SDKs and list the exchange APIs {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-exchange-api-comparison.mts`. The catalogue command makes no network requests:

```sh
node crypto-exchange-api-comparison.mts catalogue
node crypto-exchange-api-comparison.mts catalogue --format csv --out exports/exchanges.csv
```

## Compare live crypto exchange prices and liquidity {#compare}

```sh
node crypto-exchange-api-comparison.mts compare --assets BTC,ETH
node crypto-exchange-api-comparison.mts compare --assets BTC --quote USDT --sort depth
node crypto-exchange-api-comparison.mts compare --assets BTC,ETH --hyperliquid-spot --notional 10000 --sort buy
node crypto-exchange-api-comparison.mts compare --assets BTC --maxSpread 2 --format csv --out exports/comparison.csv
```

The program requests order books from all ten exchanges concurrently. Requests for different assets on the same exchange run sequentially. It retains up to 20 levels per side, the maximum returned by the standard Hyperliquid order book request. Use `--depth` from 5 to 20 to change that limit.

By default, Hyperliquid data comes from its USDC perpetual market. Add `--hyperliquid-spot` to compare Spot markets on every exchange. In that mode, BTC, ETH and SOL map to Unit's `UBTC`, `UETH` and `USOL` tokens paired with USDC. Other assets use the same asset name paired with USDC. If the pair does not exist, the program reports an error for that Hyperliquid asset and continues with the other markets.

| Measurement | Calculation |
| --- | --- |
| `spreadBps` | Difference between best ask and best bid, divided by their midpoint, in basis points |
| `deviationFromMedianBps` | Difference from the median midpoint of exchanges with the same asset, quote currency, market type and environment |
| `depthNotional` | Sum of price multiplied by size across the retained bid and ask levels |
| `buyCostBps` | Estimated average buy price relative to that exchange's midpoint |
| `fullBuy`, `fullSell` | Whether the retained levels contain enough quantity for the estimated order |
| `latencyMs` | Time taken by the SDK request, including any retries made during that request |

The buy estimate spends the amount in `--notional`, expressed in each market's own quote currency. The sell estimate uses the base quantity obtained by dividing that amount by the market's midpoint. The default is 1,000. These estimates describe the current book and do not submit orders.

The program does not convert between USD, USDT and USDC. A deviation is `null` when there is only one matching market in the group. Use `--quote USD`, `--quote USDT` or `--quote USDC` to select a common quote currency, or `--exchanges hyperliquid,binance,kraken` to choose exchanges.

Sort with `spread` (default), `latency`, `depth`, `buy` or `exchange`. Rows remain grouped by asset. `--maxSpread` filters displayed rows by their spread in basis points.

## Measure crypto exchange API response times and failures {#benchmark}

```sh
node crypto-exchange-api-comparison.mts benchmark --assets BTC --count 5 --interval 10
node crypto-exchange-api-comparison.mts record --assets BTC,ETH --count 30 --interval 60 --out exports/comparison.jsonl
node crypto-exchange-api-comparison.mts analyse --input exports/comparison.jsonl --sort markets
```

`benchmark` runs three rounds by default, with a maximum of 20. It reports successful and failed requests, median and 95th-percentile response times for successful requests, and the last error for each exchange. The first request to an exchange may include connection setup; subsequent requests reuse the same client. Run the benchmark from the server where you intend to deploy your application.

`record` saves up to 1,000 rounds as JSON Lines. `benchmark` also saves each round when given `--out`. The minimum interval between rounds is two seconds. Existing files are not overwritten. Ctrl+C stops the run and retains completed rounds.

`analyse` summarises one or more recordings. Add `--sort markets` to show each exchange and asset separately. It rejects recordings with different depth, notional or market settings.

If one exchange fails, the other results remain available. A request times out after 12 seconds by default; change this with `--timeout`. When the program detects HTTP 403, 418, 429 or 451, it stops sending further requests to that exchange during the current process. Add `--strict` to return a nonzero exit code if any request fails.

Some locations cannot access Binance's mainnet API. `--binance-testnet` switches only Binance to its Spot Testnet and labels those rows `testnet`. Testnet prices are excluded from mainnet median calculations.

## Open a live exchange comparison dashboard {#serve}

```sh
node crypto-exchange-api-comparison.mts serve --assets BTC,ETH --interval 30 --port 8797
```

Open `http://127.0.0.1:8797` and select an asset to filter the comparison. The server refreshes every 30 seconds in this example, with a minimum of 15 seconds. It keeps the latest 120 rounds for availability statistics. Add `--out exports/dashboard.jsonl` to save every round, or `--seconds 300` to stop after five minutes.

Use `/api/snapshot` for JSON and `/api/comparison.csv` to download the current market rows. The server listens only on localhost. Press Ctrl+C to stop it.

## Frequently asked questions {#faq}

### Which crypto exchange API should I use?

Choose exchanges that list the markets and products your application needs and that support its authentication and testing requirements. Then compare live spreads, depth and response times from your deployment location. Use the same quote currency and market type when comparing prices.

### Which crypto exchange API requests work without an API key?

Public order book requests work without an API key on all ten exchanges listed here. Each exchange applies its own rate limits to these requests.

### Do I need separate API keys for each crypto exchange?

Yes. Create credentials separately for each centralised exchange in this comparison. Hyperliquid uses an approved API wallet. Keep credentials on your server, restrict API keys with strict IP whitelists where supported, and grant only the minimum permissions required. Disable withdrawals unless the application needs them.

### Can one TypeScript application connect to all ten exchanges?

Yes. Install the SDK for each exchange and convert its responses into the common fields your application uses. Each Siebly SDK retains the exchange's own method names and typed responses.

## Complete crypto exchange API comparison program {#complete-program}

<<< @/../examples/crypto-exchange-api-comparison.ts

## Related crypto exchange API guides {#next-steps}

- [Get started with crypto exchange APIs in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Crypto futures API for 10 exchanges](/guides/crypto-futures-api)
- [Crypto WebSocket API for 10 exchanges](/guides/crypto-websocket-api)
- [Crypto portfolio API](/guides/crypto-portfolio-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Binance SDK overview](https://siebly.io/sdk/binance/javascript)
- [Siebly crypto exchange SDKs](https://siebly.com/)
