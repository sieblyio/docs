---
title: "Hyperliquid API Testing: Unit Tests and Mocking in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Test Hyperliquid API integrations in TypeScript and Node.js. Mock market data, HTTP errors and order responses, run offline unit tests in GitHub Actions, and check live Testnet data."
faq:
  - q: "How do I unit test an application that uses the Hyperliquid API?"
    a: "Pass a client to your application functions. In tests, create a RestClient with customFetchFn to return fixed API responses, or pass a typed mock containing only the SDK methods your function uses."
  - q: "Can I test the Hyperliquid API without a wallet?"
    a: "Yes. The offline tests use a mock transport and a mock order client. They need no wallet, private key or network connection."
  - q: "What is the difference between mocked tests and Hyperliquid Testnet?"
    a: "Mocked tests return repeatable responses, including rate limits and rejected orders. Testnet is the exchange's separate test environment and verifies the live connection and exchange behaviour."
  - q: "How do I run Hyperliquid API tests in CI?"
    a: "Run node hyperliquid-api-testing.ts test in your continuous integration workflow. The command exits with a non-zero status if any test fails and can write a JSON or JUnit XML report."
---

# Hyperliquid API Testing: Unit Tests and Mocking in TypeScript

Test your **Hyperliquid API** integration with repeatable unit tests before connecting it to the live exchange. This guide uses [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), the Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/sdk/hyperliquid/javascript), and the assertion library built into Node.js.

