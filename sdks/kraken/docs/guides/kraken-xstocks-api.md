---
title: "Kraken xStocks API in TypeScript: Tokenised Stocks and ETFs"
titleTemplate: ":title | Siebly Docs"
description: "Use the Kraken xStocks API in TypeScript and Node.js with @siebly/kraken-api. List tokenised stocks and ETFs, get prices and candles, stream live data, value holdings and check limit orders."
faq:
  - q: "Does Kraken have an API for xStocks?"
    a: "Yes. Kraken's Spot API returns xStocks and other tokenised assets when you select the `tokenized_asset` asset class. With `@siebly/kraken-api`, call `SpotClient.getAssetPairs({ aclass_base: 'tokenized_asset' })` to list the markets."
  - q: "Can I get Kraken xStocks prices without an API key?"
    a: "Yes. Markets, tickers, order books, public trades and candles are public, as are the ticker and trade WebSocket channels. Balances, account orders and fills require API credentials."
  - q: "What is the difference between TSLAxUSD and TSLAx/USD?"
    a: "`TSLAxUSD` is a REST pair name. `TSLAx/USD` is the symbol used by Kraken's WebSocket v2 API. The complete program accepts both."
  - q: "Why do some Kraken tokenised stock markets say post_only?"
    a: "Kraken changes market availability for tokenised assets. A `post_only` market accepts orders that rest on the order book. A `cancel_only` market allows cancellations and rejects new orders."
  - q: "Can I test a Kraken xStocks order without placing it?"
    a: "Yes. The `order` command checks the price and quantity locally by default. Add `--validate` to have Kraken validate the order. Only `--confirm` sends an order to the market."
---

# Kraken xStocks API in TypeScript {#kraken-xstocks-api}

