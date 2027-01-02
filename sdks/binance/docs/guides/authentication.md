---
title: "Binance API authentication and signatures with the SDK"
description: "Authenticate to the Binance API with the SDK. Use an API key and secret, and let the SDK sign private REST and WebSocket requests."
---

# Binance API authentication and signatures with the SDK {#authentication}

Public market data needs no credentials. Account queries and trading require an API key with the relevant permissions.

After configuring credentials, follow the [Binance API guide](/guides/binance-api-nodejs#account-balance) to read balances and test an order.

## Create an API key

Create the key in Binance API Management, set permissions and IP restrictions, then store the key and secret as environment variables. The [API key setup guide](/guides/api-key) walks through that process for production, Testnet and demo keys, and includes a program that audits the key's IP whitelist and permissions. Restrict every key with a strict IP whitelist and grant only the minimum permissions required. Creating the client does not by itself prove that the key works; use the check below.


## Configure credentials

The examples use production Spot APIs. Supply credentials through environment variables. To use Spot Testnet instead, set `testnet: true` and use credentials issued for that environment.

<<< @/../examples/authenticated-client.ts

Supply API credentials through protected server-side environment variables or a secret manager. Keep them out of source files and browser bundles. Creating the client alone does not verify credentials or permissions.

## Verify account access

Use production Spot credentials with permission to read the account. For local development, create a private `.env` file:

```dotenv
# Illustrative values; use your own Spot credentials.
BINANCE_API_KEY=example_key # API key
BINANCE_API_SECRET=example_secret # API secret
```

Add `.env` to `.gitignore`. This server-side request reads account data; it does not place orders.

This example queries a Spot account. Futures and Portfolio Margin use different clients and account endpoints.

After installing the SDK, save this plain JavaScript example as `account.mjs`:

<<< @/../examples/account-state.ts{js}

Run it with Node.js 24:

```sh
node --env-file=.env account.mjs
```

If you already supplied the variables through your server environment, use `node account.mjs` instead. A successful request prints `Account access verified.` and the number of returned balances. Read `account.balances` to inspect them. See [`getAccountInformation()`](/api/classes/MainClient#getaccountinformation) for the response type and [Error handling](/guides/errors) for safe diagnostics.

## Match the environment and account

Use keys for the selected Binance product and environment. Check key permissions and IP restrictions if an account request fails.

## Place an order

Once account access works, start [Private order updates](/guides/private-streams), then follow [Order management](/guides/orders) to submit and cancel through REST. Follow WebSocket events for status changes and fills; use REST status queries for diagnosis and recovery.

## Signing and timestamps

The SDK signs private requests. Keep the host clock synchronized, since signed requests include a timestamp.

[Configuration](/guides/configuration) · [Troubleshooting](/guides/troubleshooting) · [Exchange authentication documentation](https://developers.binance.com/docs/binance-spot-api-docs)

To collect Binance balances together with balances from other exchanges, see [the crypto portfolio API guide](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html).