The example covers public market data, HIP-3 markets, malformed responses, HTTP errors, timeouts and order results. Unlike the [record and replay workflow](/clients#record-replay-hyperliquid), which saves live responses for later use, these tests define their own responses so you can reproduce specific success and failure cases on every run.

## Install and run Hyperliquid API tests {#install}

Use Node.js 24 or later.

```sh
mkdir hyperliquid-api-testing
cd hyperliquid-api-testing
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-api-testing.ts` and run it:

```sh
node hyperliquid-api-testing.ts test
node hyperliquid-api-testing.ts list
node hyperliquid-api-testing.ts test --filter orders
node hyperliquid-api-testing.ts test --filter errors
```

The default command runs 18 offline tests. `--filter` runs the tests whose names contain the given text, ignoring case. The process exits with status `1` if a test fails.

## Mock Hyperliquid API responses {#mock}

Create a `RestClient` with `customFetchFn`. The SDK sends its normal requests to this function, and the function returns the response you choose. This lets a test exercise the SDK's request and response handling without contacting the exchange.

Save the following as `mock-prices.mts`:

```typescript
import assert from 'node:assert/strict';
import { mockHyperliquid, readQuote } from './hyperliquid-api-testing.ts';

const mock = mockHyperliquid({
  allMids: () => ({ BTC: '62000' }),
});

const quote = await readQuote(mock.client, 'BTC');
assert.equal(quote.mid, 62000);
assert.equal(mock.count('allMids'), 1);
console.log(quote);
```

```sh
node mock-prices.mts
```

Each call to `mockHyperliquid()` creates a separate client and request log. Override only the request types relevant to your test; the other requests use default fixtures. The default fixtures include the market metadata that the SDK requests to resolve a coin name before reading an order book.

Handlers receive the parsed request body and the abort signal. Return a JSON value for an HTTP 200 response, or return `{ status, body }` to set another HTTP status. The mock throws an error for an unexpected request, which helps you find additional API calls made by the code under test. It also rejects signed actions.

During the offline tests, the program replaces `globalThis.fetch` with a function that throws, and restores it afterwards. The mocked SDK clients use their own `customFetchFn` throughout.

## Make application code testable {#design}

`readQuote()` accepts `Pick<RestClient, 'getAllMids' | 'getOrderBook'>`. A real `RestClient` satisfies this type, and so does a test object that implements those two methods. The same pattern is used for orders with `submitLimitOrder()` and `getOrderStatus()`.

Keep the client outside the application function and pass it in as an argument. Your application can then create one real client at startup, while each test supplies its own mock.

## Test Hyperliquid rate limits, errors and timeouts {#errors}

```sh
node hyperliquid-api-testing.ts test --filter errors
```

| Scenario | Mock behaviour | Expected result |
| --- | --- | --- |
| Rate limit | Return HTTP 429 | `MarketDataError` with `retryable: true` |
| Server error | Return HTTP 500 or 503 | `MarketDataError` with `retryable: true` |
| Invalid request | Return HTTP 400 | `MarketDataError` with `retryable: false` |
| Recovery | Fail once, then return a valid price | The next read returns the new price |
| Connection failure | Throw an error from the transport | The original error reaches the caller |
| Timeout | Wait until the request is aborted | The SDK aborts the request after 50 ms |
| Empty order book | Return no bids or asks | Bid, ask and spread are `null` |

Marking an error as retryable does not send another request. The tests also check that a failed market data request is sent only once. If you add retries to read requests, delay them and limit the number of attempts. See [Hyperliquid API rate limits](/guides/rate-limits) and [error handling](/guides/errors).

## Test Hyperliquid orders without placing them {#orders}

The order tests use a typed mock of `submitLimitOrder()` and `getOrderStatus()`. They record the submitted request and return a controlled result.

```typescript
import assert from 'node:assert/strict';
import type { RestClient } from '@siebly/hyperliquid-api';
import { placeLimitOrder } from './hyperliquid-api-testing.ts';

const client: Pick<RestClient, 'submitLimitOrder' | 'getOrderStatus'> = {
  async submitLimitOrder() {
    return {
      status: 'ok',
      response: {
        type: 'order',
        data: { statuses: [{ error: 'Post only order would have matched' }] },
      },
    };
  },
  async getOrderStatus() {
    return { status: 'unknownOid' };
  },
};

const result = await placeLimitOrder(client, {
  symbol: 'BTC',
  side: 'buy',
  price: '60000',
  size: '0.001',
  postOnly: true,
  clientOrderId: '0x00000000000000000000000000000001',
});

assert.deepEqual(result, {
  state: 'rejected',
  reason: 'Post only order would have matched',
});
```

An HTTP response can succeed while an individual order is rejected. `placeLimitOrder()` therefore checks both the top-level status and the first entry in `response.data.statuses`.

If submitting an order loses its connection, the exchange may already have received it. The function returns `unknown` and retains the client order ID. `resolvePlacement()` looks up that ID and does not submit the order again. An `unknownOid` result means the lookup did not find the order; check again and review account updates before deciding what to do.

These mock order tests verify your application's handling of results. They do not test signing or execution by the exchange. Use [Hyperliquid Testnet](/guides/testing-environments) for that. When you later use a real API wallet, grant only the minimum permissions required. Use strict IP whitelists wherever the exchange or your hosting infrastructure supports them, and restrict network access to the server that stores the key.

## Save test reports and run tests in GitHub Actions {#ci}

```sh
node hyperliquid-api-testing.ts test --report test-results.json
node hyperliquid-api-testing.ts test --report test-results.xml --format junit
```

The JSON report contains each test's name, result, duration and any error message. The JUnit report lets CI systems display individual test failures.

Create `.github/workflows/hyperliquid-tests.yml`:

```yaml
name: Hyperliquid API tests

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - run: node hyperliquid-api-testing.ts test --report test-results.xml --format junit
```

Commit the test program and `package-lock.json` so that `npm ci` installs the locked dependencies. This workflow runs only the offline tests and needs no repository secrets.

## Add a read-only live Hyperliquid check {#live}

```sh
node hyperliquid-api-testing.ts live --coin BTC
node hyperliquid-api-testing.ts live --coin ETH --mainnet
```

`live` uses the same `readQuote()` function against the real API. It defaults to Testnet and reads Mainnet with `--mainnet`. It checks that the mid price is positive and that the best ask is not below the best bid when both sides exist. Run live checks separately from offline tests, since live results depend on the network and current market data. This command never places an order.

## Frequently asked questions {#faq}

### How do I unit test an application that uses the Hyperliquid API?

Pass a client to your application functions. In tests, create a `RestClient` with `customFetchFn` to return fixed API responses, or pass a typed mock containing only the SDK methods your function uses.

### Can I test the Hyperliquid API without a wallet?

Yes. The offline tests use a mock transport and a mock order client. They need no wallet, private key or network connection.

### What is the difference between mocked tests and Hyperliquid Testnet?

Mocked tests return repeatable responses, including rate limits and rejected orders. Testnet is the exchange's separate test environment and verifies the live connection and exchange behaviour.

### How do I run Hyperliquid API tests in CI?

Run `node hyperliquid-api-testing.ts test` in your continuous integration workflow. The command exits with a non-zero status if any test fails and can write a JSON or JUnit XML report.

## Complete Hyperliquid API testing program {#complete-program}

<<< @/../examples/hyperliquid-api-testing.ts

## Related Hyperliquid API guides {#related}

- [Hyperliquid Testnet API](/guides/testing-environments)
- [Hyperliquid API errors](/guides/errors)
- [Hyperliquid API orders](/guides/orders)
- [Hyperliquid API with Docker](/guides/hyperliquid-docker)
- [Coinbase Options API](https://docs.siebly.com/coinbase/guides/coinbase-options-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