Kraken lists xStocks, which track stocks and ETFs, as tokenised assets in its Spot API. Set the asset class to `tokenized_asset` when requesting these markets with [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) from [Siebly](https://siebly.io/). The [complete program](#complete-program) is a Node.js command that also reads account holdings and checks limit orders.

xStocks provide exposure to the price of the underlying stock or ETF. According to [Kraken's xStocks FAQ](https://support.kraken.com/articles/xstocks-faq), holders do not receive shareholder voting rights or cash dividends.

## Install the Kraken SDK and get xStocks prices {#install}

Use Node.js 24 or later.

```sh
mkdir kraken-xstocks
cd kraken-xstocks
npm init -y
npm install @siebly/kraken-api
```

Save the following as `read-kraken-stocks.mts` and run `node read-kraken-stocks.mts`:

```typescript
import { SpotClient } from '@siebly/kraken-api';

const client = new SpotClient();
const pairs = await client.getAssetPairs({ aclass_base: 'tokenized_asset' });
if (pairs.error.length) throw new Error(pairs.error.join(', '));

for (const [id, pair] of Object.entries(pairs.result)) {
  if (pair.base === 'TSLAx' || pair.base === 'AAPLx') {
    const ticker = await client.getTicker({
      pair: id,
      asset_class: 'tokenized_asset',
    });
    if (ticker.error.length) throw new Error(ticker.error.join(', '));
    const quote = ticker.result[id];
    console.log(pair.wsname, pair.status, {
      bid: quote?.b[0],
      ask: quote?.a[0],
      last: quote?.c[0],
    });
  }
}
```

`getAssetPairs()` uses `aclass_base`; the ticker, order book, trade and candle methods use `asset_class`.

## List Kraken tokenised stock and ETF markets {#markets}

Save the [complete program](#complete-program) as `kraken-tokenised-stocks-api.mts`.

```sh
node kraken-tokenised-stocks-api.mts markets --group xstocks --limit 20
node kraken-tokenised-stocks-api.mts markets --search TSLA
node kraken-tokenised-stocks-api.mts markets --status online --sort turnover --limit 10
node kraken-tokenised-stocks-api.mts markets --limit 1000 --out exports/kraken-stocks.csv
```

Each market includes its status, minimum quantity, minimum order value, price tick size and quantity decimals. Kraken can return more than one tokenised market for a stock. For Tesla, `TSLAx/USD` and `TSLASPV/USD` are separate markets. The program labels assets ending in lowercase `x` as `xstocks` and those ending in `SPV` as `spv`.

When `--symbol` is a plain ticker such as `TSLA`, the program selects the xStocks market if one exists. Pass the full pair, such as `TSLASPV/USD`, to select another market.

With the default symbol sort, `markets` returns market definitions. `--sort turnover` and `--sort spread` fetch tickers for all matching markets and return quotes instead, which takes more requests.

## Get Kraken xStocks prices, order books and candles {#market-data}

```sh
node kraken-tokenised-stocks-api.mts quotes --symbol TSLA,AAPL,SPY
node kraken-tokenised-stocks-api.mts compare --symbol TSLA
node kraken-tokenised-stocks-api.mts book --symbol AAPL --limit 10
node kraken-tokenised-stocks-api.mts estimate --symbol AAPL --side buy --quantity 0.1
node kraken-tokenised-stocks-api.mts trades --symbol TSLA --limit 20
node kraken-tokenised-stocks-api.mts candles --symbol SPY --interval 1d --limit 30 --out exports/spy.csv
```

Quotes include the best bid and ask, the last trade price and the spread. `changeTodayPercent` compares the last price with Kraken's opening price for the current day. `turnover24h` estimates the value traded by multiplying 24-hour volume by the volume-weighted average price. The program requests tickers in batches of 25 pairs.

`compare` reads every market with the same ticker and quote currency. It reports the percentage difference between each market's midpoint and the xStocks midpoint.

`estimate` walks through up to 100 order book levels to calculate an average execution price. `unfilledQuantity` is the amount those levels could not fill.

Candle intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d` and `1w`. Kraken returns up to 720 recent candles. The program drops the final, unfinished candle and writes candle times in UTC.

Lists can be exported as CSV by passing `--format csv` or an `--out` filename ending in `.csv`. Other output is JSON.

## Stream Kraken xStocks prices and trades {#stream}

```sh
node kraken-tokenised-stocks-api.mts stream --symbol TSLA,AAPL --seconds 60
```

The stream subscribes to the public WebSocket v2 `ticker` and `trade` channels using each market's `wsname`, for example `TSLAx/USD`. It prints one JSON object per update and closes after the requested duration or when you press Ctrl+C.

## Read Kraken xStocks balances, orders and fills {#account}

Create a Kraken API key for monitoring with permissions to query funds, open orders, closed orders and trades. Enable only the permissions your application needs, and apply a strict IP whitelist. Leave withdrawals disabled. Load the credentials from your shell environment or a secret manager:

```sh
export KRAKEN_API_KEY='your-read-only-key'
export KRAKEN_API_SECRET='your-secret'
```

```sh
node kraken-tokenised-stocks-api.mts holdings
node kraken-tokenised-stocks-api.mts orders
node kraken-tokenised-stocks-api.mts orders --closed --pages 3
node kraken-tokenised-stocks-api.mts fills --symbol TSLA --out exports/tsla-fills.csv
```

`holdings` matches extended balances against Kraken's list of tokenised assets and values each holding at its current best bid. Available balance excludes amounts held for open orders. The account commands request rebased quantities with `rebase_multiplier: 'rebased'`. xStocks rebase when corporate actions such as dividends or stock splits change the token multiplier.

`orders` and `fills` read five pages by default. If more results remain, the command prints a message to increase `--pages`.

## Check and place a Kraken xStocks limit order {#orders}

```sh
node kraken-tokenised-stocks-api.mts order --symbol TSLA --side buy --price 100 --quantity 0.1 --post-only
node kraken-tokenised-stocks-api.mts order --symbol TSLA --side buy --price 100 --quantity 0.1 --post-only --validate
```

The first command previews the order locally. The second sends `validate: true` to Kraken, which checks the authenticated request without placing the order. Both check the market status, price tick, quantity precision and minimum order size.

To place the order on Kraken's live market, replace `--validate` with `--confirm`. Trading requires a separate key with order permissions, such as `modify-trades`, and `close-trades` for cancellations. Use a strict IP whitelist and the minimum permissions required for trading keys as well. The program sends unleveraged, good-till-cancelled limit orders with a client order ID. If a submission fails, check the open and closed orders for that ID before sending another request, because Kraken may already have received it.

```sh
node kraken-tokenised-stocks-api.mts cancel --id ORDER_ID
node kraken-tokenised-stocks-api.mts cancel --id ORDER_ID --confirm
```

`cancel` looks up the order among open tokenised stock orders, using either Kraken's order ID or your client order ID. It previews the cancellation unless you add `--confirm`.

## Serve Kraken xStocks data from a local REST API {#serve}

```sh
node kraken-tokenised-stocks-api.mts serve --port 8787
```

```sh
curl 'http://127.0.0.1:8787/markets?search=TSLA'
curl 'http://127.0.0.1:8787/quotes?symbol=TSLA,AAPL'
curl 'http://127.0.0.1:8787/candles?symbol=TSLA&interval=1h&limit=24'
```

Other routes are `/compare`, `/book` and `/trades`, each taking a `symbol` parameter. The server listens on `127.0.0.1` and exposes only public market data through GET and HEAD requests. It caches the market list for 60 seconds.

To use the same functions in your own application, import them from the complete program:

```typescript
import { SpotClient } from '@siebly/kraken-api';
import {
  findMarket,
  getCandles,
  listStocks,
} from './kraken-tokenised-stocks-api.mts';

const client = new SpotClient();
const markets = await listStocks(client);
const apple = findMarket(markets, 'AAPL');
console.log(await getCandles(client, apple, '1h', 24));
```

## Frequently asked questions {#faq}

### Does Kraken have an API for xStocks?

Yes. Kraken's Spot API returns xStocks and other tokenised assets when you select the `tokenized_asset` asset class. With `@siebly/kraken-api`, call `SpotClient.getAssetPairs({ aclass_base: 'tokenized_asset' })` to list the markets.

### Can I get Kraken xStocks prices without an API key?

Yes. Markets, tickers, order books, public trades and candles are public, as are the ticker and trade WebSocket channels. Balances, account orders and fills require API credentials.

### What is the difference between TSLAxUSD and TSLAx/USD?

`TSLAxUSD` is a REST pair name. `TSLAx/USD` is the symbol used by Kraken's WebSocket v2 API. The complete program accepts both.

### Why do some Kraken tokenised stock markets say post_only?

Kraken changes market availability for tokenised assets. A `post_only` market accepts orders that rest on the order book. A `cancel_only` market allows cancellations and rejects new orders.

### Can I test a Kraken xStocks order without placing it?

Yes. The `order` command checks the price and quantity locally by default. Add `--validate` to have Kraken validate the order. Only `--confirm` sends an order to the market.

## Complete Kraken xStocks API program {#complete-program}

<<< @/../examples/kraken-xstocks-api.ts

## Related Kraken guides {#related}

- [Kraken Spot API](/guides/kraken-spot-api)
- [Kraken account balance API](/guides/kraken-account-balance-api)
- [Create and secure a Kraken API key](/guides/api-key)
- [Hyperliquid stocks API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-stocks-api.html)
- [Kraken SDK overview on Siebly.com](https://siebly.com/sdk/kraken/)
- [Kraken TypeScript SDK tutorial on Siebly.io](https://siebly.io/sdk/kraken/javascript/tutorial)
