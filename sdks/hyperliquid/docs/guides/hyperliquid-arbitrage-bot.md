---
title: "Hyperliquid arbitrage bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid arbitrage bot with @siebly/hyperliquid-api. Compare Spot and perpetual order books, estimate funding, compare HIP-3 markets, paper trade and send paired orders."
faq:
  - q: "How do I build a Hyperliquid arbitrage bot?"
    a: "Read order books for a Hyperliquid Spot market and its corresponding perpetual market with @siebly/hyperliquid-api. Compare executable prices, trading costs and funding, then send the buy order followed by the opposite order for the quantity received. This program also supports pairs of perpetual markets, including HIP-3."
  - q: "Does a Hyperliquid arbitrage scanner need an API wallet?"
    a: "No. Scanning, streaming, recording, replaying and paper trading use public market data. An approved API wallet is required only to send orders."
  - q: "What happens if only one leg of a Hyperliquid arbitrage trade fills?"
    a: "The program saves the fills, marks the session as imbalanced and stops. Use status --recover to check an interrupted order, then close the remaining holdings or manage them manually."
  - q: "Can Hyperliquid arbitrage include HIP-3 markets?"
    a: "Yes. The program can compare perpetual markets across two HIP-3 DEXs, or compare a HIP-3 market with a native perpetual market that has the same ticker. Check that both contracts represent the same asset."
---

# Hyperliquid arbitrage bot in TypeScript and Node.js {#hyperliquid-arbitrage-bot}

