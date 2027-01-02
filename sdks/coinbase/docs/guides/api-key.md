---
title: "Coinbase API key: create, secure and check API keys in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Create a Coinbase CDP ECDSA API key, restrict its IP addresses, permissions and portfolio, and check Advanced Trade, Coinbase App and Coinbase Exchange access with coinbase-api."
faq:
  - q: "Does the Coinbase API need an API key?"
    a: "No key is needed for public market data such as prices, order books and candles from the public methods of CBAdvancedTradeClient. Account balances, order management and private WebSocket streams require credentials."
  - q: "Should I choose ECDSA or Ed25519 for a Coinbase API key?"
    a: "Choose ECDSA. Coinbase recommends ECDSA (ES256 on the P-256 curve) for Coinbase App and Advanced Trade SDK integrations. The default Ed25519 signature algorithm offered for general CDP keys is not the right choice for this SDK."
  - q: "Does a Coinbase API key have a passphrase?"
    a: "Coinbase Developer Platform keys for Advanced Trade and Coinbase App do not use a passphrase. Coinbase Exchange keys require a separate key, secret and passphrase."
  - q: "Why does my Coinbase PEM private key fail to load?"
    a: "The complete key must include its header, footer and line breaks. Store the key in a protected file or use escaped line breaks in a quoted environment variable. The local command checks the format without sending a request."
  - q: "Can I use the Coinbase sandbox to check a live API key?"
    a: "No. The Advanced Trade sandbox returns static mock responses and cannot validate live credentials. Use a read-only production key to verify access without placing orders."
  - q: "How do I revoke a Coinbase API key?"
    a: "Remove the key from Secret API Keys in the Coinbase Developer Platform. For Coinbase Exchange, manage the key in the Exchange API settings. If a key has leaked, remove it immediately before deploying a replacement."
---

# Coinbase API key: create, secure and check keys in TypeScript

A Coinbase API key lets your server read account balances, place orders and subscribe to private WebSocket streams. For Coinbase Advanced Trade and Coinbase App, create a secret API key in the Coinbase Developer Platform (CDP) and choose the ECDSA signature algorithm. Coinbase Exchange uses a separate API key, secret and passphrase. Public market data does not need a key.

