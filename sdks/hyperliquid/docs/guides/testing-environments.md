---
title: "Hyperliquid Testnet API in TypeScript & JavaScript"
titleTemplate: ":title | Siebly Docs"
description: "Connect to the Hyperliquid Testnet API with TypeScript or JavaScript. Check REST and WebSocket connections, compare Testnet and Mainnet, read accounts and test orders with the Siebly SDK."
faq:
  - q: "How do I connect to the Hyperliquid Testnet API?"
    a: "Install @siebly/hyperliquid-api and create new RestClient({ testnet: true }) for REST requests and new WebsocketClient({ testnet: true }) for WebSocket data. This option also selects the Testnet signing network for authenticated actions."
  - q: "Do I need an API key to use Hyperliquid Testnet?"
    a: "No key is needed for public market data or for reading an account by its public address. Placing or cancelling an order requires a signer, usually a dedicated API wallet approved on Testnet."
  - q: "Can I use the same API wallet on Hyperliquid Mainnet and Testnet?"
    a: "Approvals are separate for each network. Use and approve a separate API wallet for Testnet so that test code does not need access to a key that can trade on Mainnet."
  - q: "Why is my Hyperliquid Testnet order rejected?"
    a: "Check that the API wallet is approved for the main account on Testnet, the account has Testnet funds, the market exists on Testnet and the order meets the market's price and size precision. The order value must normally be at least 10 USDC."
  - q: "Are Hyperliquid Testnet and Mainnet markets the same?"
    a: "No. The networks have separate balances and can have different markets, asset identifiers and liquidity. Load metadata from the network you are using."
---

# Hyperliquid Testnet API in TypeScript & JavaScript {#testing-environments}

Hyperliquid Testnet runs the same REST and WebSocket API as Mainnet, with separate balances and API wallet approvals. In the SDK, one option switches every client to Testnet.

## Available environments

Hyperliquid provides **mainnet** and **Testnet**. This SDK does not expose a separate demo-trading mode. Mainnet is the default.

## Testnet {#testnet}

Set `testnet: true` on each `RestClient`, `WebsocketClient` and `WebsocketAPIClient` you use:

<<< @/../examples/testnet-clients.ts

This example constructs public clients without sending requests or signing actions. The option selects both network routing and the signing network for authenticated actions. Changing only a URL is not sufficient to configure signed Testnet actions correctly.

## Wallets and account access

Hyperliquid uses wallet signing rather than an exchange API key/secret pair. For authenticated calls, configure a server-side `privateKey` or external `signer`. If using an API/agent wallet, approve it on the selected network. Query account state with the master account address, not the agent wallet address; use `accountAddress` where required by your integration. Follow [Authentication](/guides/authentication) and Hyperliquid's [API wallet guidance](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets).

## Coverage and limitations

Testnet has its own balances, markets and activity. Do not assume symbols, asset identifiers or account state are identical across networks. Check the selected network's metadata before creating an order.

Read the current [Testnet faucet eligibility rules](https://hyperliquid.gitbook.io/hyperliquid-docs/onboarding/testnet-faucet) before expecting test funds; a new wallet is not automatically eligible. Email-login wallets can also differ between networks. See the official [API](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api) and [WebSocket documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket) for network endpoints.

<!--@include: @/.vitepress/shared/testing/limits.md-->

[Configuration](/guides/configuration) · [Authentication](/guides/authentication) · [Production usage](/guides/production)

## Test a complete integration on Hyperliquid Testnet {#hyperliquid-testnet-toolkit}

Use the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK to check a connection to Hyperliquid Testnet, compare its markets with Mainnet, inspect an account and place a test order that the program then cancels. The complete program below is a command-line tool written in TypeScript.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-hyperliquid-testnet-program) as `hyperliquid-testnet.mts` in a Node.js project and run it with Node.js 24. Public market data and Testnet diagnostics need no account or key:

```sh
node hyperliquid-testnet.mts check --symbol BTC --seconds 5
node hyperliquid-testnet.mts markets --search ETH
node hyperliquid-testnet.mts markets --spot --search PURR
```

The `check` command verifies the REST connection, compares the local clock with the exchange clock, reads market precision, checks both sides of the order book, loads the last 24 hours of candles and waits for a WebSocket order book update. Each result is `pass`, `warn` or `fail`. The process exits with a non-zero status if a check fails, which makes the command suitable as a pre-deployment check. Use `--dex` to list the perpetual markets of one HIP-3 DEX.

### Compare Hyperliquid Testnet and Mainnet

```sh
node hyperliquid-testnet.mts compare --search BTC
node hyperliquid-testnet.mts compare --out reports/hyperliquid-networks.csv
```

The comparison lists shared perpetual markets and markets available on only one network. It highlights differences in size precision, maximum leverage and delisting, and shows the percentage difference between mark prices. Spot markets are matched by token pair because identifiers such as `@1` can refer to different pairs on the two networks. Mainnet is used here only to read public data. With CSV output, `--out` saves the shared perpetual markets; a file ending in `.json` saves the complete report.

