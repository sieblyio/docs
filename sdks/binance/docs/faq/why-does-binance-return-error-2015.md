---
title: "Why does Binance return error -2015?"
titleTemplate: ":title | Binance SDK FAQ | Siebly Docs"
description: "Binance error -2015 means invalid API key, IP or permissions for the action. Check the key, the IP allow list and the key permissions, with a short Node.js check using the binance SDK."
sidebar: false
prev: false
next: false
faq:
  - q: "Why does Binance return error -2015?"
    a: "Binance returns -2015, Invalid API-key, IP, or permissions for action, when it does not accept the API key for that request. The cause is one of three things: the key is wrong or belongs to a different environment, the IP address you call from is not on the key's allow list, or the key lacks the permission the call needs."
---

# Why does Binance return error -2015?

Binance returns `-2015`, "Invalid API-key, IP, or permissions for action", when it does not accept the API key for that request. The cause is one of three things: the key is wrong or belongs to a different environment, the IP address you call from is not on the key's allow list, or the key lacks the permission the call needs.

With the [`binance`](https://www.npmjs.com/package/binance) SDK the rejection arrives as a thrown error. Its `code` field holds `-2015` and its `message` holds the Binance text.

## Check the key and its environment

- Log the length of the key your process loaded. A stray space, a newline from copying, or an environment variable that did not load all produce a rejected key.
- Use a key that matches the endpoint. Production, Spot Testnet and demo trading each issue their own keys, so a Testnet key fails on production and the reverse is also true. Set `testnet: true` or `demoTrading: true` only for keys made in those environments. See [Testnet and demo trading](/guides/testing-environments).
- Use a key created on the same Binance site you call.
- Check that the key still exists in API Management. A deleted or regenerated key stops working straight away.

A malformed key value returns `-2014` instead, so a `-2015` response means the format was accepted and the key was not.

## Check the IP address

If the key has IP restrictions, every request has to come from a listed address. A new deployment, a different container host, a VPN or a proxy can all change the address Binance sees. Add the outbound address your server really uses. If you need a fixed address, route requests through a proxy with a stable IP. See [Proxies](/guides/proxies).

## Check the permissions

Each call needs the matching permission on the key: reading for account queries, Spot and margin trading for Spot orders, and futures for futures calls. A futures permission also needs a futures account on Binance. Binance limits an HMAC key with no IP restriction to reading, so a trading call returns `-2015` until you add an IP restriction or use a self-generated key. Binance's [guide to creating API keys](https://www.binance.com/en/support/faq/how-to-create-api-keys-on-binance-360002502072) lists the permission rules.

## Let the SDK tell you what the key allows

This example makes an account read. If Binance answers `-2015`, it asks Binance for the key's permissions with `getApiKeyPermissions()`:

<<< @/../examples/check-key-permissions.ts

Read the result like this:

- If `getApiKeyPermissions()` also fails, Binance is rejecting the key or the IP address. Work through the key and IP checks above.
- If it succeeds, compare the flags with the call that failed. Enable the missing permission in API Management and try again.
- Spot, USD-M futures and COIN-M futures are separate products with separate clients (`MainClient`, `USDMClient` and `CoinMClient`). Test with the client for the product you trade.

## Similar errors

- `-1022`: the signature did not match. Check the secret. See [authentication](/guides/authentication).
- `-1021`: the timestamp fell outside the receive window. See [signing and timestamps](/guides/authentication#signing-and-timestamps).

## Related guides

- [How do I get a Binance API key and use it in Node.js?](/faq/how-do-i-get-a-binance-api-key-and-use-it-in-nodejs)
- [API key setup with the SDK](/guides/api-key)
- [Binance API errors in the SDK](/guides/errors)
- [Binance API -2015 checklist on the Siebly blog](https://blog.siebly.io/binance-api-2015-invalid-api-key-ip-permissions-nodejs/)
- [Binance's error code reference](https://developers.binance.com/docs/binance-spot-api-docs/errors)
- [More Binance SDK questions](/faq/)
