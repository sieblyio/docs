---
title: "KuCoin API key: create, secure and check API keys in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Create a KuCoin API key and passphrase, restrict its IP addresses and permissions, and check Spot, Futures, unified accounts and sub-accounts with kucoin-api."
faq:
  - q: "Does the KuCoin API need an API key?"
    a: "Public market data such as prices, order books and candles does not need a key. Reading account balances, placing orders and subscribing to private WebSocket streams require an API key, API secret and API passphrase."
  - q: "What is the KuCoin API passphrase?"
    a: "It is a password you choose when you create the API key. It is separate from your KuCoin login password and trading password."
  - q: "Which permissions should a KuCoin API key have?"
    a: "Use General for read-only access. Add Spot, Margin, Futures, Unified or Earn only when the application needs that permission. Keep withdrawals and transfers disabled and restrict every key with an IP whitelist."
  - q: "Do KuCoin API keys expire?"
    a: "KuCoin states that Spot, Margin or Futures trading keys without an IP address will be automatically deleted or have their trading permissions disabled after 30 days of inactivity. The key information endpoint also returns expiredAt when an expiry is set."
  - q: "Can I recover a lost KuCoin API secret or passphrase?"
    a: "No. Create a new API key, update your application and delete the old key."
---

# KuCoin API key: create, secure and check keys in TypeScript

A KuCoin API key lets your server read account balances, place orders and subscribe to private WebSocket streams. KuCoin credentials have three parts: the **API key** and **secret**, which KuCoin generates, and the **API passphrase**, which you choose. Public market data does not need a key.

