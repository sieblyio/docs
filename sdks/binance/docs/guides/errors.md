---
title: "Binance API errors in the SDK"
description: "Read Binance API errors, HTTP failures and transport problems in the SDK, including HTTP 429 rate-limit responses."
---

# Binance API errors in the SDK

## HTTP and transport failures

REST requests reject on HTTP and transport failures. With the default `parseExceptions` setting, a Binance HTTP error can expose `code`, `message`, `body` and `headers`. `code` is the Binance error code, not necessarily the HTTP status.

Connection failures can have a different shape. Check fields before reading them; thrown values may not be `Error` instances.

## Keep original transport errors

Set `parseExceptions: false` in the first constructor argument to retain the Axios error and its HTTP response status.

## Log useful fields

Log the operation, symbol, HTTP status and Binance error code when available. Whole errors can include credentials or signatures in request URLs and configuration.

## Decide what to retry

Correct validation, signature and permission failures before retrying. Limit retries for reads and apply backoff. A timeout after submitting an order does not prove rejection. Use matching private events to resolve it, and fall back to a targeted REST query if the outcome remains unclear. See [order recovery](/guides/production#resolve-uncertain-order-outcomes) before resubmitting.

For the common `-2015` key, IP and permissions error, see [Why does Binance return error -2015?](/faq/why-does-binance-return-error-2015)

See [Production usage](/guides/production) and [Binance's error reference](https://developers.binance.com/docs/binance-spot-api-docs/errors).
