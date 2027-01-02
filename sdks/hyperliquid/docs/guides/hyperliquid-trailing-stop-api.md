---
title: "Hyperliquid Trailing Stop API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Place, monitor and cancel native Hyperliquid trailing stop orders for perpetual futures with the @siebly/hyperliquid-api TypeScript SDK, using a percentage or a fixed price distance."
faq:
  - q: "Does Hyperliquid support trailing stop orders through the API?"
    a: "Yes. The SDK method `submitTrailingStop()` places a native trailing stop on a perpetual market. The trailing distance can be a percentage or a fixed price difference."
  - q: "Can I use a Hyperliquid trailing stop on Spot markets?"
    a: "No. Native trailing stops are available for perpetual markets only."
  - q: "Does my program need to keep running after placing a trailing stop?"
    a: "No. Once Hyperliquid accepts the order, the exchange manages it. Your program is only needed to place, inspect or cancel the order."
  - q: "How do I cancel a Hyperliquid trailing stop?"
    a: "Call `cancelOrders()` with the asset ID and order ID. Do not use fast cancellation, because Hyperliquid rejects it for trigger orders."
---

# Hyperliquid Trailing Stop API in TypeScript and Node.js

Use the [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.com/) to place native trailing stop orders on Hyperliquid perpetual futures. The program reads your open position, builds a reduce-only exit and previews the request before sending anything. It can also save account snapshots and show positions and open orders on a local dashboard.

## Install the Hyperliquid SDK and preview a trailing stop {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-trailing-stop-api.mts`. Replace the example address with the public address of your main account.

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
node hyperliquid-trailing-stop-api.mts place --coin BTC --percent 2 --testnet
```

This command only previews the order. It reads the position and sets the opposite side: a long position is closed with a sell order, and a short position with a buy order. By default it uses the entire position. Add `--size` to close part of it.

## Set a percentage, price distance or activation price {#options}

| Option | Meaning |
| --- | --- |
| `--percent 2` | Trail at 2% from the most favourable price |
| `--distance 100` | Trail at a fixed difference of 100 in the price |
| `--activation` | Price at which the trailing stop becomes active; omit it to activate immediately |
| `--size` | Order size in units of the asset |
| `--coin xyz:XYZ100` | Select a HIP-3 perpetual market by its DEX prefix |

Specify either `--percent` or `--distance`.

```sh
node hyperliquid-trailing-stop-api.mts place --coin ETH --distance 50 --testnet
node hyperliquid-trailing-stop-api.mts place --coin BTC --percent 1.5 --activation 60000 --size 0.001 --testnet
```

The preview calculates an estimated initial trigger from the current midpoint or your activation price. Hyperliquid determines the actual trigger, and the final execution price can differ from it.

The program calls `resolveAsset()` to obtain the numeric asset ID required by `submitTrailingStop()`. Asset IDs can differ between Mainnet and Testnet, so do not reuse an ID from one network on the other.

By default, orders are reduce-only. To prepare a trailing order that can open a position, add `--entry --side buy` or `--entry --side sell`, together with `--size`.

## Submit the trailing stop order {#submit}

Set `HYPERLIQUID_API_WALLET_KEY` to an approved API wallet for your main account, then add `--execute`. See [Hyperliquid API wallets and signatures](/guides/authentication).

```sh
node hyperliquid-trailing-stop-api.mts place --coin BTC --percent 2 --testnet --execute
```

Use a dedicated API wallet with the minimum permissions required, and restrict access with strict IP whitelists on your server and firewall. Keep the private key on the server. Remove `--testnet` only when you intend to use Mainnet.

Before submitting a reduce-only trailing stop, the program checks for an existing open trailing stop on the same market and stops if it finds one. The response contains the new order ID. If a request times out, read the open orders before trying again, because the exchange may already have received it.

## Monitor and cancel trailing stops {#monitor}

```sh
node hyperliquid-trailing-stop-api.mts show --testnet
node hyperliquid-trailing-stop-api.mts show --coin xyz:XYZ100
node hyperliquid-trailing-stop-api.mts show --out exports/stop-orders.json
node hyperliquid-trailing-stop-api.mts serve --port 8787
node hyperliquid-trailing-stop-api.mts status --oid 123456789 --testnet
node hyperliquid-trailing-stop-api.mts cancel --coin BTC --oid 123456789 --testnet
node hyperliquid-trailing-stop-api.mts cancel --coin BTC --oid 123456789 --testnet --execute
```

`show` and `status` only read public account data. JSON exports never overwrite an existing file. The dashboard listens on `127.0.0.1` and refreshes every ten seconds. Cancellation is a preview until you add `--execute`.

## Frequently asked questions {#faq}

### Does Hyperliquid support trailing stop orders through the API?

Yes. The SDK method `submitTrailingStop()` places a native trailing stop on a perpetual market. The trailing distance can be a percentage or a fixed price difference.

### Can I use a Hyperliquid trailing stop on Spot markets?

No. Native trailing stops are available for perpetual markets only.

### Does my program need to keep running after placing a trailing stop?

No. Once Hyperliquid accepts the order, the exchange manages it. Your program is only needed to place, inspect or cancel the order.

### How do I cancel a Hyperliquid trailing stop?

Call `cancelOrders()` with the asset ID and order ID. Do not use fast cancellation, because Hyperliquid rejects it for trigger orders.

## Complete Hyperliquid trailing stop API program {#complete-program}

<<< @/../examples/hyperliquid-trailing-stop-api.ts

## Related Hyperliquid order guides {#related}

- [Hyperliquid orders](/guides/orders)
- [Crypto stop-loss and take-profit API](/guides/crypto-stop-loss-take-profit-api)
- [Hyperliquid positions API](/guides/hyperliquid-positions-api)
- [Hyperliquid SDK on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript)
- [Hyperliquid Testnet API](https://docs.siebly.com/hyperliquid/guides/testing-environments.html)
