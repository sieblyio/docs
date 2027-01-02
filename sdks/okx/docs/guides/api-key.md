---
title: "OKX API key: create, secure and check API keys in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Create an OKX API key, secret and passphrase for live or demo trading, choose the correct region, and check IP restrictions and permissions with okx-api in TypeScript."
faq:
  - q: "Does the OKX API need an API key?"
    a: "No key is needed for public market data such as prices, order books and candles. Account balances, orders and private WebSocket streams require an OKX API key, API secret and passphrase."
  - q: "What is the OKX API passphrase?"
    a: "The passphrase is a separate password that you choose when creating an OKX API key. It is not your account password. OKX cannot recover a forgotten passphrase, so you must create a new API key."
  - q: "Can I use the same OKX API key for live and demo trading?"
    a: "No. OKX live trading and Demo Trading use separate API keys. Each key also works only in the region where the account was created."
  - q: "How do I check the permissions of an OKX API key?"
    a: "Call getAccountConfiguration() on RestClient from okx-api. The perm field lists the permissions of the key, and the ip field lists the IP addresses bound to it."
---

# OKX API key: create, secure and check keys in TypeScript

An OKX API key lets your server read account data, place orders and subscribe to private WebSocket streams. OKX private requests need three credentials: the API key, the secret key issued with it and a passphrase that you choose. Public data, such as prices and order books, does not need a key. This guide shows you how to create these credentials and use the [okx-api](https://www.npmjs.com/package/okx-api) TypeScript SDK from [Siebly](https://siebly.io/) to check a key before you deploy an application.

For every key, use a strict IP whitelist containing only the outbound addresses of your server, and grant only the minimum permissions required. Keep withdrawals disabled.

## Create an OKX API key {#create}

1. Sign in to the OKX website for the region where your account is registered. Open your profile menu and select **API and connections**, then **Create API key**. In the OKX app, open the menu, select **API** and create a key.
2. Name the key after the application that will use it, such as a reporting service or an order management service.
3. Choose the account. Select a subaccount if you want to separate the application from your main account.
4. Enter the outbound IP addresses of your server in the IP address allowlist. OKX accepts up to 20 addresses per key, separated by commas or spaces. If the server uses a proxy, use the outbound address that OKX sees.
5. Select only the permissions the application needs.
6. Choose a unique passphrase and store it in a secret manager. OKX does not show or recover the passphrase after the key is created. If you lose it, you need to create a new key.
7. Store the API key and secret together with that passphrase, either in a secret manager or in a protected environment file. Do not commit them to source control or include them in browser or mobile code.

Menu names can change slightly between the OKX website and app. See the [OKX API FAQ](https://www.okx.com/help/api-faq) for the current instructions.

| Application | OKX permissions | Profile in this guide |
| --- | --- | --- |
| Public market data only | No API key | None |
| Balances, positions, reports and monitoring | Read | `read-only` |
| Placing, amending and cancelling orders | Read and Trade | `trade` |

OKX also offers Withdraw, Transfer, Loan and Earn permissions. Leave these disabled unless a separate, specifically authorised service needs them. Review older trading keys in particular: OKX added Transfer, Loan and Earn as separate permissions and enabled them on keys that previously had Trade permission. Remove any of these that your application does not use.

## Choose live or demo trading and the account region {#environments}

| Environment | Command option | Credential variables | Client options |
| --- | --- | --- | --- |
| Demo Trading (default for this program) | `--env demo` | `OKX_DEMO_API_KEY`, `OKX_DEMO_API_SECRET`, `OKX_DEMO_API_PASSPHRASE` | `demoTrading: true` |
| Live trading | `--env live` | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` | Defaults, or `demoTrading: false` |

To create a demo key on the website, sign in, open **Trade**, switch to **Demo trading**, then open the profile menu and select **Demo Trading API**. Create a V5 API key for Demo Trading. Live and demo keys are not interchangeable. Apply a strict IP whitelist and minimum permissions to demo keys as well as live keys.

An API key also works only in the region where its account is registered. Set `--market` or the `OKX_MARKET` variable to pass the SDK `market` option:

| Account service | `--market` value |
| --- | --- |
| Global (default) | `GLOBAL` |
| Alternative global REST service | `OPENAPI_GLOBAL` |
| EEA | `EEA` |
| US | `US` |

The SDK selects the REST and WebSocket addresses from the region and environment. See [OKX configuration](/guides/configuration#environments) for details.

## Install and run the OKX API key checker {#check}

Use Node.js 24 and install the SDK:

```sh
npm install okx-api
```

Save the [complete program](#complete-program) as `okx-api-key.mts`. Running it without arguments reads the public server time from OKX Demo Trading and compares it with the local clock. Clock checks need no credentials:

```sh
node okx-api-key.mts clock --env live --market EEA
```

To check a key, create a private `.env` file with your credentials and add `.env` to `.gitignore`:

```dotenv
OKX_DEMO_API_KEY=your_demo_api_key
OKX_DEMO_API_SECRET=your_demo_api_secret
OKX_DEMO_API_PASSPHRASE=your_demo_api_passphrase
OKX_MARKET=GLOBAL
```

On Linux, run `chmod 600 .env` to restrict access to this file. Run the checker from the same server, so that OKX sees the application's outbound IP address:

```sh
node --env-file=.env okx-api-key.mts check --env demo --balances
node --env-file=.env okx-api-key.mts check --env live --profile trade
```

The `check` command calls [`getAccountConfiguration()`](/api/classes/RestClient#getaccountconfiguration). It reports the key permissions, whether the key belongs to a subaccount, the number of allowed IP addresses, the account mode and the position mode. It does not print the credentials, account identifiers or allowed IP addresses. Adding `--balances` reads both the trading account and the funding account to confirm access, without printing any balances.

The default `read-only` profile reports a problem if the key has any permission other than Read. The `trade` profile requires Read and Trade and reports every other permission. Both profiles report a missing IP whitelist.

To compare the whitelist with an approved list, set `OKX_EXPECTED_IPS` to the comma-separated outbound addresses of your servers. The checker then reports a problem if the two lists differ.

The program exits with code 0 when the check passes, 2 when it finds a policy problem and 1 when configuration or a request fails. You can run it during deployment and stop the deployment if a key fails the check.

## Use an OKX API key in your application {#use}

```ts
import { RestClient } from "okx-api";

const apiKey = process.env.OKX_API_KEY;
const apiSecret = process.env.OKX_API_SECRET;
const apiPass = process.env.OKX_API_PASSPHRASE;
if (!apiKey || !apiSecret || !apiPass) {
  throw new Error("Set the OKX API key, secret and passphrase.");
}

// Use EEA or US instead if the account is registered in one of those regions.
const client = new RestClient({ apiKey, apiSecret, apiPass, market: "GLOBAL" });
const [configuration] = await client.getAccountConfiguration();
if (!configuration) {
  throw new Error("OKX returned no account configuration.");
}
console.log({ readOnly: configuration.perm === "read_only" });
```

The SDK signs private requests automatically. OKX verifies an HMAC-SHA256 signature, encoded as Base64, of the UTC timestamp, HTTP method, request path, query string and request body. It also checks the passphrase sent with each request. Keep the server clock synchronised with NTP; OKX rejects requests when the timestamp differs by too much. Store these credentials on your server, restrict the key with a strict IP whitelist and grant only the minimum permissions needed.

You can import `auditKey()` and `inspectKey()` from the complete program to enforce the same policy when your application starts. Importing the program does not run its command-line interface.

## Check private WebSocket authentication {#websocket}

```sh
node --env-file=.env okx-api-key.mts stream --env demo
```

This command first audits the key against the selected profile. If the audit passes, it opens a private WebSocket connection, subscribes to account updates and closes the connection after OKX confirms the subscription. It fails if authentication or subscription fails, or if no confirmation arrives within 15 seconds. A read-only key with a strict IP whitelist is sufficient for this check. See [OKX private account updates](/guides/private-streams) to keep a connection open and process account events.

## Check OKX subaccount API keys {#subaccounts}

Use a read-only main account key to list its subaccounts:

```sh
node --env-file=.env okx-api-key.mts subaccounts --env live
node --env-file=.subaccount.env okx-api-key.mts check --env live --subaccount --profile trade
```

The first command uses `getSubAccountList()` and prints up to 100 subaccount names, whether each is enabled and whether two-factor authentication is enabled. Keep this output private.

For the second command, put the API key, secret and passphrase created under that subaccount into a separate protected file. Exclude that file from version control. The `--subaccount` option checks that the key does not belong to a main account. Do not mix credentials from the main account and a subaccount. If your region or environment does not support listing subaccounts, review them directly in OKX. Protect both main account and subaccount keys with strict IP whitelists and minimum permissions.

## Rotate or revoke an OKX API key {#rotate}

1. Create a replacement key on the same account and in the same environment and region, with a new passphrase. Apply the same strict IP whitelist and minimum permissions.
2. Keep the current credentials in their existing variables. Add the replacement in `OKX_DEMO_NEW_API_KEY`, `OKX_DEMO_NEW_API_SECRET` and `OKX_DEMO_NEW_API_PASSPHRASE`. For live trading, use `OKX_NEW_API_KEY`, `OKX_NEW_API_SECRET` and `OKX_NEW_API_PASSPHRASE`.
3. Compare the two keys:

```sh
node --env-file=.env okx-api-key.mts rotate --env demo --profile read-only
```

4. Deploy the replacement to the variables used by your application, restart the application and reconnect private WebSocket streams.
5. Confirm that the application works, then delete the old key from your OKX profile under API management and remove its credentials from your servers.

The comparison checks that both keys belong to the same account, audits the replacement and lists added and removed permissions. It does not create, change or delete any keys. If the current key has already been deleted or its passphrase is lost, check the replacement directly with `check`. If you suspect that a key has leaked, delete it in OKX immediately, then deploy a replacement.

OKX automatically deletes keys that are not bound to IP addresses and have trading or withdrawal permissions after 14 days without authenticated private requests. Read-only keys that are bound to IP addresses do not expire for this reason.

## Fix OKX API key errors {#errors}

| Code or symptom | What to check |
| --- | --- |
| `50100` | The API key is frozen. Review the key and account in OKX. |
| `50101` | The key belongs to the other environment. Check `--env` and use a demo or live key accordingly. |
| `50102` or `50112` | Synchronise the server clock. Run the `clock` command to measure the difference. |
| `50103`, `50104` or `50106` | A credential is missing. Check that all three environment variables are loaded. |
| `50105` | The passphrase is incorrect. Use the passphrase chosen for this API key. |
| `50110` | The request IP address does not match the whitelist. Check the server's current outbound IP address and any proxy. |
| `50111` | The API key is invalid. Check that you copied the API key and not the secret. |
| `50113` | The signature is invalid. Check the matching secret and remove accidental whitespace. |
| `50114` | Authorisation failed. Check the key and its permissions. |
| `50119` | The key does not exist in this region. Check `--market` and whether the key was deleted. |
| HTTP `429` or `50011` | Wait, then reduce the request rate. |

Do not log raw SDK errors, because some can contain authenticated request details. The checker prints only the error code and a suggested fix. If OKX does not let you create a key, check the eligibility requirements shown for your account and region.

## Frequently asked questions {#faq}

### Does the OKX API need an API key?

No key is needed for public market data such as prices, order books and candles. Account balances, orders and private WebSocket streams require an OKX API key, API secret and passphrase.

### What is the OKX API passphrase?

The passphrase is a separate password that you choose when creating an OKX API key. It is not your account password. OKX cannot recover a forgotten passphrase, so you must create a new API key.

### Can I use the same OKX API key for live and demo trading?

No. OKX live trading and Demo Trading use separate API keys. Each key also works only in the region where the account was created.

### How do I check the permissions of an OKX API key?

Call getAccountConfiguration() on RestClient from okx-api. The perm field lists the permissions of the key, and the ip field lists the IP addresses bound to it.

## Complete OKX API key program {#complete-program}

::: details Save as okx-api-key.mts

<<< @/../examples/okx-api-key.ts

:::

## Related OKX API guides {#next-steps}

- [OKX API in Node.js and TypeScript](/guides/okx-api-nodejs)
- [OKX authentication and balances](/guides/authentication)
- [OKX Demo Trading](/guides/testing-environments)
- [OKX API orders](/guides/orders)
- [OKX error handling](/guides/errors)
- [Connect AI agents with a read-only OKX MCP server](/guides/okx-mcp-server)
- [Hyperliquid API wallets](https://docs.siebly.com/hyperliquid/guides/api-key.html)
- [Binance API key setup](https://docs.siebly.com/binance/guides/api-key.html)
- [Bybit API key setup](https://docs.siebly.com/bybit/guides/api-key.html)
- [OKX SDK overview on Siebly.com](https://siebly.com/sdk/okx/)
