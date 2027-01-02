---
title: "Crypto PnL API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto PnL API in TypeScript and Node.js. Calculate realised and unrealised profit and loss for long and short positions on Hyperliquid, Binance and eight other exchanges, with CSV exports and price scenarios."
faq:
  - q: "What is a crypto PnL API?"
    a: "A crypto PnL API calculates the profit and loss of cryptocurrency positions. This guide builds one with the Siebly TypeScript SDKs, combining your position records with current perpetual futures mark prices from Hyperliquid and nine other exchanges."
  - q: "What is the difference between realised and unrealised crypto PnL?"
    a: "Realised PnL comes from the quantity already closed, using the entry and exit prices. Unrealised PnL values the remaining open quantity at the current mark price and changes as that price changes."
  - q: "Do I need API keys to calculate crypto PnL?"
    a: "No. The cross-exchange calculation uses public mark prices and the positions you supply. The Hyperliquid account endpoint reads a public account address and does not require a private key."
  - q: "How is PnL calculated for a short position?"
    a: "For a short position, PnL is the entry price minus the current or exit price, multiplied by the quantity. For a long position, PnL is the current or exit price minus the entry price, multiplied by the quantity."
  - q: "Does leverage change the calculated PnL?"
    a: "For the same quantity and prices, leverage does not change the price difference in the quote currency. It changes the initial margin used in the report, and therefore the return on margin."
  - q: "Can the API combine PnL from different exchanges?"
    a: "Yes. It returns totals by exchange and by quote currency. USD, USDC and USDT remain separate so that the report does not assume they have identical values."
---

# Crypto PnL API in TypeScript for 10 Exchanges {#crypto-pnl-api}

