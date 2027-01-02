---
title: "Bybit API key: create, secure and check API keys in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Create a Bybit API key for Mainnet, Testnet or Demo Trading, use HMAC or RSA keys with bybit-api, and check IP restrictions, permissions, expiry and subaccount keys in TypeScript."
faq:
  - q: "Does the Bybit API need an API key?"
    a: "No key is needed for public market data such as prices, order books and candles. Account balances, orders and private WebSocket streams require a Bybit API key."
  - q: "How do I create a Bybit API key?"
    a: "Sign in to the Bybit environment you want to use, open API management from the user menu and create a system-generated HMAC key or a self-generated RSA key. Add a strict IP whitelist and grant only the minimum permissions required."
  - q: "Can I use the same Bybit API key on Testnet and Mainnet?"
    a: "No. Bybit Mainnet, Testnet and Demo Trading use separate API keys. Select the matching environment on every REST and WebSocket client."
  - q: "How do I check the permissions of a Bybit API key?"
    a: "Call getQueryApiKey() on RestClientV5 from bybit-api. The response includes the read-only setting, permission categories, bound IP addresses and expiry information."
---

# Bybit API key: create, secure and check keys in TypeScript

A Bybit API key lets your server read account data, place orders and subscribe to private WebSocket streams. Public data, such as prices and order books, does not need a key. This guide shows you how to create a key and use the [bybit-api](https://www.npmjs.com/package/bybit-api) TypeScript SDK from [Siebly](https://siebly.io/) to check its permissions, IP restrictions and expiry before you deploy an application.

For every key, use a strict IP whitelist containing only the outbound addresses of your server, and grant only the minimum permissions required. Keep withdrawals disabled.

## Create a Bybit API key {#create}

1. Sign in to the account and environment that your application will use. On Mainnet or [Testnet](https://testnet.bybit.com/app/user/api-management), open API management from the user menu.
2. Give the key a name that identifies the application, so you can recognise it when you rotate or revoke it.
3. Choose a system-generated key or a self-generated key. System-generated keys use HMAC and give you an API key and a secret. Self-generated keys use RSA: you register the public key with Bybit and keep the private key.
4. Choose read-only access for dashboards, reporting and account monitoring. Allow read and write access only for applications that place, amend or cancel orders, and select only the products they use.
5. Add your server's outbound IP addresses to the key's IP whitelist. If the server uses a proxy, use the outbound address that Bybit sees.
6. Store the credentials immediately in a secret manager or a protected environment file. Do not commit them to source control or include them in browser or mobile code.

A separate Bybit subaccount can isolate one application from the rest of your funds. Create and restrict that application's key on the subaccount. See [Bybit's integration guidance](https://bybit-exchange.github.io/docs/v5/guide) for the current key types and signing rules.

| Application | Bybit key setting | Profile in this guide |
| --- | --- | --- |
| Public market data only | No API key | None |
| Balances, positions and reports | Read-only | `read-only` |
| Spot trading | Read and write, Spot only | `spot` |
| Futures and perpetual trading | Read and write, contract trading only | `derivatives` |
| Options trading | Read and write, options only | `options` |

## Choose Mainnet, Testnet or Demo Trading {#environments}

| Environment | Command option | Credential variables | Client options |
| --- | --- | --- | --- |
| Testnet (default for this program) | `--env testnet` | `BYBIT_TESTNET_API_KEY`, `BYBIT_TESTNET_API_SECRET` | `testnet: true` |
| Mainnet | `--env mainnet` | `BYBIT_API_KEY`, `BYBIT_API_SECRET` | Defaults, or `testnet: false` |
| Demo Trading | `--env demo` | `BYBIT_DEMO_API_KEY`, `BYBIT_DEMO_API_SECRET` | `demoTrading: true`, `testnet: false` |

For Demo Trading, sign in to your Mainnet account, switch to Demo Trading and create the key there. Apply a strict IP whitelist and minimum permissions to Testnet and demo keys as well as Mainnet keys.

## Install and run the Bybit API key checker {#check}

Use Node.js 24 and install the SDK:

```sh
npm install bybit-api
```

Save the [complete program](#complete-program) as `bybit-api-key.mts`. Running it without arguments reads Bybit Testnet's public server time and compares it with the local clock. Add `--env mainnet` to check the Mainnet clock, as below. Clock checks need no credentials:

```sh
node bybit-api-key.mts clock --env mainnet
```

To check a Testnet key, create a private `.env` file with your credentials and add `.env` to `.gitignore`:

```dotenv
BYBIT_TESTNET_API_KEY=your_testnet_api_key
BYBIT_TESTNET_API_SECRET=your_testnet_api_secret
```

Run the checker from the same server, so that Bybit sees the application's outbound IP address:

```sh
node --env-file=.env bybit-api-key.mts check --env testnet --wallet
node --env-file=.env bybit-api-key.mts check --env mainnet --profile spot
```

On Mainnet and Testnet, the `check` command calls [`getQueryApiKey()`](/api/classes/RestClientV5). It reports whether the key is read-only, whether it belongs to a master account, whether it uses HMAC or RSA, how many IP addresses are allowed and which permissions are enabled. It does not print the key, the secret or the allowed IP addresses. Adding `--wallet` also reads the Unified Trading Account balance to confirm wallet access, without printing any balances.

The default `read-only` profile reports a problem if the key can write. Trading profiles report permissions outside the selected product. Every profile reports a missing or unrestricted IP whitelist and any wallet transfer or withdrawal permission. If Bybit returns an expiry date, the checker reports an expired key as a problem and warns when the key expires within 14 days.

The program exits with code 0 when the check passes, 2 when it finds a policy problem and 1 when configuration or a request fails. You can run it during deployment and stop the deployment if a key fails the check.

Bybit's list of supported Demo Trading endpoints does not include the API key information endpoint. With `--env demo`, the `check` command therefore verifies the key by reading the demo wallet. Review the demo key's IP whitelist and permissions in Bybit Demo Trading.

## Use a Bybit API key in your application {#use}

```ts
import { RestClientV5 } from 'bybit-api';

const key = process.env.BYBIT_API_KEY;
const secret = process.env.BYBIT_API_SECRET;
if (!key || !secret) {
  throw new Error('Set BYBIT_API_KEY and BYBIT_API_SECRET.');
}

const client = new RestClientV5({ key, secret, recv_window: 5000 });
const response = await client.getQueryApiKey();
if (response.retCode !== 0) {
  throw new Error('Bybit rejected the key check: ' + response.retCode);
}
console.log({ readOnly: response.result.readOnly === 1 });
```

The SDK signs private requests automatically. Bybit uses the timestamp, API key, receive window and request data to verify a signature. Keep the server clock synchronised with NTP rather than widening `recv_window`. Store these credentials on your server, restrict the key with a strict IP whitelist and grant only the minimum permissions needed.

You can import `auditKey()` and `inspectKey()` from the complete program to enforce the same policy when your application starts. Importing the program does not run its command-line interface.

## Use a self-generated RSA key {#rsa}

Generate an RSA key pair on your server. Choose a directory outside your repository:

```sh
node bybit-api-key.mts rsa --out /path/to/private/bybit-rsa.pem
```

The command writes the private key with owner-only permissions on Linux and macOS, and writes the public key to `bybit-rsa.pem.pub`. It refuses to overwrite existing files. Register only the public key when creating a self-generated Bybit API key, then restrict that key with a strict IP whitelist and minimum permissions.

Set the path to the private key instead of setting an HMAC secret:

```dotenv
BYBIT_TESTNET_API_KEY=your_testnet_api_key
BYBIT_TESTNET_RSA_PRIVATE_KEY_PATH=/path/to/private/bybit-rsa.pem
```

For Mainnet use `BYBIT_RSA_PRIVATE_KEY_PATH`, and for Demo Trading use `BYBIT_DEMO_RSA_PRIVATE_KEY_PATH`. The checker requires exactly one of the HMAC secret or RSA path. It reads the PEM file and passes its contents to the SDK as `secret`; the SDK detects RSA and signs with RSA-SHA256. Protect the private key file and never upload it.

## Check private WebSocket authentication {#websocket}

```sh
node --env-file=.env bybit-api-key.mts stream --env testnet
```

This command opens a private WebSocket connection, subscribes to wallet updates and closes the connection after Bybit confirms the subscription. It fails if authentication or subscription fails, or if no confirmation arrives within 15 seconds. A read-only key with a strict IP whitelist is sufficient for this check. See [Bybit private streams](/guides/private-streams) to keep a connection open and process account events.

## Check Bybit subaccount API keys {#subaccounts}

Use a master account key to list its subaccounts:

```sh
node --env-file=.env bybit-api-key.mts subaccounts --env mainnet
node --env-file=.env bybit-api-key.mts subaccounts --env mainnet --sub 123456 --profile spot
```

Replace `123456` with the subaccount UID. The second command reads every page returned by `getSubAccountAllApiKeys()` and audits each key against the selected profile. If your subaccount keys have different purposes, run the check separately for each purpose or inspect each key directly with its own credentials. The listing command prints subaccount UIDs, so keep its output private. Use a master key restricted to your server's IP addresses with the minimum permissions required to read this information.

## Rotate or revoke a Bybit API key {#rotate}

1. Create a replacement key on the same account and in the same environment. Apply the same strict IP whitelist and minimum permissions.
2. Keep the current credentials in their existing variables. Add the replacement in `BYBIT_TESTNET_NEW_API_KEY` and `BYBIT_TESTNET_NEW_API_SECRET`. For Mainnet, use `BYBIT_NEW_API_KEY` and `BYBIT_NEW_API_SECRET`; for Demo Trading, use the prefix `BYBIT_DEMO_NEW`. For RSA, use the corresponding `_RSA_PRIVATE_KEY_PATH` variable.
3. Compare the two keys:

```sh
node --env-file=.env bybit-api-key.mts rotate --env testnet --profile read-only
```

4. Deploy the replacement to the variables used by your application, restart the application and reconnect private WebSocket streams.
5. Confirm that the application works, then delete the old key in Bybit API management and remove its secret from your servers.

The comparison checks that both keys belong to the same account, audits the replacement and lists added and removed permissions. It does not create, change or delete any keys. If the current key has already expired or been deleted, check the replacement directly with `check`. If you suspect that a key has leaked, delete it in Bybit API management immediately, then deploy a replacement.

## Fix Bybit API key errors {#errors}

| Code or symptom | What to check |
| --- | --- |
| `10002` | Synchronise the server clock. Run the `clock` command to measure the difference. |
| `10003` | The key is invalid or belongs to another environment. Check `--env` and whether the key was deleted. |
| `10004` | The signature is invalid. Check the matching secret or RSA private key and remove accidental whitespace. |
| `10005` | The key lacks a required permission, or the operation needs a master account. |
| `10010` | The request IP address does not match the whitelist. Check the server's current outbound IP address and any proxy. |
| `33004` | The key has expired. Create a replacement restricted key. |
| HTTP `403` or `429` | Check Bybit's regional access restrictions and reduce the request rate. |

Bybit can also expire API keys when they are not bound to IP addresses or when the account password changes. Check the expiry information returned for your key and review its settings in API management.

Leave `BYBITTRACE` unset when working with credentials, because SDK tracing can log signed request headers. The checker refuses authenticated commands while that variable is set.

## Frequently asked questions {#faq}

### Does the Bybit API need an API key?

No key is needed for public market data such as prices, order books and candles. Account balances, orders and private WebSocket streams require a Bybit API key.

### How do I create a Bybit API key?

Sign in to the Bybit environment you want to use, open API management from the user menu and create a system-generated HMAC key or a self-generated RSA key. Add a strict IP whitelist and grant only the minimum permissions required.

### Can I use the same Bybit API key on Testnet and Mainnet?

No. Bybit Mainnet, Testnet and Demo Trading use separate API keys. Select the matching environment on every REST and WebSocket client.

### How do I check the permissions of a Bybit API key?

Call `getQueryApiKey()` on `RestClientV5` from `bybit-api`. The response includes the read-only setting, permission categories, bound IP addresses and expiry information.

## Complete Bybit API key program {#complete-program}

::: details Save as bybit-api-key.mts

<<< @/../examples/bybit-api-key.ts

:::

## Related Bybit API guides {#next-steps}

- [Bybit API in Node.js and TypeScript](/guides/bybit-api-nodejs)
- [Bybit authentication and balances](/guides/authentication)
- [Bybit Testnet and Demo Trading](/guides/testing-environments)
- [Bybit API orders](/guides/orders)
- [Bybit error handling](/guides/errors)
- [Connect AI agents with a read-only Bybit MCP server](/guides/bybit-mcp-server)
- [Hyperliquid API wallets](https://docs.siebly.com/hyperliquid/guides/api-key.html)
- [Binance API key setup](https://docs.siebly.com/binance/guides/api-key.html)
- [Bybit SDK overview on Siebly.com](https://siebly.com/sdk/bybit/)
