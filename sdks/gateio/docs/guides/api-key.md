---
title: "Gate.io API key: create, secure and check API keys in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Create a Gate.io APIv4 key, restrict its IP addresses, permissions and trading pairs, and audit main account and sub-account keys with gateio-api."
faq:
  - q: "Does the Gate.io API need an API key?"
    a: "Public market data such as prices, order books and candles does not need a key. Reading account balances, placing orders and subscribing to private WebSocket streams require a Gate.io API key and secret."
  - q: "Should I create a Gate.io APIv2 or APIv4 key?"
    a: "Create an APIv4 key. The gateio-api SDK uses APIv4, and APIv2 keys are separate from APIv4 keys."
  - q: "Do Gate.io API keys expire?"
    a: "Gate states that an API key without IP binding allows access from any address and is valid for 90 days. Bind every key to a strict IP whitelist."
  - q: "Which permissions should a Gate.io API key have?"
    a: "Use read-only access for the account, spot or futures modules the application needs. Enable read and write access only for the trading modules it uses, leave wallet and account administration without write access, and restrict every key with an IP whitelist."
  - q: "Can one Gate.io API key access both Spot and Futures?"
    a: "Yes. One APIv4 key can have permissions for several modules, such as spot and futures. Separate keys for separate applications make it easier to limit and revoke access."
---

# Gate.io API key: create, secure and check keys in TypeScript

A Gate.io API key lets your server read account balances, place orders and subscribe to private WebSocket streams. Gate.io issues an **API key** and a **secret**. Public market data does not need a key.