Use this **crypto PnL API** to calculate the profit and loss of perpetual futures positions across ten cryptocurrency exchanges. Built with the [Siebly](https://siebly.io/) SDKs, the TypeScript program reads your JSON or CSV position records, retrieves current mark prices, and calculates realised and unrealised PnL. It includes funding payments and trading costs that you provide, calculates price scenarios, and runs as a local REST API.

## Crypto PnL APIs for 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `exchanges` | Quote | Example Bitcoin perpetual | Exchange guide |
| --- | --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | USDC | `BTC` | [Hyperliquid PnL API](/guides/hyperliquid-pnl-api) |
| Binance | `binance` | `binance` | USDT | `BTCUSDT` | [Binance positions API](https://docs.siebly.com/binance/guides/binance-positions-api.html) |
| Bybit | `bybit-api` | `bybit` | USDT | `BTCUSDT` | [Bybit positions API](https://docs.siebly.com/bybit/guides/bybit-positions-api.html) |
| OKX | `okx-api` | `okx` | USDT | `BTC-USDT-SWAP` | [OKX positions API](https://docs.siebly.com/okx/guides/okx-positions-api.html) |
| Bitget | `bitget-api` | `bitget` | USDT | `BTCUSDT` | [Bitget positions API](https://docs.siebly.com/bitget/guides/bitget-positions-api.html) |
| KuCoin | `kucoin-api` | `kucoin` | USDT | `XBTUSDTM` | [KuCoin positions API](https://docs.siebly.com/kucoin/guides/kucoin-positions-api.html) |
| Gate.io | `gateio-api` | `gateio` | USDT | `BTC_USDT` | [Gate.io positions API](https://docs.siebly.com/gateio/guides/gateio-positions-api.html) |
| Coinbase | `coinbase-api` | `coinbase` | USDC | `BTC_USDC-PERPETUAL` | [Coinbase positions API](https://docs.siebly.com/coinbase/guides/coinbase-positions-api.html) |
| Kraken | `@siebly/kraken-api` | `kraken` | USD | `PF_XBTUSD` | [Kraken positions API](https://docs.siebly.com/kraken/guides/kraken-positions-api.html) |
| HTX | `@siebly/htx-api` | `htx` | USDT | `BTC-USDT` | [HTX positions API](https://docs.siebly.com/htx/guides/htx-positions-api.html) |

The program supports the linear perpetual markets selected for each exchange. Inverse contracts are not included. Every quantity is expressed in the underlying coin: if an exchange records your position as a number of contracts, convert it to coins before entering the quantity. See [crypto futures contract sizes](/guides/crypto-futures-api#contract-sizes).

## Install and run the crypto PnL API {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-pnl
cd crypto-pnl
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-pnl-api.mts` and run it:

```sh
node crypto-pnl-api.mts --demo
```

The default demonstration creates one hypothetical BTC long position on each of the ten exchanges. Each position starts at that exchange's current mark price with an initial value of 1,000 units of its quote currency. Its initial PnL is therefore zero, while the scenarios show how the value changes if the price moves.

Calculate a specific long or short position:

```sh
node crypto-pnl-api.mts --demo --exchanges hyperliquid,binance,bybit,okx,coinbase --asset BTC --side short --entryPrice 48000 --quantity 0.1 --leverage 2
```

When you omit `--entryPrice`, the entry price is the current mark price. When you omit `--quantity` and `--entryPrice`, the quantity corresponds to 1,000 units of the quote currency. When you provide an entry price and omit the quantity, the quantity is 0.1 coins.

## Import crypto positions from JSON or CSV {#import}

Save several positions in `positions.json`:

```json
[
  {
    "id": "hl-btc",
    "exchange": "hyperliquid",
    "asset": "BTC",
    "side": "long",
    "quantity": 0.2,
    "entryPrice": 48000,
    "closedQuantity": 0.05,
    "exitPrice": 49000,
    "leverage": 2,
    "fundingPaid": 3,
    "tradingCosts": 1
  },
  {
    "id": "binance-eth",
    "exchange": "binance",
    "asset": "ETH",
    "side": "short",
    "quantity": 1,
    "entryPrice": 3000
  }
]
```

The same records can be stored in an unquoted CSV file:

```csv
id,exchange,asset,side,quantity,entryPrice,closedQuantity,exitPrice,leverage,fundingPaid,tradingCosts
hl-btc,hyperliquid,BTC,long,0.2,48000,0.05,49000,2,3,1
binance-eth,binance,ETH,short,1,3000,,,1,0,0
```

Run either file and export the result:

```sh
node crypto-pnl-api.mts --file positions.json
node crypto-pnl-api.mts --file positions.csv --format csv --out pnl.csv
```

| Field | Meaning |
| --- | --- |
| `id` | Optional unique identifier for the position |
| `exchange` | One of the ten exchange values in the table above |
| `asset` | Base asset, such as `BTC` or `ETH` |
| `side` | `long` or `short` |
| `quantity` | Original quantity, including any quantity already closed, in the underlying coin |
| `entryPrice` | Average entry price |
| `closedQuantity` | Optional closed quantity, default 0 |
| `exitPrice` | Average exit price of the closed quantity; required when `closedQuantity` is greater than zero |
| `leverage` | Optional leverage used to calculate initial margin, default 1 |
| `fundingPaid` | Optional net funding paid for the whole position, in the quote currency; use a negative value for funding received |
| `tradingCosts` | Optional recorded trading costs for the whole position, in the quote currency |

A report accepts up to 100 positions and up to ten distinct assets per exchange. Each exchange is queried once for its selected assets. To read positions directly from authenticated exchange accounts, see the [crypto positions API](/guides/crypto-positions-api). If you configure API keys for that guide or another application, use strict IP whitelists where supported and grant the minimum permissions required.

## How crypto profit and loss is calculated {#calculation}

For a long position, the price difference is the closing or current price minus the entry price. For a short position, it is the entry price minus the closing or current price.

- `realisedPnl`: price difference between the entry price and the average exit price, multiplied by the closed quantity.
- `unrealisedPnl`: price difference between the entry price and the current mark price, multiplied by the open quantity.
- `grossPnl`: realised PnL plus unrealised PnL.
- `netPnl`: gross PnL minus `fundingPaid` and `tradingCosts`.
- `initialMargin`: original quantity multiplied by the entry price, divided by leverage.
- `returnPercent` and `returnOnMarginPercent`: net PnL divided by the original position value and by the initial margin, respectively, expressed as percentages.

Funding and trading costs are deducted once from the total, rather than allocated between closed and open quantities. The exchange does not automatically supply these amounts; enter them yourself. The report is a calculation from your records and does not reproduce every exchange's accounting, liquidation or settlement rules.

The JSON report groups totals in `byQuote` and `byExchange`. USD, USDC and USDT are kept separate. If an exchange request fails or a market is unavailable, the affected positions have a null net PnL, `complete` is `false`, and `failures` describes the problem. Totals include only positions that could be priced, and the program never substitutes a price from another exchange. The command exits with code 2 when only some positions can be priced and code 1 when none can.

## Calculate crypto PnL under different prices {#scenarios}

```sh
node crypto-pnl-api.mts --file positions.json --scenarios=-20,-10,0,10,20
```

Scenarios apply percentage changes to the **current mark price** of each open position. Already closed quantities retain their realised PnL. Use the equals sign when a command-line option starts with a negative value. The default scenarios are -10%, -5%, 0%, 5% and 10%, and you can provide up to ten values.

## Read Hyperliquid account PnL {#hyperliquid}

Pass a public Hyperliquid account address to read that account's open perpetual positions:

```sh
node crypto-pnl-api.mts --user 0x0000000000000000000000000000000000000001
```

Replace the example address with the main account address you want to inspect. The program calls `getPerpAccountSummary()` from `@siebly/hyperliquid-api` and returns the account value, each open position, its leverage, the unrealised PnL calculated from the current mark price, the unrealised PnL and funding reported by Hyperliquid, and the total reported unrealised PnL. The two price requests are separate, so the calculated and reported values can differ slightly.

This account mode covers Hyperliquid's main perpetual DEX. For HIP-3 markets, historical fills and funding history, use the [Hyperliquid PnL API guide](/guides/hyperliquid-pnl-api).

Add `--testnet` to use Hyperliquid Testnet:

```sh
node crypto-pnl-api.mts --demo --testnet --asset ETH --side short
```

## Start the crypto PnL REST API {#api}

```sh
node crypto-pnl-api.mts --port 4200
```

In another terminal:

```sh
curl "http://127.0.0.1:4200/health"
curl "http://127.0.0.1:4200/pnl/example?exchanges=hyperliquid,binance&asset=BTC"
curl -X POST "http://127.0.0.1:4200/pnl" -H "Content-Type: application/json" --data-binary @positions.json
curl -X POST "http://127.0.0.1:4200/pnl?format=csv" -H "Content-Type: text/csv" --data-binary @positions.csv -o pnl.csv
curl "http://127.0.0.1:4200/pnl/hyperliquid?user=0x0000000000000000000000000000000000000001"
```

Call the API from JavaScript:

```js
const response = await fetch("http://127.0.0.1:4200/pnl?scenarios=-5,0,5", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify([
    {
      exchange: "hyperliquid",
      asset: "BTC",
      side: "long",
      quantity: 0.1,
      entryPrice: 48000,
    },
    {
      exchange: "okx",
      asset: "BTC",
      side: "short",
      quantity: 0.1,
      entryPrice: 48000,
    },
  ]),
});
if (!response.ok) throw new Error(await response.text());
const report = await response.json();

for (const position of report.positions) {
  console.log(position.exchange, position.quote, position.realisedPnl, position.unrealisedPnl, position.netPnl);
}
```

| HTTP status | Cause |
| --- | --- |
| 200 | At least one position was priced; check `complete` for partial reports |
| 400 | An invalid position, parameter or request body |
| 403 | A request from another origin or to an unexpected host |
| 404 | An unknown endpoint or method |
| 502 | No position could be priced, or an upstream request failed |

Partial reports return HTTP 200 because some results are available. The server listens only on localhost, does not save uploaded positions, and has no authentication.

## Frequently asked questions {#faq}

### What is a crypto PnL API?

A crypto PnL API calculates the profit and loss of cryptocurrency positions. This guide builds one with the Siebly TypeScript SDKs, combining your position records with current perpetual futures mark prices from Hyperliquid and nine other exchanges.

### What is the difference between realised and unrealised crypto PnL?

Realised PnL comes from the quantity already closed, using the entry and exit prices. Unrealised PnL values the remaining open quantity at the current mark price and changes as that price changes.

### Do I need API keys to calculate crypto PnL?

No. The cross-exchange calculation uses public mark prices and the positions you supply. The Hyperliquid account endpoint reads a public account address and does not require a private key.

### How is PnL calculated for a short position?

For a short position, PnL is the entry price minus the current or exit price, multiplied by the quantity. For a long position, PnL is the current or exit price minus the entry price, multiplied by the quantity.

### Does leverage change the calculated PnL?

For the same quantity and prices, leverage does not change the price difference in the quote currency. It changes the initial margin used in the report, and therefore the return on margin.

### Can the API combine PnL from different exchanges?

Yes. It returns totals by exchange and by quote currency. USD, USDC and USDT remain separate so that the report does not assume they have identical values.

## Complete crypto PnL API program {#complete-program}

<<< @/../examples/crypto-pnl-api.ts

## Related crypto PnL guides {#related}

- [Crypto positions API](/guides/crypto-positions-api): read open futures positions from ten exchanges.
- [Hyperliquid PnL API](/guides/hyperliquid-pnl-api): export Hyperliquid fills, funding and historical PnL.
- [Crypto trade history API](/guides/crypto-trade-history-api): export executed trades.
- [Crypto portfolio API](/guides/crypto-portfolio-api): read balances across ten exchanges.
- [Hyperliquid margin and leverage API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-margin-api.html): read leverage limits and margin requirements.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with the Hyperliquid JavaScript SDK.
