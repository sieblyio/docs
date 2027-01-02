---
title: "Hyperliquid Close Position API: Close or Reduce Positions in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Close or partially close Hyperliquid positions in TypeScript with reduce-only market or limit orders. Preview slippage, close multiple HIP-3 positions and cancel remaining orders."
faq:
  - q: "How do I close a Hyperliquid position with the API?"
    a: "Call submitMarketClose() with the market symbol. The SDK reads the current position and sends a reduce-only order in the opposite direction. The examples in this guide preview the order unless you add the execution options."
  - q: "Can I close only part of a Hyperliquid position?"
    a: "Yes. Pass --percent to close a percentage of the position or --size to close an exact amount. The program rounds percentage sizes down to the market size precision."
  - q: "What happens to take-profit and stop-loss orders after closing?"
    a: "They remain open unless they are cancelled separately. Add --cancel-orders to cancel reduce-only and position take-profit or stop-loss orders after the position is fully closed, or run cleanup later."
  - q: "Can I preview closing a position without a private key?"
    a: "Yes. Previews use the public account address and public market data. A private key is needed only when you submit an order."
---

# Hyperliquid Close Position API: Close or Reduce Positions in TypeScript

Use the Hyperliquid close position API to close all or part of an open perpetual position. This guide uses [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) estimates execution from the order book, supports native and HIP-3 perpetual markets, and can cancel remaining protective orders after a position closes.

## Install the Hyperliquid TypeScript SDK {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-close-position-api.mts` and set the public address of the trading account:

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0xYOUR_PUBLIC_WALLET
```

Replace the example value with your 42-character hexadecimal wallet address.

To submit orders, set `HYPERLIQUID_API_WALLET_KEY` to an approved Hyperliquid API wallet key in your server environment. Use minimum API key permissions and strict IP whitelists wherever the exchange or your access controls support them. Do not use the main wallet private key. Start with Testnet.

## Preview closing a Hyperliquid position {#preview}

```sh
node hyperliquid-close-position-api.mts preview --coin BTC
node hyperliquid-close-position-api.mts preview --all --format csv --out exports/close-preview.csv
```

`preview` is read-only. For a long position it prepares a sell order; for a short position it prepares a buy order. It walks through the current order book to estimate the average price, the amount available within the price limit and the estimated PnL. The estimate excludes trading costs and funding, and the order book can change before an order is submitted.

Use `--all` to include positions on the default DEX and every HIP-3 DEX. Use `--all --dex xyz` to select one HIP-3 DEX, or `--coin xyz:TSLA` for one HIP-3 market.

## Close a Hyperliquid position at market {#market}

```sh
node hyperliquid-close-position-api.mts close --coin BTC --slippage 0.5 --testnet --execute
```

This command calls `submitMarketClose()`. The SDK submits an immediate-or-cancel reduce-only order. `--slippage` is a percentage of the midpoint price and defaults to 0.5; the program accepts values from 0 to 10. An order may fill only partially if there is not enough liquidity within that limit.

Every `close` command without `--execute` only previews the order. Submitting on Mainnet also requires `--confirm MAINNET`.

## Partially close a Hyperliquid position {#partial}

```sh
node hyperliquid-close-position-api.mts close --coin ETH --percent 25 --testnet --execute
node hyperliquid-close-position-api.mts close --coin ETH --size 0.1 --testnet --execute
```

Percentage sizes are rounded down to the number of decimal places allowed by the market. An exact `--size` must match that precision and cannot exceed the current position.

## Close a Hyperliquid position with a limit order {#limit}

```sh
node hyperliquid-close-position-api.mts preview --coin BTC --limit-price 95000 --percent 50
node hyperliquid-close-position-api.mts close --coin BTC --limit-price 95000 --percent 50 --post-only --testnet --execute
```

`--limit-price` calls `submitLimitOrder()` with `reduceOnly: true`. The order stays open until it fills or is cancelled. Add `--post-only` to reject an order that would execute immediately against the order book.

## Close multiple positions and cancel remaining orders {#multiple}

```sh
node hyperliquid-close-position-api.mts close --all --cancel-orders --testnet --execute
node hyperliquid-close-position-api.mts cleanup --all --testnet
node hyperliquid-close-position-api.mts cleanup --all --testnet --execute
```

The program reads all selected positions before submitting any order and rechecks each position immediately before closing it. It submits orders one at a time and stops if a request fails or an order fills only partially. Orders already submitted are not reversed.

Cleanup cancels only reduce-only and position take-profit or stop-loss orders, and only for markets where the position is now zero. Other open orders are left unchanged.

## Check a Hyperliquid closing order {#status}

```sh
node hyperliquid-close-position-api.mts status --order-id 123456789 --testnet
```

Replace the example order ID with the exchange order ID or client order ID. Before sending each order, the program prints a unique client order ID to standard error. It never retries a signed request automatically. If the request times out, check this ID and your current position before closing again. The program exits with code 2 when an order is partially filled or an execution error occurs. Save results with `--out <file>`; the program refuses to overwrite an existing file.

## Hyperliquid Close Position API questions {#faq}

### How do I close a Hyperliquid position with the API?

Call submitMarketClose() with the market symbol. The SDK reads the current position and sends a reduce-only order in the opposite direction. The examples in this guide preview the order unless you add the execution options.

### Can I close only part of a Hyperliquid position?

Yes. Pass --percent to close a percentage of the position or --size to close an exact amount. The program rounds percentage sizes down to the market size precision.

### What happens to take-profit and stop-loss orders after closing?

They remain open unless they are cancelled separately. Add --cancel-orders to cancel reduce-only and position take-profit or stop-loss orders after the position is fully closed, or run cleanup later.

### Can I preview closing a position without a private key?

Yes. Previews use the public account address and public market data. A private key is needed only when you submit an order.

## Hyperliquid Close Position API program {#complete-program}

<<< @/../examples/hyperliquid-close-position-api.ts

## Related guides {#related}

- [Hyperliquid positions and account API](/guides/hyperliquid-positions-api)
- [Hyperliquid API key](/guides/api-key)
- [Hyperliquid Testnet API](/guides/testing-environments)
- [Compare crypto positions across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-positions-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