This guide shows you how to create these credentials and use the [gateio-api](https://www.npmjs.com/package/gateio-api) TypeScript SDK from [Siebly](https://siebly.io/) to check a key before deploying an application. It covers Spot, Futures, unified accounts, sub-accounts and TestNet. For every key, use a strict IP whitelist containing only the outbound addresses of your server, and grant only the minimum permissions required. Keep withdrawals and transfers disabled.

## Create a Gate.io API key {#create}

Before you start, complete account verification, set a fund password and enable two-factor authentication.

1. Sign in to the Gate website.
2. Open the menu under the profile icon at the top of the page and select **API Management**.
3. Select **Create API Key**.
4. Enter remarks that identify the application, such as a reporting service or an order management service.
5. Bind the key to the public outbound IP address of your server. If the server sends requests through a proxy, use the address that Gate.io sees.
6. Choose **API v4 Key** as the key type. The `gateio-api` SDK uses APIv4; APIv2 keys are separate credentials.
7. Choose the account type that matches your account. Choose Testnet only when creating a testing key.
8. Select **Read Only** for monitoring and reporting. Choose **Read and Write** only for modules that change account state, and restrict the currency pairs the key can trade.
9. Review the details, select **Submit**, accept the risk reminder and complete verification with your fund password and two-factor authentication.
10. Save the API key and secret together in a secret manager.

You can edit or delete keys later from the same **API Management** page. See [Gate's instructions for creating and managing API keys](https://www.gate.com/help/guide/faq/17521) for the current website steps.

## Choose minimum permissions {#permissions}

Each Gate.io API key permission names a module and whether that module is read-only. In API responses, `read_only: true` means the key can only read that module.

| Permission | Purpose | Recommended use |
| --- | --- | --- |
| `account` | Account information | Read-only access for checking account and key settings |
| `spot` | Spot and margin | Read-only for monitoring; read and write only when placing Spot orders |
| `futures` | Perpetual contracts | Read-only or read and write for a Futures application |
| `delivery` | Delivery contracts | Only an application that uses delivery contracts |
| `options` | Options | Only an application that uses options |
| `unified` | Unified account | Applications using a unified account |
| `wallet` | Wallet operations, including withdrawals and transfers | Leave disabled, or use read-only access if the application reports wallet data |
| `sub_accounts` | Sub-account management | A separate audit key; leave disabled for application keys |
| `earn`, `loan` | Earn and lending products | Leave disabled unless the application needs them |

A single APIv4 key can have several permissions, so the same key can read both Spot and Futures when you grant both. Create a separate key for each application instead of sharing one broad key. A dedicated sub-account can further limit the funds available to an application; give that sub-account its own key.

You can restrict a key to a list of currency pairs, with up to 30 pairs. Add an IP whitelist to read-only keys as well, because those keys can still expose private account information.

According to Gate, a key without IP binding allows access from any address and is valid for 90 days. Binding the key to specific IP addresses protects it from use elsewhere.

## Store the credentials {#store}

Use Node.js 24 or later and install the SDK:

```sh
npm install gateio-api
```

Save the credentials in a private `.env` file on your server, or inject them from a secret manager:

```dotenv
GATEIO_API_KEY=your_api_key
GATEIO_API_SECRET=your_api_secret
GATEIO_USE_TESTNET=false
```

Add `.env` to `.gitignore` and restrict file access with `chmod 600 .env`. Never put credentials in browser code, mobile app bundles, shared logs or source control.

Pass the secret exactly as Gate.io issued it. The SDK signs REST requests using HMAC-SHA512 and adds the `KEY`, `Timestamp` and `SIGN` headers. The signed content includes the request method, path, query string, a SHA-512 hash of the body and a timestamp in seconds. Gate.io accepts a timestamp within 60 seconds of its own time.

## Check a key with the SDK {#inline}

This small program reads the restrictions on the key that sends the request:

```ts
import { RestClient, type AccountDetail } from "gateio-api";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

const client = new RestClient(
  {
    apiKey: required("GATEIO_API_KEY"),
    apiSecret: required("GATEIO_API_SECRET"),
    useTestnet: process.env.GATEIO_USE_TESTNET === "true",
  },
  { timeout: 10_000 },
);

const detail: AccountDetail = await client.getAccountDetail();
console.log({
  hasIpWhitelist: Boolean(detail.ip_whitelist?.length),
  restrictedPairs: detail.currency_pairs?.length ?? 0,
  mode: detail.key?.mode,
});
```

Save it as `check-gateio.mts` and run `node --env-file=.env check-gateio.mts`. The SDK methods for auditing keys are:

| Task | Method |
| --- | --- |
| Read the IP whitelist, currency pairs and mode of the current key | `getAccountDetail()` |
| List main account keys with their permissions and status | `getAccountMainKeys()` |
| List sub-accounts | `getSubAccounts()` |
| List the API keys of one sub-account | `getSubAccountApiKeys({ user_id })` |

## Run the complete check {#run}

Copy the [complete program](#complete-program) into `gateio-api-key.mts`, then run:

```sh
node gateio-api-key.mts clock
node --env-file=.env gateio-api-key.mts local
node --env-file=.env gateio-api-key.mts check --spot
node --env-file=.env gateio-api-key.mts check --permissions --spot
```

- `clock` reads the public Gate.io server time without using credentials. It fails if the local clock differs by five seconds or more.
- `local` checks the format of the credential variables without sending requests.
- `check` reads the current key's IP whitelist and currency pair restrictions. Use it with either a main account key or a sub-account key.
- `check --permissions` also lists the main account keys and finds the current key by comparing Gate.io's masked key value with your configured key. By default, it accepts only a read-only key. For a sub-account key, audit permissions from the main account with `subaccounts`.

If the configured key cannot be matched to exactly one entry, `--permissions` fails. Confirm the permissions in API Management rather than assuming the key is restricted.

The program exits with status `1` if a check fails. Its output contains counts and permission names, not credentials, key names, account identifiers, IP addresses or balances.

To check an application that needs trading access, list the modules allowed to write:

```sh
node --env-file=.env gateio-api-key.mts check --permissions --allow spot --spot
node --env-file=.env gateio-api-key.mts check --permissions --allow futures --futures --settle usdt
node --env-file=.env gateio-api-key.mts check --permissions --allow unified --unified
```

`--allow` accepts a comma-separated list of `spot`, `margin`, `futures`, `delivery`, `options`, `unified` and `earn`. Write access to any other module, including `wallet`, `account` and `sub_accounts`, fails the check. Read-only permissions are reported and accepted.

`--spot` counts Spot balances, `--futures` checks access to a Futures account, and `--unified` checks access to the unified account. `--settle` accepts `usdt` (the default) or `btc`. The selected product must already be enabled for the account. None of these commands places or cancels orders, transfers funds, or creates, modifies or deletes API keys.

### Require a specific account and IP addresses {#expected}

Add either or both optional variables to your environment:

```dotenv
GATEIO_EXPECTED_IPS=192.0.2.10
GATEIO_EXPECTED_UID=123456789
```

Replace the example values with your own. `GATEIO_EXPECTED_IPS` and the whitelist returned by Gate.io must contain the same individual IP addresses. The program flags an empty whitelist and entries that are not individual IP addresses. It also prints a notice when no currency pair restriction is reported.

When the server moves to a new outbound address, add the new address to the key before the move and remove the old address afterwards.

## Audit all main account and sub-account keys {#inventory}

Use a separate audit key with read-only access to the required account or sub-account modules and a strict IP whitelist:

```sh
node --env-file=.env gateio-api-key.mts inventory
node --env-file=.env gateio-api-key.mts subaccounts
node --env-file=.env gateio-api-key.mts subaccounts --allow spot
```

`inventory` reports every main account key, its permissions, status and last access time, and marks the key that sent the request as `current`. `subaccounts` lists the main account's sub-accounts and reads the keys of each one. The output identifies keys and sub-accounts by index.

The same policy applies to every key in the audit, including any expected IP addresses. `GATEIO_EXPECTED_UID` identifies the main account during a sub-account audit, and the program also checks that each sub-account key belongs to the sub-account that listed it. If different applications use different servers, remove the expected IP variable for a combined audit and review each whitelist in API Management. Review keys that are inactive or have not been used recently, and delete keys that no application needs.

The SDK also provides `createSubAccountApiKey()`, `updateSubAccountApiKey()` and `deleteSubAccountApiKey()`. Keep keys that can manage other credentials separate from application keys. If you automate that work, set a strict IP whitelist and the minimum permissions required, and never log the response that contains a newly created secret.

## Check private WebSocket access {#stream}

Give the key read access to `spot`, run `check` first, then run:

```sh
node --env-file=.env gateio-api-key.mts stream
```

This command opens a Spot private WebSocket, subscribes to `spot.balances`, waits up to 15 seconds for a successful subscription response and closes the connection. The SDK signs the subscription automatically. For an ongoing subscription and recovery after disconnects, see [private account updates](/guides/private-streams).

## Use a separate Gate.io TestNet key {#testnet}

Create a separate APIv4 key for [TestNet](/guides/testing-environments), restrict it with an IP whitelist and minimum permissions, and store it in a different environment file:

```dotenv
GATEIO_API_KEY=your_testnet_api_key
GATEIO_API_SECRET=your_testnet_api_secret
GATEIO_USE_TESTNET=true
```

Run `node --env-file=.env.testnet gateio-api-key.mts check --spot`, excluding `.env.testnet` from version control as well. Every command uses the selected environment, including the WebSocket check. TestNet supports Spot and USDT perpetual futures; some account audit endpoints may not be available there. The program accepts only `true` or `false` for `GATEIO_USE_TESTNET`.

## Rotate or revoke a Gate.io API key {#rotate}

1. Create a replacement key on the same account with the same minimum permissions and a strict IP whitelist.
2. Keep the current credentials in the existing variables and add the replacement credentials:

```dotenv
GATEIO_NEW_API_KEY=your_new_api_key
GATEIO_NEW_API_SECRET=your_new_api_secret
```

3. Run the rotation check from the deployment server:

```sh
node --env-file=.env gateio-api-key.mts rotate --permissions --spot
node --env-file=.env gateio-api-key.mts rotate --permissions --allow futures --futures
```

4. Deploy the replacement only if `ready` is `true`. Restart private WebSocket connections so they use the new key.
5. Confirm that the application works, then delete the old key in Gate.io API Management. Remove the old credentials and the temporary replacement variables from your environment files.

The rotation check confirms that both keys belong to the same account and audits the replacement. Omit `--permissions` when rotating a sub-account key, and review its permissions from the main account. If the current key has leaked, delete it immediately in Gate.io API Management and create a replacement, rather than waiting for a planned rotation. Then review recent orders, withdrawals and transfers.

## Fix Gate.io API key authentication errors {#errors}

| Error | What to check |
| --- | --- |
| `INVALID_KEY` | Use an APIv4 key created for this environment. Check whether the key expired or was deleted. |
| `INVALID_CREDENTIALS` | Check that both credential variables are loaded and belong together. |
| `INVALID_SIGNATURE` | Use the secret issued with this key and check that neither value contains whitespace. |
| `MISSING_REQUIRED_HEADER` | Load both the API key and secret into the process. |
| `REQUEST_EXPIRED` | Run `clock` and synchronise the server clock. |
| `IP_FORBIDDEN` | The outbound IP address is not on the whitelist. Check both IPv4 and IPv6 egress, and any proxy. |
| `READ_ONLY` | The key cannot write to this module. Grant write access only if the application needs it. |
| HTTP `429` | The rate limit was reached. Wait before retrying and see [error handling](/guides/errors). |
| The IP whitelist contains an entry that is not an individual IP address | The program's strict policy rejects address ranges and unrestricted values. Use individual server addresses. |

The complete program reports a fixed description for each known error instead of printing raw exceptions, which could contain request details.

## Gate.io API key FAQ {#faq}

### Does the Gate.io API need an API key?
Public market data such as prices, order books and candles does not need a key. Reading account balances, placing orders and subscribing to private WebSocket streams require a Gate.io API key and secret.

### Should I create a Gate.io APIv2 or APIv4 key?
Create an APIv4 key. The gateio-api SDK uses APIv4, and APIv2 keys are separate from APIv4 keys.

### Do Gate.io API keys expire?
Gate states that an API key without IP binding allows access from any address and is valid for 90 days. Bind every key to a strict IP whitelist.

### Which permissions should a Gate.io API key have?
Use read-only access for the account, spot or futures modules the application needs. Enable read and write access only for the trading modules it uses, leave wallet and account administration without write access, and restrict every key with an IP whitelist.

### Can one Gate.io API key access both Spot and Futures?
Yes. One APIv4 key can have permissions for several modules, such as spot and futures. Separate keys for separate applications make it easier to limit and revoke access.

## Complete Gate.io API key program {#complete-program}

::: details Save as gateio-api-key.mts

<<< @/../examples/gateio-api-key.ts

:::

## Related Gate.io API guides {#next-steps}

- [Gate.io API in Node.js and TypeScript](/guides/gateio-api-nodejs)
- [Gate.io authentication and account balances](/guides/authentication)
- [Gate.io Futures API](/guides/gateio-futures-api)
- [Gate.io private account updates](/guides/private-streams)
- [Gate.io error handling](/guides/errors)
- [Connect AI agents with a read-only Gate.io MCP server](/guides/gateio-mcp-server)
- [Gate.io SDK overview on Siebly.com](https://siebly.com/sdk/gateio/)
- [Gate.io JavaScript tutorial on Siebly.io](https://siebly.io/sdk/gate/javascript/tutorial)
- [KuCoin API key setup](https://docs.siebly.com/kucoin/guides/api-key.html)