### Check a Testnet account and API wallet

Create a local `.env` file with the public main account address. Add the public API wallet address if you want to verify its approval:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_ADDRESS=0x2222222222222222222222222222222222222222
```

Replace the example addresses with your own, then run:

```sh
node --env-file=.env hyperliquid-testnet.mts account
node --env-file=.env hyperliquid-testnet.mts check --seconds 5 --out reports/check.json
node --env-file=.env hyperliquid-testnet.mts stream --markets BTC,ETH,PURR/USDC --seconds 30
```

These commands remain read-only. The account report includes perpetual positions, Spot balances, open orders, API wallet expiry and request usage. Add `--dex` to inspect positions and orders on a HIP-3 DEX. The stream reports orders and fills when an account address is configured. Stream updates are printed to standard error, so standard output contains only the final JSON report.

### Place and cancel a Hyperliquid Testnet order

```sh
node hyperliquid-testnet.mts test-order --symbol BTC --value 12 --offset 20
```

By default, this only previews a post-only buy order. It uses Testnet market precision, prices the order 20% below the best bid and calculates a size for a value of approximately 12. The `--value` option accepts 10 to 100 for this test.

To send the test order, add a separate Testnet API wallet key to `.env`:

```dotenv
HYPERLIQUID_TESTNET_API_WALLET_KEY=your-testnet-api-wallet-key
```

Use a dedicated Testnet API wallet with an expiry, grant only the minimum permissions needed, and use strict IP whitelisting where the service supports it. Keep keys on the server and add `.env` and saved reports to `.gitignore`. Never use your main wallet private key. Make sure the private key corresponds to `HYPERLIQUID_API_WALLET_ADDRESS`; the approval check uses that public address.

```sh
node --env-file=.env hyperliquid-testnet.mts test-order --symbol BTC --record orders/test-1.json --execute
```

Before sending anything, the program confirms that the API wallet is approved for the account on Testnet and saves a client order ID to a new record file. It then places the order, waits three seconds and cancels only that order. Ctrl+C during the wait also starts cancellation. The final report shows the exchange status and any fills. The program does not overwrite an existing record, so give each executed test a new `--record` path. A test order can still fill if the market moves.

### Recover an interrupted Testnet test

```sh
node --env-file=.env hyperliquid-testnet.mts recover --record orders/test-1.json
node --env-file=.env hyperliquid-testnet.mts recover --record orders/test-1.json --execute
```

The first command reads the order status. The second cancels the saved order if it is still open. Neither command resends an order. If a request times out, inspect the saved order before starting a new test, because the exchange may already have received it. The same program always sends signed actions to Testnet and has no option to place Mainnet orders.

### Move from Testnet to Mainnet

Before switching, compare market settings again and load asset metadata from Mainnet. Create a separate Mainnet API wallet approval, change the account address if necessary and start with separate configuration and order records. The [Hyperliquid order manager](/guides/orders#hyperliquid-order-manager) covers further order types on either network. See also [production usage](/guides/production).

### Complete Hyperliquid Testnet program {#complete-hyperliquid-testnet-program}

<<< @/../examples/hyperliquid-testnet.ts

## Frequently asked questions

### How do I connect to the Hyperliquid Testnet API?

Install @siebly/hyperliquid-api and create new RestClient({ testnet: true }) for REST requests and new WebsocketClient({ testnet: true }) for WebSocket data. This option also selects the Testnet signing network for authenticated actions.

### Do I need an API key to use Hyperliquid Testnet?

No key is needed for public market data or for reading an account by its public address. Placing or cancelling an order requires a signer, usually a dedicated API wallet approved on Testnet.

### Can I use the same API wallet on Hyperliquid Mainnet and Testnet?

Approvals are separate for each network. Use and approve a separate API wallet for Testnet so that test code does not need access to a key that can trade on Mainnet.

### Why is my Hyperliquid Testnet order rejected?

Check that the API wallet is approved for the main account on Testnet, the account has Testnet funds, the market exists on Testnet and the order meets the market's price and size precision. The order value must normally be at least 10 USDC.

### Are Hyperliquid Testnet and Mainnet markets the same?

No. The networks have separate balances and can have different markets, asset identifiers and liquidity. Load metadata from the network you are using.

See the [crypto testnet API for 10 exchanges](/guides/crypto-testnet-api) to compare testing environments and run the same test order cycle on several exchanges.

See [Hyperliquid API testing and mocking](/guides/hyperliquid-api-testing) to run repeatable offline unit tests before testing against Hyperliquid Testnet.

[Siebly SDKs](https://siebly.io/) · [Siebly documentation and SDKs](https://siebly.com/) · [Hyperliquid Node.js guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-api-nodejs.html)
