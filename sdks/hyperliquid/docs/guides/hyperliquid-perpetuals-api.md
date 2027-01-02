---
title: "Hyperliquid Perpetuals API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid perpetuals API with the @siebly/hyperliquid-api TypeScript SDK to list perpetual futures, read mark prices, funding and open interest, stream live data, inspect positions and prepare long, short and reduce-only orders."
---

# Hyperliquid Perpetuals API in TypeScript and Node.js {#hyperliquid-perpetuals-api}

The Hyperliquid API returns perpetual futures data through `RestClient.getPerpAssetContexts()` in [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api). Each market has a mark price, an oracle price, a funding rate and open interest. The [complete program](#complete-program) reads these fields for the main Hyperliquid exchange and for HIP-3 exchanges, and adds account queries, WebSocket streaming and limit orders. Market data and account reads need no private key.

## Install the Hyperliquid SDK and list perpetual markets {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-perpetuals-api.mts`, then run:

```sh
node hyperliquid-perpetuals-api.mts markets --sort volume --limit 20
node hyperliquid-perpetuals-api.mts markets --sort interest --search ETH
node hyperliquid-perpetuals-api.mts markets --dex xyz --limit 10
node hyperliquid-perpetuals-api.mts markets --dex '*' --format csv --out exports/perpetuals.csv
```

`--dex main` is the default. Pass a HIP-3 exchange name to read that exchange, or `--dex '*'` to read every perpetual exchange one after another. HIP-3 markets have prefixed names such as `xyz:AAPL`. Delisted markets are omitted unless you add `--include-delisted`. Sorting is descending and accepts `volume`, `interest`, `change` and `funding`.

`getPerpAssetContexts()` returns metadata and market contexts as two arrays. The program matches them by index.

| Output field | Calculation or source |
| --- | --- |
| `markPrice`, `oraclePrice` | `markPx` and `oraclePx` from the market context |
| `basisPercent` | Difference between mark and oracle prices, divided by the oracle price, as a percentage |
| `fundingRate` | Current hourly funding rate as a decimal; `0.0000125` is 0.00125% |
| `annualisedFundingPercent` | Current hourly rate multiplied by 8,760 hours. This assumes the current rate stays constant |
| `openInterest` | Outstanding open interest in units of the coin |
| `openInterestValue` | Open interest multiplied by the mark price |
| `sizeDecimals` | `szDecimals`, the number of decimal places allowed for order sizes |
| `maxLeverage`, `isolatedOnly` | Maximum leverage and whether the market permits cross margin |

HIP-3 exchanges can use different collateral tokens, so the listing retains `collateral` for each market. Compare values only between markets with the same collateral.

## Read perpetual order books, margin tiers and funding {#snapshot}

```sh
node hyperliquid-perpetuals-api.mts snapshot --coin BTC
node hyperliquid-perpetuals-api.mts funding --coin ETH --hours 720 --format csv --out exports/eth-funding.csv
node hyperliquid-perpetuals-api.mts candles --coin HYPE --interval 15m --hours 24
```

`snapshot` adds the order book spread in basis points, cumulative bid and ask depth, recent trades and margin tiers. For the main exchange, it also lists the predicted funding rates returned by the Hyperliquid API. Those predictions use different intervals per venue; the program divides each rate by its interval when the interval is known.

The funding history endpoint returns up to 500 entries per request. `funding` requests further pages until the requested period is covered. Positive funding means long positions pay short positions. The cumulative value is a sum of rates, useful for comparing periods; an actual funding payment depends on the position size and price at each payment.

## Read long and short positions for a Hyperliquid account {#account}

Set the main account address in `.env`:

```sh
HYPERLIQUID_ACCOUNT_ADDRESS=0xYourMainAccountAddress
```

```sh
node --env-file=.env hyperliquid-perpetuals-api.mts account --dex '*'
```

For each selected exchange, the program calls `getPerpAccountSummary()` and `getFrontendOpenOrders()`. A positive `szi` is a long position and a negative one is a short position. Each position includes its entry price, liquidation price, margin mode, leverage and unrealised PnL. To change leverage or isolated margin, see the [Hyperliquid margin and leverage API](/guides/hyperliquid-margin-api).

## Place and cancel perpetual limit orders {#orders}

Buying a perpetual contract opens or increases a long position; selling opens or increases a short position, unless the order reduces an existing position. Add `--testnet` to use Hyperliquid Testnet; otherwise the program connects to Mainnet. Without `--send`, it prints the prepared order and does not sign or send anything.

```sh
node hyperliquid-perpetuals-api.mts order --coin BTC --side buy --price 20000 --size 0.001 --testnet
node --env-file=.env hyperliquid-perpetuals-api.mts order --coin BTC --side sell --price 200000 --size 0.001 --reduce-only --testnet
```

Replace these prices with prices suitable for the current market. Orders are post-only, so Hyperliquid rejects an order that would immediately match an existing order. Size is rounded down to `szDecimals`. Perpetual prices allow at most five significant figures and `6 - szDecimals` decimal places, with integer prices always allowed. The program rounds buy prices down and sell prices up.

`--reduce-only` sends an order that can only reduce a position. When `HYPERLIQUID_ACCOUNT_ADDRESS` is set, the program checks that the side and size fit the current position. To send a prepared order with `--send`, set `HYPERLIQUID_API_WALLET_KEY` to an approved API wallet. Use a dedicated API wallet with an expiry and only the permissions it needs. Keep its key on your server, restrict access with strict IP whitelists wherever supported, and never expose the key in browser code. Grant any other exchange API keys minimum permissions.

```sh
node --env-file=.env hyperliquid-perpetuals-api.mts cancel --coin BTC --order-id 123456 --testnet --send
```

Before sending, the program prints a client order ID. If a request times out, look up that ID as described in the [Hyperliquid orders guide](/guides/orders) before submitting another order.

## Stream a perpetual market or open the dashboard {#stream}

```sh
node hyperliquid-perpetuals-api.mts stream --coin BTC --interval 1m --seconds 60
node hyperliquid-perpetuals-api.mts serve --coin ETH --port 8787
```

`stream` prints one JSON object per line for order books, trades, candles and `activeAssetCtx` updates. The dashboard at `http://127.0.0.1:8787` shows live mark and oracle prices, funding, open interest and depth. Its latest values are also available at `http://127.0.0.1:8787/api/snapshot`. The server listens on localhost and exposes no order endpoints.

## Frequently asked questions {#faq}

### Is there a Hyperliquid perps API without an API key?

Yes. Public market data and perpetual positions for a given account address can be read without signing. Placing and cancelling orders requires a signature.

### What is the difference between Hyperliquid perpetual and Spot APIs?

Perpetual contracts have funding payments and allow long and short positions with margin. Spot markets exchange tokens held in a Spot balance and use different size and price rules. See the [Hyperliquid Spot API guide](/guides/hyperliquid-spot-api) for token markets.

### How many Hyperliquid perpetual funding records can I download?

The program accepts up to 8,760 hours in `--hours`. Requests remain subject to the [Hyperliquid rate limits](/guides/rate-limits).

## Complete Hyperliquid perpetuals API program {#complete-program}

<<< @/../examples/hyperliquid-perpetuals-api.ts

## Related Hyperliquid perpetual guides {#next-steps}

- [Use the Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs)
- [Trade HIP-3 perpetual markets](/guides/hyperliquid-hip3-api)
- [Compare crypto futures data from 10 exchanges](/guides/crypto-futures-api)
- [Hyperliquid SDK overview](https://siebly.io/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.com/)
- [Type Hyperliquid perpetual requests and positions with the Hyperliquid TypeScript SDK](/faq/is-there-a-hyperliquid-typescript-sdk)

## Hyperliquid Trading Pairs API guide {#hyperliquid-pairs-api}

To list trading pairs, calculate their precision and track listings, see the [Hyperliquid Trading Pairs API guide](/guides/hyperliquid-pairs-api).
