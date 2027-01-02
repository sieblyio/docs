---
title: "Hyperliquid API errors: diagnose and handle rejected orders in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Diagnose Hyperliquid API errors in TypeScript and Node.js. Check order precision, API wallets, batch rejections, rate limits, timeouts and WebSocket subscriptions with @siebly/hyperliquid-api."
faq:
  - q: "Does the Hyperliquid API return numeric error codes?"
    a: "Most Hyperliquid rejections are text messages. The SDK also exposes exchangeCode when Hyperliquid includes a numeric code in an Unexpected error message. Some rejections return HTTP 200, so check both thrown errors and individual order statuses."
  - q: "Why did my Hyperliquid order fail when the API returned HTTP 200?"
    a: "A successful batch can contain an error for an individual order in response.data.statuses. A top-level response with status err also causes the SDK to throw HyperliquidApiError, even with HTTP 200."
  - q: "Should I resend a Hyperliquid order after a timeout?"
    a: "First look up the order using the client order ID saved before submission. The original order may have reached Hyperliquid. If the lookup returns unknownOid, check again and review account orders and fills before deciding whether to create a replacement."
  - q: "Do I need a private key to diagnose Hyperliquid API errors?"
    a: "No. The check, account and websocket commands use public data. Only sending or cancelling orders requires an API wallet key."
---

# Hyperliquid API errors in TypeScript {#error-handling}

Handle rejected request promises with `try` / `catch`. Streaming clients also report failures through the `exception` event.

| Failure | Where to handle it |
| --- | --- |
| An HTTP request or top-level API rejection | Catch the request promise. |
| A WebSocket request failure | Catch the request promise; observe connection events as well. |
| A subscription or connection failure | Catch `subscribe()` failures and listen for `exception`. |
| An individual rejected order | Inspect each entry in the successful action response. |

## HTTP requests

`RestClient` throws `HyperliquidApiError` for HTTP transport failures and top-level Hyperliquid responses with `status: 'err'`.

<<< @/../examples/request-errors.ts

| Property | Meaning |
| --- | --- |
| `message` | The error message from the API or HTTP client. |
| `status` | HTTP status, if a response was received. An API error can still have HTTP status `200`. |
| `code` | Transport error code, when supplied by the HTTP client. |
| `response` | Response body, when available. |
| `cause` | Original error, when available. |

Configuration and input errors can use other types, so keep a fallback in the error handler. HTTP requests are not retried automatically.

[HyperliquidApiError reference](/api/classes/HyperliquidApiError)

## WebSocket requests and subscriptions

`HyperliquidWebSocketError` represents transport and protocol failures, including connection errors, request timeouts and error responses to WebSocket POST requests. An Exchange action response with `status: 'err'` instead rejects with `HyperliquidApiError`. Catch both types when using `WebsocketAPIClient`, and register an `exception` listener for connection and protocol events.