This Node.js program scans Hyperliquid for price and funding differences between related markets. It can buy a Spot token and short its perpetual market, or take opposite positions in two perpetual markets. It uses the [Siebly](https://siebly.io/) [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK.

## Install and scan Hyperliquid arbitrage markets {#install}

Use Node.js 24 or later and install the SDK:

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-arbitrage-bot.mts`.

```sh
node hyperliquid-arbitrage-bot.mts scan --limit 5 --value 100
node hyperliquid-arbitrage-bot.mts scan --dex io --against xyz --limit 5
node hyperliquid-arbitrage-bot.mts scan --testnet --limit 5
node hyperliquid-arbitrage-bot.mts scan --dex xyz --json
```

By default, `scan` matches USDC Spot pairs with native perpetual markets. It recognises tokens with the same name and also matches the wrapped Unit tokens `UBTC`, `UETH` and `USOL` to `BTC`, `ETH` and `SOL`. Use a Spot identifier such as `@107` to distinguish duplicate token names.

`--dex xyz` compares that HIP-3 DEX with native perpetual markets. Add `--against xyz` to compare another HIP-3 DEX with xyz. Matching tickers do not always mean matching assets, so check the contract specifications. The scanner sorts markets by trading volume and skips books that are empty or stale. Commands use Mainnet unless you add `--testnet`.

## Calculate Hyperliquid price differences and funding {#calculate}

<<< @/../examples/hyperliquid-arbitrage-bot.ts#calculation

The program walks through both order books for the requested order value. For Spot and perpetual pairs, it considers only buying Spot and shorting the perpetual. For two perpetual markets, it considers both directions.

| Column | Meaning |
| --- | --- |
| `basisBps` | Difference between the selling market's and buying market's midpoint prices, in basis points |
| `entryDifference` | Estimated proceeds from selling one leg minus the amount paid for the other |
| `tradingCosts` | Estimated trading costs for opening and closing both legs |
| `fundingEstimate` | Estimated funding over the holding period, using current hourly rates |
| `convergenceEstimate` | Entry difference plus estimated funding, less trading costs, assuming both markets close at the same price |
| `fundingOnlyEstimate` | Estimated funding less the cost of opening and immediately closing at the current books |
| `estimateBps` | Selected estimate in basis points of the purchase value |
| `executableSize` | `no` if either book lacks sufficient depth, an order is below 10 USDC, or midpoint prices differ by more than 10% |

The default `--signal convergence` opens a pair when `convergenceEstimate` meets the threshold. Use `--signal funding` to require the estimate that excludes convergence to meet it. Neither estimate accounts for future changes in funding or liquidation.

<<< @/../examples/hyperliquid-arbitrage-bot.ts#markets

## Stream and record Hyperliquid arbitrage data {#watch}

```sh
node hyperliquid-arbitrage-bot.mts watch --spot HYPE/USDC --minutes 10 --record arbitrage-recording.jsonl
node hyperliquid-arbitrage-bot.mts replay --input arbitrage-recording.jsonl
```

`watch` subscribes to the `l2Book` WebSocket channel for both markets. If a streamed book is missing or stale, it requests a new one through REST. The program skips a check when the two books are more than 10 seconds apart in time. Trading and paper sessions request fresh REST books for each decision.

Recording refuses to overwrite an existing file. `replay` runs a paper session through the saved snapshots and accepts the same entry and exit settings. Replay estimates funding in proportion to the time between snapshots; paper trading itself applies funding at hourly boundaries.

## Paper trade Hyperliquid arbitrage {#paper}

```sh
node hyperliquid-arbitrage-bot.mts paper --spot HYPE/USDC --minutes 60 --state arbitrage-paper.json
node hyperliquid-arbitrage-bot.mts paper --perp xyz:TSLA --hedge io:TSLA --state arbitrage-hip3.json
node hyperliquid-arbitrage-bot.mts status --state arbitrage-paper.json
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--value` | `100` | Approximate USDC value used to calculate the quantity of each leg |
| `--horizon` | `24` | Hours of funding included in the entry estimate |
| `--min-bps` | `10` | Minimum estimated result for opening, in basis points |
| `--slippage` | `0.2` | Percentage added to the ask or subtracted from the bid to set order limits |
| `--spot-cost-bps` | `7` | Estimated Spot trading cost per order, in basis points |
| `--perp-cost-bps` | `4.5` | Estimated perpetual trading cost per order, in basis points |
| `--hold` | `1440` | Minutes after opening before the program closes the pair |
| `--max-loss` | `20` | Loss in USDC at which the program closes the pair |
| `--exit-basis-bps` | none | Optional midpoint basis at or below which the program closes the pair |
| `--poll` | `5` | Seconds between checks |
| `--signal` | `convergence` | Entry estimate: `convergence` or `funding` |

Each session opens at most one pair and ends after closing it. The session file stores its markets and settings. Resume a session with the same command and `--state` file, omitting configuration options.

## Send paired Hyperliquid arbitrage orders {#live}

Create and approve an API wallet as described in [Hyperliquid API key setup](/guides/api-key). Give this program its own API wallet with minimum permissions, and keep your main wallet's private key elsewhere. Restrict SSH and other access to the server storing the key with a strict IP whitelist.

Save these values in `.env` and add `.env` to `.gitignore`:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222
```

```sh
node hyperliquid-arbitrage-bot.mts trade --testnet --spot HYPE/USDC
node --env-file=.env hyperliquid-arbitrage-bot.mts trade --testnet --execute --spot HYPE/USDC --state arbitrage-testnet.json
node hyperliquid-arbitrage-bot.mts close --testnet --state arbitrage-testnet.json
node --env-file=.env hyperliquid-arbitrage-bot.mts close --testnet --state arbitrage-testnet.json --execute
```

Without `--execute`, `trade` previews one REST snapshot. Sending orders requires `--execute` and either `--testnet` or `--mainnet`. Testnet may not have the same Spot pairs as Mainnet; run `scan --testnet` first.

<<< @/../examples/hyperliquid-arbitrage-bot.ts#accounting

The bot sends the buy order first as an immediate-or-cancel limit order. It then sends the opposite order for the quantity received, accounting for any Spot trading cost deducted from the purchased token. It closes perpetual positions with reduce-only orders before selling Spot tokens.

Before opening, the bot checks for available perpetual collateral equal to the value of each perpetual leg. Prepare balances for the relevant Spot, perpetual and [HIP-3](/guides/hyperliquid-hip3-api) accounts. The program does not transfer funds or change [leverage settings](/guides/hyperliquid-margin-api). Use a separate account or avoid manually trading the same markets while the bot runs. When closing, the program leaves a Spot remainder below the minimum order value in the account.

## Stop and recover the Hyperliquid arbitrage bot {#recovery}

Press Ctrl+C to stop the program. Stopping leaves positions open, and exit conditions are checked only while the program is running.

```sh
node hyperliquid-arbitrage-bot.mts status --state arbitrage-testnet.json --recover
node hyperliquid-arbitrage-bot.mts close --state arbitrage-paper.json
```

The bot saves each client order ID before submitting an order. Recovery reads Hyperliquid data and never resends the order. If an order cannot be found, inspect the account before changing the session file. A lock file prevents two writing processes from using the same session. Remove a leftover `.lock` file only after confirming that its process has stopped.

## Hyperliquid arbitrage bot questions {#faq}

### How do I build a Hyperliquid arbitrage bot?

Read order books for a Hyperliquid Spot market and its corresponding perpetual market with `@siebly/hyperliquid-api`. Compare executable prices, trading costs and funding, then send the buy order followed by the opposite order for the quantity received.

### Does a Hyperliquid arbitrage scanner need an API wallet?

No. Scanning, streaming, recording, replaying and paper trading use public market data. An approved API wallet is required only to send orders.

### What happens if only one leg of a Hyperliquid arbitrage trade fills?

The program saves the fills, marks the session as imbalanced and stops. Use `status --recover` to check an interrupted order, then close the remaining holdings or manage them manually.

### Can Hyperliquid arbitrage include HIP-3 markets?

Yes. The program can compare perpetual markets across two HIP-3 DEXs, or compare a HIP-3 market with a native perpetual market that has the same ticker. Check that both contracts represent the same asset.

## Related Hyperliquid arbitrage guides {#related}

- [Crypto arbitrage API across 10 exchanges](/guides/crypto-arbitrage-api)
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api)
- [Hyperliquid Spot API](/guides/hyperliquid-spot-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Binance funding rate API](https://docs.siebly.com/binance/guides/binance-funding-rate-api.html)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## Complete Hyperliquid arbitrage bot program {#complete-program}

<<< @/../examples/hyperliquid-arbitrage-bot.ts
