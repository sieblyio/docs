---
title: "How do I get Hyperliquid funding rates in Node.js?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Fetch current, historical and predicted Hyperliquid perpetual funding rates in TypeScript and Node.js with @siebly/hyperliquid-api without an API key or wallet."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I get Hyperliquid funding rates in Node.js?"
    a: "Use RestClient from @siebly/hyperliquid-api with no credentials required. Call getPerpAssetContexts() for live hourly funding rates across every perpetual, getFundingHistory({ coin, startTime }) for settled hourly history, and getPredictedFundingRates() for predicted rates across venues."
  - q: "How often does Hyperliquid settle funding?"
    a: "Hyperliquid settles perpetual funding every hour. Multiply the hourly rate returned by getPerpAssetContexts() by 8 for an 8-hour equivalent, or by 24 * 365 * 100 for an annualised percentage."
---

# How do I get Hyperliquid funding rates in Node.js?

Use `RestClient` from [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api). Funding endpoints are public, so no wallet or private key is required.

## Live, historical and predicted funding

`RestClient` exposes three typed methods for Hyperliquid perpetual funding:

- `getPerpAssetContexts()` returns current metadata and live hourly funding for every perpetual market.
- `getFundingHistory({ coin, startTime })` returns settled hourly funding records for a coin from `startTime` onwards.
- `getPredictedFundingRates()` returns predicted funding rates across venues together with each venue's `fundingIntervalHours`.

<<< @/../examples/funding-rates.ts

Hyperliquid settles funding once per hour. When comparing Hyperliquid against venues that settle every 4 or 8 hours, divide each venue's predicted rate by its `fundingIntervalHours` first so all figures use the same hourly basis.

## Where to go next

- [Compare funding rates from 10 exchanges](/guides/crypto-funding-rate-api)
- [Public market data over REST](/guides/market-data)
- [Hyperliquid WebSocket streams](/guides/websockets)
- [Hyperliquid API SDK documentation](/)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/hyperliquid-api)
- [More Hyperliquid SDK questions](/faq/)