Handle rejected `subscribe()` promises and subsequent `exception` events. The server acknowledges subscriptions through `response`. The [subscription example](/guides/websockets#subscribe-to-mid-prices) shows the handlers.

Reconnection restores subscriptions without replaying requests. After a timeout or disconnect during an action, [check its outcome before resubmitting](/guides/production#check-an-order-after-a-timeout).

[HyperliquidWebSocketError reference](/api/classes/HyperliquidWebSocketError) · [WebsocketExceptionEvent](/api/interfaces/WebsocketExceptionEvent)

## Order results

A successful request can contain rejected individual orders. Inspect each entry in `response.data.statuses` returned by `submitOrder()`: an entry can be `resting`, `filled` or `error`.

[`submitOrder()`](/api/classes/RestClient#submitorder) · [`OrderResponseData`](/api/interfaces/OrderResponseData)

## Common rejection messages

Hyperliquid reports most rejections as text. Match on the stable words, because several messages include an address or a value.

### Whole request rejected

These arrive as a top-level `status: 'err'`, so `submitOrder()` and the other Exchange methods reject with `HyperliquidApiError`. The HTTP status is still `200`.

| Message starts with | Usual cause | What to check |
| --- | --- | --- |
| `User or API Wallet 0x... does not exist.` | The signature recovered to an address Hyperliquid does not know. | The private key belongs to the main wallet or an approved API wallet on the same network (mainnet and testnet approvals are separate), the API wallet has not expired, and `accountAddress` is the main account. A wallet that has never deposited on that network also gives this error. |
| `Must deposit before performing actions.` | The account exists but has never deposited. | Deposit on the network you are calling. |

Some payload problems are caught before matching and reject the whole batch with one message, for example an order priced too far from the reference price. With a batch, treat that single error as applying to every order in it.

### Individual orders rejected

These arrive in a successful response: the matching entry in `response.data.statuses` has an `error` string instead of `resting` or `filled`.

| Message | What to check |
| --- | --- |
| `Price must be divisible by tick size.` | At most 5 significant figures and at most `6 - szDecimals` decimals for perps (`8 - szDecimals` for spot). Whole-number prices are always valid. |
| `Order must have minimum value of $10.` | Price multiplied by size is below the minimum. Spot orders use the quote token instead of `$`. |
| `Insufficient margin to place order.` | Available margin on the account or sub-account that places the order. |
| `Reduce only order would increase position.` | The side and size of a `reduceOnly` order against the current position. |
| `Post only order would have immediately matched, bbo was ...` | A `postOnly` price that crosses the book. |
| `Order could not immediately match against any resting orders.` | An IOC order with no liquidity at its price. |
| `Invalid TP/SL price.` | The trigger price relative to the order side. |
| `Order price too far from oracle` | Prices far from the oracle price. |

```ts
const result = await client.submitOrder(/* ... */);
if (result.status === 'ok') {
  result.response.data.statuses.forEach((status, index) => {
    if ('error' in status) {
      console.error(`Order ${index} rejected:`, status.error);
    }
  });
}
```

Hyperliquid's [error responses](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/error-responses) page lists every order and cancel error.

For HTTP 429 retries and request budgeting, use the [Hyperliquid rate limiter program](/guides/rate-limits#rate-limiter-program).

## Diagnose Hyperliquid API errors with a complete program {#error-diagnostics}

The [Hyperliquid error diagnostics program](#complete-error-diagnostics) checks an order before sending it and explains errors returned by the Hyperliquid API. Install the [Hyperliquid TypeScript SDK](https://siebly.io/sdk/hyperliquid/javascript) in a project that uses Node.js 24 or later:

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-error-diagnostics.mts`. The following commands read public Mainnet data and send no orders:

```sh
node hyperliquid-error-diagnostics.mts check --coin BTC --side buy --price 49000 --size 0.001 --mode post-only
node hyperliquid-error-diagnostics.mts check --coin HYPE/USDC --side buy --price 1 --size 1
node hyperliquid-error-diagnostics.mts explain "Insufficient margin to place order."
```

Adjust the price to the current market. The second command deliberately uses an order worth less than 10 USDC. The checker returns separate `errors` and `warnings` arrays and exits with status 1 when it finds an error.

## Check Hyperliquid prices, sizes and order conditions {#check-orders}

`checkOrder()` calls `resolveAsset()` to read the market's size decimals. Perpetual prices allow at most `6 - szDecimals` decimal places; Spot prices allow `8 - szDecimals`. Non-integer prices can have at most five significant figures. If the price or size is invalid, the report includes `suggestedPrice` or `suggestedSize`. The program never changes the order itself.

It then reads the order book with `getOrderBook()`. For a post-only order, a buy price at or above the best ask, or a sell price at or below the best bid, is an error. For an IOC order that would not immediately match, it reports a warning.

Add `--account` with a public address to check the account as well:

```sh
node hyperliquid-error-diagnostics.mts check --coin BTC --side sell --price 52000 --size 0.001 --reduce-only --account 0x1111111111111111111111111111111111111111
node hyperliquid-error-diagnostics.mts check --testnet --coin BTC --side buy --price 1000 --size 0.02
```

For perpetuals, the program reads positions through `getPerpAccountSummary()` and trading limits through `getActiveAssetData()`. HIP-3 markets such as `xyz:AAPL` use the DEX prefix to select the account state. These checks use a snapshot, so prices and balances can change before an order reaches the exchange.

## Check Hyperliquid API wallets and request limits {#check-account}

```sh
node hyperliquid-error-diagnostics.mts account --account 0x1111111111111111111111111111111111111111
```

This command calls `getUserRole()`, `getExtraAgents()` and `getUserRateLimit()`. If you pass an API wallet address, it identifies the main account to use as `accountAddress`. The output lists each approved API wallet, its expiry and the account's request counts. See [Hyperliquid API keys](/guides/api-key) to approve or rotate a wallet.

Add `--testnet` to run any read-only command on Testnet. Mainnet and Testnet have separate accounts and wallet approvals.

## Handle rejected orders in a Hyperliquid batch {#submit-batch}

Create `orders.json`:

```json
[
  {"coin": "BTC", "side": "buy", "price": "49000", "size": "0.001", "mode": "post-only"},
  {"coin": "ETH", "side": "buy", "price": "1500", "size": "0.01", "mode": "post-only"}
]
```

The `submit` command uses Testnet by default. Run it without `--execute` to preview the batch:

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
node hyperliquid-error-diagnostics.mts submit --file orders.json
```

To send orders, save your Testnet API wallet key in a private `.env` file as `HYPERLIQUID_API_WALLET_KEY`, keep your account address in `HYPERLIQUID_ACCOUNT_ADDRESS`, and add `.env` to `.gitignore`. Use a dedicated, expiring API wallet with minimum permissions. Keep the key on your server, restrict access with strict IP whitelists wherever supported, and disable withdrawals. Never put a private key in browser code.

```sh
node --env-file=.env hyperliquid-error-diagnostics.mts submit --file orders.json --execute --journal orders-journal.json
```

The program accepts up to 20 orders. If any order fails its local checks, it sends none of them. Before sending, it writes a journal containing a new client order ID for every order. The journal is created with permissions `0600`, and the program refuses to overwrite an existing journal.

| Result | Meaning |
| --- | --- |
| `resting` or `filled` | The exchange accepted that order. An IOC order marked `filled` may still be a partial fill; compare `filledSize` with the requested size. |
| `rejected` | The exchange returned an error. `diagnosis` gives the category and a suggested check. |
| `unknown` | The program could not determine the result. It looks up the saved client order IDs. |

If a batch returns a single error for several orders, the program applies that error to the whole batch. Any other mismatch in the number of statuses marks the orders as unknown.

Use `--mainnet` only with a Mainnet account and its corresponding API wallet.

## Recover after a Hyperliquid timeout {#recover-timeout}

`readWithRetry()` retries read requests up to three times for network failures, HTTP 408, HTTP 429 and server errors. Each delay doubles, with a small random addition. Invalid input and order rejections are not retried.

The program sends a signed batch only once. If the request fails, it checks the journal's client order IDs through `getOrderStatus()`. You can repeat these lookups later; `lookup` and `cancel` read the network from the journal:

```sh
node hyperliquid-error-diagnostics.mts lookup --journal orders-journal.json
node hyperliquid-error-diagnostics.mts cancel --journal orders-journal.json
node --env-file=.env hyperliquid-error-diagnostics.mts cancel --journal orders-journal.json --execute
```

The cancellation preview lists orders from that journal that are still open. Only `--execute` sends the cancellation, using each order's client order ID. If a lookup returns `unknownOid` after a timeout, wait and check again before replacing the order, because the original request could still be in transit.

## Diagnose Hyperliquid WebSocket errors {#diagnose-websocket}

```sh
node hyperliquid-error-diagnostics.mts websocket --coin BTC --seconds 5
node hyperliquid-error-diagnostics.mts websocket --testnet --coin ETH --seconds 5
```

The program sends a read-only order book request with `WebsocketAPIClient`, then opens a `trades` subscription with `WebsocketClient`. It reports the subscription acknowledgement, the number of trades received and the current REST mid price. Receiving no trades during a short test is normal for a quiet market.

This diagnostic disables automatic reconnection so that it can report a closed connection. An unrecognised market name can cause Hyperliquid to close the WebSocket. Resolve display names with `nameToCoin()` before subscribing: the Spot pair `HYPE/USDC`, for example, resolves to a name such as `@107`.

## Frequently asked questions {#faq}

### Does the Hyperliquid API return numeric error codes?

Most Hyperliquid rejections are text messages. The SDK also exposes exchangeCode when Hyperliquid includes a numeric code in an Unexpected error message. Some rejections return HTTP 200, so check both thrown errors and individual order statuses.

### Why did my Hyperliquid order fail when the API returned HTTP 200?

A successful batch can contain an error for an individual order in response.data.statuses. A top-level response with status err also causes the SDK to throw HyperliquidApiError, even with HTTP 200.

### Should I resend a Hyperliquid order after a timeout?

First look up the order using the client order ID saved before submission. The original order may have reached Hyperliquid. If the lookup returns unknownOid, check again and review account orders and fills before deciding whether to create a replacement.

### Do I need a private key to diagnose Hyperliquid API errors?

No. The check, account and websocket commands use public data. Only sending or cancelling orders requires an API wallet key.

## Complete Hyperliquid error diagnostics program {#complete-error-diagnostics}

<<< @/../examples/hyperliquid-error-diagnostics.ts

## Related Hyperliquid troubleshooting guides {#next-steps}

- [Place, modify and cancel Hyperliquid orders](/guides/orders)
- [Handle Hyperliquid rate limits](/guides/rate-limits)
- [Test with the Hyperliquid Testnet API](/guides/testing-environments)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Crypto trading API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