This guide shows you how to create these credentials and use the [kucoin-api](https://www.npmjs.com/package/kucoin-api) TypeScript SDK from [Siebly](https://siebly.io/) to check a key before deploying an application. It covers Classic Spot and Futures accounts, Unified Trading Accounts (UTA) and sub-accounts. For every key, use a strict IP whitelist containing only the outbound addresses of your server, and grant only the minimum permissions required. Keep withdrawals and transfers disabled.

## Create a KuCoin API key {#create}

1. Sign in to the KuCoin website that owns your account.
2. Open the menu under your avatar and select **API Management**, then **Create API**.
3. Choose **API Trading** for your own server application. **Link Third-Party Applications** is intended for connecting an external service.
4. Enter a name that identifies the application, such as a reporting service or an order management service.
5. Choose a unique API passphrase and save it in a secret manager. Do not reuse your login password, trading password or the passphrase of another API key.
6. Select only the permissions the application needs. Start with **General**.
7. Turn on IP restriction and enter the public outbound IP addresses of your server. If the server sends requests through a proxy, use the address that KuCoin sees.
8. Complete the requested security verification and immediately save the API key, secret and passphrase together in your secret manager. Note the key version shown in API Management.

See [KuCoin's instructions for creating an API key](https://www.kucoin.com/support/360015102174?lang=en_US) for the current website steps. KuCoin cannot recover lost credentials.

## Choose minimum permissions {#permissions}

| Permission | Purpose | Recommended use |
| --- | --- | --- |
| `General` | Read account information, orders and other account data | Monitoring services, reporting and AI agents |
| `Spot` | Spot trading | An application that places or cancels Spot orders |
| `Margin` | Margin trading | A separate application that needs margin access |
| `Futures` | Futures trading | A separate futures application |
| `Unified` | Unified account operations | An application using a unified account |
| `Earn` | Earn products | Only an application that manages Earn products |
| `InnerTransfer` | Transfers between accounts | Leave disabled |
| `Transfer` | Withdrawals and related funding operations | Leave disabled |

Create a separate key for each application. A dedicated sub-account can further limit the funds available to an application; give that sub-account its own key. KuCoin's instructions ask you to add your IP address to the whitelist to enable access to permissions. Add an IP whitelist to read-only keys as well, because those keys can still expose private account information.

According to KuCoin, Spot, Margin or Futures trading keys without an IP address are automatically deleted or have their trading permissions disabled after 30 days of inactivity. Keys with only General permission do not have that expiry limit.

## Store the credentials {#store}

Use Node.js 24 or later and install the SDK:

```sh
npm install kucoin-api
```

Save the credentials in a private `.env` file on your server, or inject them from a secret manager:

```dotenv
KUCOIN_API_KEY=your_api_key
KUCOIN_API_SECRET=your_api_secret
KUCOIN_API_PASSPHRASE=your_api_passphrase
KUCOIN_API_KEY_VERSION=3
KUCOIN_API_REGION=global
```

Add `.env` to `.gitignore` and restrict file access with `chmod 600 .env`. Never put credentials in browser code, mobile app bundles, shared logs or source control.

Pass the passphrase exactly as you created it. The SDK signs both the passphrase and the request using HMAC-SHA256. Do not encode or sign these values yourself before passing them to the SDK.

### Key version and region {#version-region}

New keys use version 3. The `kucoin-api` SDK defaults `apiKeyVersion` to `2` for compatibility, so set `apiKeyVersion: 3` explicitly if that is the version shown in KuCoin API Management. KuCoin previously retired version 2 keys; replace any remaining older key. The complete program below defaults to version 3 and compares the configured value with the version KuCoin returns.

`KUCOIN_API_REGION` accepts `global`, `EU` or `AU`. Choose the region that owns your account. A region is not a testing environment. See [configuration and regions](/guides/configuration) for the limits of regional routing.

## Check a key with the SDK {#inline}

This small program reads the information for the key that sends the request:

```ts
import { SpotClient } from "kucoin-api";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

const client = new SpotClient(
  {
    apiKey: required("KUCOIN_API_KEY"),
    apiSecret: required("KUCOIN_API_SECRET"),
    apiPassphrase: required("KUCOIN_API_PASSPHRASE"),
    apiKeyVersion: 3,
  },
  { timeout: 10_000 },
);

const { data } = await client.getApikeyInfo();
const permissions = data.permission.split(",").map((value) => value.trim());
console.log({
  readOnly: permissions.length === 1 && permissions[0] === "General",
  hasIpWhitelist: Boolean(data.ipWhitelist),
  subaccount: !data.isMaster,
});
```

Save it as `check-kucoin.mts` and run `node --env-file=.env check-kucoin.mts`. For a unified account, create a `UnifiedAPIClient` with the same options and call `getApiKeyInfo()`. Note the different capitalisation of the two method names:

| Account | Client | Method |
| --- | --- | --- |
| Classic | [SpotClient](/api/classes/SpotClient) | `getApikeyInfo()` |
| Unified | [UnifiedAPIClient](/api/classes/UnifiedAPIClient) | `getApiKeyInfo()` |

Both methods work with master account and sub-account keys and require General permission.

## Run the complete check {#run}

Copy the [complete program](#complete-program) into `kucoin-api-key.mts`, then run:

```sh
node kucoin-api-key.mts clock
node --env-file=.env kucoin-api-key.mts local
node --env-file=.env kucoin-api-key.mts check --balances
```

- `clock` reads the public KuCoin server time without using credentials. It fails if the local clock differs by five seconds or more.
- `local` checks the format of the credential variables without sending requests.
- `check` reads the key information and verifies permissions, the IP whitelist, the key version, the site and any reported expiry. By default, it accepts only a read-only key.

The program exits with status `1` if a check fails. Its output contains counts and permission names, not credentials, account identifiers, IP addresses or balances.

To check an application that needs trading access, list the exact additional permissions:

```sh
node --env-file=.env kucoin-api-key.mts check --allow Spot --balances
node --env-file=.env kucoin-api-key.mts check --allow Futures --futures
node --env-file=.env kucoin-api-key.mts check --account uta --balances
node --env-file=.env kucoin-api-key.mts check --account uta --allow Unified --balances
```

`--allow` accepts a comma-separated list of `Spot`, `Margin`, `Futures`, `Unified` and `Earn`. The key must have exactly those permissions plus `General`. Every audit rejects withdrawal, internal transfer and unrecognised permissions.

Only after the key passes these checks does `--balances` read Classic account balances or the unified account overview. `--futures` reads the Classic Futures account with `FuturesClient`. The futures check is not available in this program for EU accounts. None of these commands places or cancels orders, transfers funds, or creates, modifies or deletes API keys.

### Require a specific account and IP addresses {#expected}

Add any of these optional variables to your environment:

```dotenv
KUCOIN_EXPECTED_IPS=192.0.2.10
KUCOIN_EXPECTED_UID=123456789
KUCOIN_EXPECTED_ACCOUNT=master
```

Replace the example values with your own. `KUCOIN_EXPECTED_IPS` and the whitelist returned by KuCoin must contain the same individual IP addresses. `KUCOIN_EXPECTED_ACCOUNT` accepts `master` or `sub`. When the server moves to a new outbound address, add the new address to the key before the move and remove the old address afterwards.

If KuCoin returns a masked IP whitelist, the program prints a notice. Confirm the exact addresses in API Management in that case. If you also set `KUCOIN_EXPECTED_IPS`, the check fails because it cannot verify an exact match. When `expiredAt` is within seven days, the program prints a notice to prepare a replacement; an expired key fails the check.

## Audit sub-account API keys {#subaccounts}

Use a master account key restricted to General permission and a strict IP whitelist:

```sh
node --env-file=.env kucoin-api-key.mts subaccounts
node --env-file=.env kucoin-api-key.mts subaccounts --allow Spot
```

The program first checks the master key. It then reads every page from `getSubAccountsV2()` and calls `getSubAPIs()` for each sub-account. The same permission policy applies to every sub-account key, and the output identifies sub-accounts by index. `--allow` applies only to the sub-account keys; the master key must remain read-only. The expected UID, account type and IP variables do not apply during this audit. The listing excludes ND broker sub-accounts.

The SDK also provides `createSubAPI()`, `updateSubAPI()` and `deleteSubAPI()` for managing sub-account keys. Keep keys that can manage other credentials separate from application keys. If you automate that work, set a strict IP whitelist and the minimum permissions required, and never log the response that contains a newly created secret.

## Check private WebSocket access {#stream}

```sh
node --env-file=.env kucoin-api-key.mts stream
```

After auditing the key, this command opens a Classic Spot private WebSocket, subscribes to `/account/balance`, waits up to 15 seconds for the acknowledgement and closes the connection. It passes the same region and key version through `restOptions`, which the WebSocket client uses when requesting its private connection token. Treat connection tokens and token-bearing URLs as secrets. For an ongoing subscription and recovery after disconnects, see [private account updates](/guides/private-streams).

The SDK connects to live services. It has no testnet or demo mode, so use a read-only key with a strict IP whitelist when checking a new deployment. See [testing environments](/guides/testing-environments).

## Rotate or revoke a KuCoin API key {#rotate}

1. Create a replacement key on the same account with a new passphrase, the same minimum permissions and a strict IP whitelist.
2. Keep the current credentials in the existing variables and add the replacement credentials:

```dotenv
KUCOIN_NEW_API_KEY=your_new_api_key
KUCOIN_NEW_API_SECRET=your_new_api_secret
KUCOIN_NEW_API_PASSPHRASE=your_new_api_passphrase
KUCOIN_NEW_API_KEY_VERSION=3
```

3. Run the rotation check from the deployment server:

```sh
node --env-file=.env kucoin-api-key.mts rotate --balances
node --env-file=.env kucoin-api-key.mts rotate --account uta --allow Unified --balances
```

4. Deploy the replacement only if `readyToDeploy` is `true`. Restart private WebSocket connections so they use the new key.
5. Confirm that the application works, then delete the old key in KuCoin API Management. Remove the old credentials and the temporary replacement variables from your environment files.

The rotation check confirms that both keys belong to the same account and audits the replacement. It can read information about a current key that has overly broad permissions, allowing you to replace that key safely. If the current key has leaked, delete it immediately in KuCoin API Management and create a replacement, rather than waiting for a planned rotation. Then review recent orders, withdrawals and transfers.

## Fix KuCoin API key authentication errors {#errors}

| Code or message | What to check |
| --- | --- |
| `400001` | A credential is missing. Load all three credential variables into the process. |
| `400002` | The timestamp is invalid. Run `clock` and synchronise the server clock. |
| `400003` | The API key does not exist. Check the region and whether the key expired or was deleted. |
| `400004` | The API passphrase is incorrect. Use the passphrase chosen for this key. |
| `400005` | The signature is invalid. Use the secret issued with this key and check the key version. |
| `400006` | The outbound IP address is not on the whitelist. Check both IPv4 and IPv6 egress, and any proxy. |
| `400007` | Access is denied. Check permissions, account type and whether the product is enabled. |
| HTTP `429` | The rate limit was reached. Wait before retrying and see [error handling](/guides/errors). |
| The IP whitelist must contain only individual IP addresses | The program's strict policy rejects address ranges and unrestricted values. Use individual server addresses. |

The complete program reports a fixed description for each known error instead of printing raw exceptions, which could contain request details.

## KuCoin API key FAQ {#faq}

### Does the KuCoin API need an API key?
Public market data such as prices, order books and candles does not need a key. Reading account balances, placing orders and subscribing to private WebSocket streams require an API key, API secret and API passphrase.

### What is the KuCoin API passphrase?
It is a password you choose when you create the API key. It is separate from your KuCoin login password and trading password.

### Which permissions should a KuCoin API key have?
Use General for read-only access. Add Spot, Margin, Futures, Unified or Earn only when the application needs that permission. Keep withdrawals and transfers disabled and restrict every key with an IP whitelist.

### Do KuCoin API keys expire?
KuCoin states that Spot, Margin or Futures trading keys without an IP address will be automatically deleted or have their trading permissions disabled after 30 days of inactivity. The key information endpoint also returns expiredAt when an expiry is set.

### Can I recover a lost KuCoin API secret or passphrase?
No. Create a new API key, update your application and delete the old key.

## Complete KuCoin API key program {#complete-program}

::: details Save as kucoin-api-key.mts

<<< @/../examples/kucoin-api-key.ts

:::

## Related KuCoin API guides {#next-steps}

- [KuCoin API in Node.js and TypeScript](/guides/kucoin-api-nodejs)
- [KuCoin authentication and account balances](/guides/authentication)
- [KuCoin Futures API](/guides/kucoin-futures-api)
- [KuCoin private account updates](/guides/private-streams)
- [KuCoin error handling](/guides/errors)
- [Connect AI agents with a read-only KuCoin MCP server](/guides/kucoin-mcp-server)
- [KuCoin SDK overview on Siebly.com](https://siebly.com/sdk/kucoin/)
- [KuCoin JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kucoin/javascript/tutorial)
- [Coinbase API key setup](https://docs.siebly.com/coinbase/guides/api-key.html)
- [Bitget API key setup](https://docs.siebly.com/bitget/guides/api-key.html)
