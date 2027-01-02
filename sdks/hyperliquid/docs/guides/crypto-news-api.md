---
title: "Crypto News API in TypeScript: exchange announcements, market events and RSS"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto news API in TypeScript and Node.js. Collect exchange announcements about listings, delistings and maintenance, detect price and volume changes on 10 exchanges, and publish a JSON API or RSS feed."
faq:
  - q: "Is there a free crypto news API without an API key?"
    a: "This program reads public exchange announcements and public candles without an API key. Each exchange applies its own rate limits."
  - q: "Does this crypto news API include articles from news websites?"
    a: "It collects announcements published by exchanges and generates events from completed hourly candles. It does not collect articles from news websites."
  - q: "How do I create a crypto news RSS feed?"
    a: "Run node crypto-news-api.mts rss --out crypto-news.xml, or start the local server and open /rss.xml."
  - q: "How can I receive only new crypto announcements?"
    a: "Use the watch command. It saves the IDs it has already seen to a local file and prints only new items on subsequent polls."
---

# Crypto News API in TypeScript and Node.js {#crypto-news-api}

Use the [Siebly SDKs](https://siebly.io/) to build a crypto news feed from exchange announcements and hourly market data. The program labels announcements about listings, delistings, maintenance, deposits and withdrawals, and adds events when prices or trading volume change on 10 exchanges.

## Install the crypto news API SDKs {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir crypto-news-api
cd crypto-news-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-news-api.mts` and run it:

```sh
node crypto-news-api.mts list --out crypto-news.json
```

The output combines items from the previous 24 hours, newest first. Each item has a stable `id`, an exchange, a category, a publication time and a list of matching assets. Use `kind` to distinguish `exchange-announcement` from `market-event`.

## Crypto news sources for 10 exchanges {#exchanges}

| Exchange | SDK | Market data | Announcements |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | USDC perpetuals | Market events |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | USDT Spot | Market events |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | USDT Spot | Market events |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | USDT Spot | `getAnnouncements()` |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | USDT Spot | `getAnnouncements()` on `RestClientV2` |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | USDT Spot | `getAnnouncements()` on `SpotClient` |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | USDT Spot | Market events |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | USD Spot | `getAnnouncements()` on `CBAdvancedTradeGlobalClient` |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | USD Spot | Market events |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | USDT perpetuals | Market events |

All exchanges in the table contribute market events. Only OKX, Bitget, KuCoin and Coinbase Advanced Trade Global contribute published announcements in this program. It reads the latest page from each of those four sources: 10 Bitget announcements, up to 20 KuCoin announcements, up to 20 Coinbase announcements and one OKX page. Older announcements within the requested time range may therefore be absent.

Coinbase announcements contain HTML. The program removes the markup and keeps up to 600 characters of text. Coinbase does not return a link in these responses, so `url` is `null`.

## Filter crypto announcements by coin and category {#filter}

```sh
node crypto-news-api.mts list --source announcements --hours 72
node crypto-news-api.mts list --source announcements --hours 72 --category delisting
node crypto-news-api.mts list --assets BTC,ETH --hours 12
node crypto-news-api.mts list --query maintenance --hours 72 --source announcements
```

| Option | Behaviour |
| --- | --- |
| `--exchanges` | Comma-separated exchange names from the table; defaults to all 10 |
| `--assets` | Between 1 and 8 coins; keeps only announcements and market events matching those coins |
| `--hours` | Look-back period from 1 to 72 hours; defaults to 24 |
| `--category` | `listing`, `delisting`, `maintenance`, `transfers`, `announcement`, `price` or `volume` |
| `--query` | Case-insensitive text search across titles and descriptions |
| `--source` | `all`, `announcements` or `market`; defaults to `all` |
| `--min-change` | Minimum absolute hourly price change in percent; defaults to 1.5 |
| `--volume-ratio` | Minimum volume relative to the recent median; defaults to 5 |

Without `--assets`, the program reads market data for BTC, ETH and SOL and includes all announcements, even those that mention none of those coins.

Categories are assigned by matching words in each announcement's title and source category. Delisting matches take priority, followed by deposits and withdrawals, maintenance and listings. Other announcements use `announcement`. The program recognises both tickers and names for common coins, such as BTC and Bitcoin. Short tickers are matched as whole uppercase words.

## Detect crypto price and volume events {#market-events}

```sh
node crypto-news-api.mts list --source market --exchanges hyperliquid,binance,coinbase --assets BTC --min-change 1 --volume-ratio 3
```

The program uses completed hourly candles aligned to UTC and excludes the current unfinished hour.

- A `price` event occurs when the percentage change between a candle's opening and closing prices reaches `--min-change` in either direction.
- A `volume` event occurs when a candle's volume is at least `--volume-ratio` times the median volume of the previous 12 hours. The program skips this calculation if any of those 12 candles is missing or their median is zero.

Both events can occur in the same hour. The event time is the close of the candle. Volume is compared only within the same exchange and market. These events describe price and volume changes; they do not establish what caused them.

## Create a crypto market digest {#digest}

```sh
node crypto-news-api.mts digest --hours 24 --out digest.json
```

`digest` returns the number of matching items in each category, the matching exchange announcements and a market summary for every selected exchange and coin. Each summary contains the opening and closing prices, percentage change, high, low and quote currency.

If candles are missing, the corresponding summary has `complete: false` and a `missingCandles` count. Its prices then refer to the first and last available candles.

## Publish crypto news as RSS {#rss}

```sh
node crypto-news-api.mts rss --out crypto-news.xml
node crypto-news-api.mts rss --source announcements --hours 72 --out announcements.xml
```

Each RSS 2.0 item uses the same identifier as the JSON item in its `guid`, so feed readers can recognise previously published items. Titles and descriptions are escaped for XML.

## Watch for new crypto announcements and market events {#watch}

```sh
node crypto-news-api.mts watch --state crypto-news-state.json --interval 300 --polls 12
```

The first poll saves existing IDs and prints none of the existing items. Later polls print each new item as a JSON line. With the defaults, the command polls every five minutes and stops after 12 polls. Run it again with the same state file to continue from the saved IDs.

Use a separate state file for each set of filters. Changing filters with an existing file can cause previously excluded items to appear as new. The command creates a lock file to prevent two processes from updating the same state file. If the process is forcibly stopped, remove the remaining `.lock` file before restarting. The state file retains the most recent 20,000 identifiers.

## Serve the crypto news API locally {#serve}

```sh
node crypto-news-api.mts serve --port 8080
```

| Endpoint | Response |
| --- | --- |
| `/api/news?hours=24` | Combined announcements and market events as JSON |
| `/api/news?assets=BTC&category=price` | Filtered news as JSON |
| `/api/digest?exchanges=hyperliquid,binance` | Counts, announcements and market summaries |
| `/rss.xml?source=announcements&hours=72` | RSS feed |

The server accepts the same filters as the CLI. Responses are cached for 60 seconds unless a source request failed. The `X-Complete` response header is `false` when a source request failed. Invalid input returns HTTP 400, unknown endpoints return HTTP 404 and methods other than GET return HTTP 405.

The server listens only on `127.0.0.1`. Add authentication and rate limits before allowing other machines to connect.

## Import crypto news into a TypeScript application {#import}

```ts
import { cryptoNews, toRss } from './crypto-news-api.mts';

const feed = await cryptoNews({
  exchanges: ['hyperliquid', 'okx', 'bitget', 'kucoin'],
  assets: ['BTC', 'ETH'],
  hours: 24,
});

for (const item of feed.items) {
  console.log(item.publishedAt, item.exchange, item.category, item.title);
}
console.log(toRss(feed));
if (feed.errors.length) console.error(feed.errors);
```

To exclude announcements that do not mention the selected assets, add `filterAssets: true` to the options.

## Handle failed crypto news requests {#errors}

If an exchange request fails, the program adds an entry to `errors` with the exchange, source and error message. The other exchanges continue to return data, and a CLI command that encountered an error exits with code 1. This program uses Mainnet public data. If you extend it to read private accounts or place orders, use strict IP whitelists where the exchange supports them and grant API keys only the minimum permissions required.

## Crypto news API questions {#faq}

### Is there a free crypto news API without an API key?

This program reads public exchange announcements and public candles without an API key. Each exchange applies its own rate limits.

### Does this crypto news API include articles from news websites?

It collects announcements published by exchanges and generates events from completed hourly candles. It does not collect articles from news websites.

### How do I create a crypto news RSS feed?

Run `node crypto-news-api.mts rss --out crypto-news.xml`, or start the local server and open `/rss.xml`.

### How can I receive only new crypto announcements?

Use the `watch` command. It saves the IDs it has already seen to a local file and prints only new items on subsequent polls.

## Complete crypto news API program {#complete-program}

<<< @/../examples/crypto-news-api.ts

## Related crypto news and market data guides {#related}

- [Crypto trading pairs API](/guides/crypto-trading-pairs-api): detect new listings and delistings across exchanges.
- [Crypto market sentiment API](/guides/crypto-market-sentiment-api): measure market sentiment from exchange data.
- [Crypto price alerts API](/guides/crypto-price-alerts-api): send alerts when prices cross a threshold.
- [Crypto WebSocket API](/guides/crypto-websocket-api): stream live prices from 10 exchanges.
- [Historical crypto data API](/guides/historical-crypto-data-api): download candles from 10 exchanges.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