This guide shows you how to create these credentials and use the [coinbase-api](https://www.npmjs.com/package/coinbase-api) TypeScript SDK from [Siebly](https://siebly.io/) to check a key before deploying an application. For every key, use a strict IP whitelist containing only the outbound addresses of your server, and grant only the minimum permissions required. Keep transfers disabled.

## Create a Coinbase API key for Advanced Trade {#create}

1. Sign in to the Coinbase Developer Platform with the Coinbase account you want to access. Open **API Keys** and select [**Secret API Keys**](https://portal.cdp.coinbase.com/api-keys/secret).
2. Click **Create API key** and give the key a nickname that identifies the application, such as a reporting service or an order management service.
3. Expand **API restrictions** and **Advanced Settings**.
4. Add the outbound IPv4 or IPv6 addresses of your server to the **IP allowlist**. If the server sends requests through a proxy, use the address that Coinbase sees.
5. Restrict the key to the portfolio the application needs, and select only the permissions it requires.
6. Change the signature algorithm to **ECDSA**. Do not use the default Ed25519 option for this integration.
7. Create the key and save its full key name and private key in a secret manager or a protected environment file.

Coinbase does not automatically download the key file. You can copy the details directly or select **Download API key**. If you download the JSON file, store it outside your source repository and restrict access to it. See [Coinbase App API key authentication](https://docs.cdp.coinbase.com/coinbase-app/authentication-authorization/api-key-authentication) for the current portal instructions.

A CDP secret API key is for your own account. If your application needs to access the Coinbase accounts of other users, use OAuth. Do not put a secret key in a browser bundle, mobile application, source control or logs. CDP client API keys are a different type of credential and are not a substitute for restricting a secret key.

| Application | Coinbase permissions | Profile in this guide |
| --- | --- | --- |
| Public market data only | No API key | None |
| Balances, reports and monitoring | View | `read-only` |
| Placing orders and reading account data | View and Trade | `trade` |

Leave **Transfer** disabled. It allows funds to be moved out of the account or between portfolios. Leave **Receive** disabled as well unless a separate service needs to create addresses for incoming payments. Use a separate key for each application and for each environment.

## Store and load the private key {#store}

Use Node.js 24 and install the SDK:

```sh
npm install coinbase-api
```

Create a private `.env` file and add `.env`, `cdp_api_key.json` and other key files to `.gitignore`:

```dotenv
COINBASE_API_KEY=your_full_cdp_key_name
COINBASE_API_SECRET="your-full-PEM-private-key"
COINBASE_IP_WHITELIST=192.0.2.10
COINBASE_EXPECTED_PORTFOLIO=your-portfolio-id
```

Replace the placeholders with your own values. Copy the complete key name from Coinbase without shortening it. Preserve the complete PEM, including its `BEGIN` and `END` lines. For a single-line environment variable, put the key in double quotes and represent each line break as `\n`. Keep the original key pair together.

On Linux and macOS, run `chmod 600 .env` to restrict access to this file.

Alternatively, omit `COINBASE_API_KEY` and `COINBASE_API_SECRET` and point to the downloaded CDP JSON file, whose fields are `name` and `privateKey`:

```dotenv
COINBASE_CDP_KEY_FILE=/home/app/secrets/cdp_api_key.json
```

The checker rejects a key file that other users can read on Linux or macOS. It also rejects a configuration that supplies both a key file and the matching key variables, so that an old credential cannot silently take precedence.

## Run the Coinbase API key checker {#check}

Save the [complete program](#complete-program) as `coinbase-api-key.mts`. Running it without arguments, or with `clock`, reads the public Coinbase server time and compares it with the local clock. This needs no credentials.

```sh
node coinbase-api-key.mts clock
node --env-file=.env coinbase-api-key.mts local
node --env-file=.env coinbase-api-key.mts check --balances
node --env-file=.env coinbase-api-key.mts check --profile trade
```

The `local` command sends no requests. It checks that the private key is an ECDSA P-256 key, accepting both SEC 1 and PKCS#8 PEM encodings and both actual and escaped line breaks. It rejects Ed25519, RSA, other elliptic curves and incomplete keys with a message that does not reveal the key.

The `check` command calls [`getApiKeyPermissions()`](/api/classes/CBAdvancedTradeClient#getapikeypermissions). It reports the enabled permissions and whether Coinbase returned a portfolio. It does not print credentials, balances, portfolio identifiers or IP addresses. Adding `--balances` reads every page of [`getAccounts()`](/api/classes/CBAdvancedTradeClient#getaccounts) and prints only the number of accounts and pages.

The default `read-only` profile requires View and reports Trade, Transfer or Receive as a problem. The `trade` profile requires View and Trade and still reports Transfer or Receive. The checker never places orders or moves funds.

The program exits with code 0 when the check passes, 2 when it finds a policy problem and 1 when configuration or a request fails. You can run it during deployment and stop the deployment if a key fails the check.

## Check the IP whitelist and portfolio {#restrictions}

Coinbase's [API key permissions response](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/data-api/get-api-key-permissions) does not include the IP allowlist. A successful request therefore does not prove that the key is restricted to your server. Open the key in the Coinbase Developer Platform, choose **Manage**, then **Edit Key**, and review **API restrictions**.

If you set the optional `COINBASE_IP_WHITELIST` variable to a copy of that list, the checker validates the entries before sending requests. It accepts individual IPv4 and IPv6 addresses and the equivalent `/32` and `/128` prefixes, and rejects wider networks. This validates only the list you supply; it does not read or change the list saved at Coinbase. Run the authenticated checks from the same server as your application.

Set the optional `COINBASE_EXPECTED_PORTFOLIO` variable to the portfolio ID that the application should use. The checker then fails if the key is associated with a different portfolio, or if a paginated account read returns an account belonging to another portfolio. To require the key to report any portfolio without specifying one, set `COINBASE_REQUIRE_PORTFOLIO=true`. You can list available portfolios with `getPortfolios()`; keep that output private.

## Use a Coinbase API key in your application {#use}

```ts
import { CBAdvancedTradeClient } from "coinbase-api";

const name = process.env.COINBASE_API_KEY;
const privateKey = process.env.COINBASE_API_SECRET;
if (!name || !privateKey) {
  throw new Error("Set COINBASE_API_KEY and COINBASE_API_SECRET.");
}

const client = new CBAdvancedTradeClient({
  cdpApiKey: { name, privateKey },
});
const permissions = await client.getApiKeyPermissions();
console.log({
  readOnly:
    permissions.can_view &&
    !permissions.can_trade &&
    !permissions.can_transfer,
});
```

The SDK creates a signed JSON Web Token (JWT) for each private request. The ES256 signature uses your ECDSA private key. The token expires after 120 seconds by default and identifies the HTTP method, host and path of the request, so a token is not intended for reuse across requests. Keep the server clock synchronised with NTP rather than extending the token lifetime. Store the private key on your server, restrict the key with a strict IP whitelist and grant only the minimum permissions needed.

The REST client accepts either `cdpApiKey`, as above, or separate `apiKey` and `apiSecret` options. If you import the complete program into your application, you can call `loadCredentials()`, `inspectKey()` and `auditKey()` at startup to enforce the same policy. Importing the program does not run its command-line interface.

## Check private WebSocket authentication {#websocket}

```sh
node --env-file=.env coinbase-api-key.mts stream
```

This command first audits the key against the selected profile. If the audit passes, it subscribes to the private `user` channel and closes the connection after Coinbase sends a subscription confirmation for that channel or a user update. It fails if Coinbase reports an error, or if no confirmation arrives within 15 seconds. It does not print account events.

The WebSocket client takes separate `apiKey` and `apiSecret` options. Unlike the REST client, it does not convert escaped line breaks in the private key. The complete program converts them before passing the key to either client. A read-only key with a strict IP whitelist is sufficient for this check. See [Coinbase private account updates](/guides/private-streams) to process a continuous stream.

## Check Coinbase App and Coinbase Exchange keys {#other-products}

The same CDP ECDSA key can authenticate requests to Coinbase App. To confirm that it can read Coinbase App accounts, run:

```sh
node --env-file=.env coinbase-api-key.mts app
```

This reads the first page through `CBAppClient` and prints the number of accounts returned. Run `check` first to audit the key's permissions.

Coinbase Exchange is a separate product. Create its key on the [Coinbase Exchange API page](https://exchange.coinbase.com/profile/api), choose the profile, and select only the permissions required. Exchange offers View, Trade, Transfer and Manage. Start with View. Save the key and secret together with the passphrase you choose; Coinbase cannot recover a forgotten passphrase. Apply a strict IP whitelist wherever Exchange provides one, limit the key to the intended profile, and consider enabling portfolio isolation in the Exchange security settings. See [Coinbase Exchange authentication](https://docs.cdp.coinbase.com/exchange/rest-api/authentication).

Store these credentials separately, preferably in their own protected environment file:

```dotenv
COINBASE_EXCHANGE_API_KEY=your_exchange_api_key
COINBASE_EXCHANGE_API_SECRET=your_exchange_base64_secret
COINBASE_EXCHANGE_API_PASSPHRASE=your_exchange_api_passphrase
COINBASE_EXCHANGE_EXPECTED_PROFILE=your_exchange_profile_id
```

```sh
node --env-file=.exchange.env coinbase-api-key.mts exchange
node --env-file=.exchange-sandbox.env coinbase-api-key.mts exchange --sandbox
```

The `exchange` command reads accounts through `CBExchangeClient`, whose requests use an HMAC-SHA256 signature. If you set the optional expected profile, it checks that the returned accounts belong to that profile. This command confirms read access; Exchange permissions and IP restrictions must still be reviewed in Exchange itself.

Use separate credentials for the Exchange sandbox. The Advanced Trade sandbox is a static service and cannot verify live credentials. See [Coinbase sandboxes](/guides/testing-environments) and [Coinbase API products](/products) for Prime, Global derivatives and other products.

## Rotate or revoke a Coinbase API key {#rotate}

1. Create a replacement ECDSA key for the same portfolio, with the same strict IP whitelist and minimum permissions.
2. Keep the current credentials in their existing variables. Add the replacement in `COINBASE_NEW_API_KEY` and `COINBASE_NEW_API_SECRET`, or set `COINBASE_NEW_CDP_KEY_FILE`.
3. Compare the two keys:

```sh
node --env-file=.env coinbase-api-key.mts rotate --profile read-only
```

4. Deploy the replacement to the variables used by your application, restart the application and reconnect private WebSocket streams.
5. Confirm that the application works, then delete the old key from **Secret API Keys** in the Coinbase Developer Platform. Remove its credentials and any downloaded key files from your servers.

The comparison checks that the replacement is a different key and that both keys report the same portfolio. It audits the replacement, reads its accessible accounts and lists added and removed permissions. It does not create, change or delete any keys.

If the current key has already been deleted or its credentials are unavailable, set `COINBASE_EXPECTED_PORTFOLIO` to confirm the replacement's portfolio before deploying it. If you suspect that a key has leaked, delete it in Coinbase immediately, then create and deploy a replacement. Review account activity for unexpected orders or transfers. Regularly remove unused keys as described in [Coinbase API security best practices](https://docs.cdp.coinbase.com/get-started/authentication/security-best-practices).

## Fix Coinbase API key errors {#errors}

| Code or symptom | What to check |
| --- | --- |
| Expected a complete ECDSA PEM private key | Choose ECDSA when creating the key. Copy the entire PEM, including its header and footer. |
| Private key could not be read | Check for missing characters, extra quotation marks or lost line breaks. Try the downloaded JSON file with `COINBASE_CDP_KEY_FILE`. |
| HTTP 400 | Check that the credentials belong to the selected Coinbase product and that request parameters are valid. |
| HTTP 401 | Check that the full key name and private key come from the same key, that the key has not been deleted, and that the server's outbound IP address is allowed. Run `clock` to check the clock. |
| HTTP 403 | Check the key permissions, portfolio restrictions and IP whitelist. |
| HTTP 404 | Check that the requested account or resource is accessible within the key's portfolio. |
| HTTP 429 | Wait before retrying and reduce the request rate. See [Coinbase error handling](/guides/errors). |
| HTTP 500, 502 or 503 | Coinbase returned a server error. Try again later. |
| Key does not belong to the expected portfolio | Check the portfolio selected for the key in the Coinbase Developer Platform. |
| Exchange authentication fails | Use Exchange credentials, including the Exchange passphrase, rather than a CDP key. Check that production and sandbox credentials are not mixed. |

Do not log raw SDK errors, because some can contain authenticated request details. The checker prints only the HTTP status or a local validation message and a suggested fix.

## Frequently asked questions {#faq}

### Does the Coinbase API need an API key?

No key is needed for public market data such as prices, order books and candles from the public methods of CBAdvancedTradeClient. Account balances, order management and private WebSocket streams require credentials.

### Should I choose ECDSA or Ed25519 for a Coinbase API key?

Choose ECDSA. Coinbase recommends ECDSA (ES256 on the P-256 curve) for Coinbase App and Advanced Trade SDK integrations. The default Ed25519 signature algorithm offered for general CDP keys is not the right choice for this SDK.

### Does a Coinbase API key have a passphrase?

Coinbase Developer Platform keys for Advanced Trade and Coinbase App do not use a passphrase. Coinbase Exchange keys require a separate key, secret and passphrase.

### Why does my Coinbase PEM private key fail to load?

The complete key must include its header, footer and line breaks. Store the key in a protected file or use escaped line breaks in a quoted environment variable. The local command checks the format without sending a request.

### Can I use the Coinbase sandbox to check a live API key?

No. The Advanced Trade sandbox returns static mock responses and cannot validate live credentials. Use a read-only production key to verify access without placing orders.

### How do I revoke a Coinbase API key?

Remove the key from Secret API Keys in the Coinbase Developer Platform. For Coinbase Exchange, manage the key in the Exchange API settings. If a key has leaked, remove it immediately before deploying a replacement.

## Complete Coinbase API key program {#complete-program}

::: details Save as coinbase-api-key.mts

<<< @/../examples/coinbase-api-key.ts

:::

## Related Coinbase API guides {#next-steps}

- [Coinbase API in Node.js and TypeScript](/guides/coinbase-api-nodejs)
- [Coinbase authentication](/guides/authentication)
- [Coinbase sandboxes](/guides/testing-environments)
- [Coinbase API orders](/guides/orders)
- [Coinbase error handling](/guides/errors)
- [Connect AI agents with a read-only Coinbase MCP server](/guides/coinbase-mcp-server)
- [Hyperliquid API wallets](https://docs.siebly.com/hyperliquid/guides/api-key.html)
- [Binance API key setup](https://docs.siebly.com/binance/guides/api-key.html)
- [Coinbase SDK overview on Siebly.com](https://siebly.com/sdk/coinbase/)
- [Coinbase JavaScript SDK on Siebly.io](https://siebly.io/sdk/coinbase/javascript)
