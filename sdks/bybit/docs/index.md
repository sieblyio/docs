---
title: "Bybit TypeScript & JavaScript SDK for Node.js"
description: "Open-source Bybit TypeScript and JavaScript SDK for Node.js (bybit-api). Typed V5 REST and WebSocket clients for Spot, perpetuals, options, account queries and order management."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# Bybit TypeScript & JavaScript API SDK

[`bybit-api`](https://www.npmjs.com/package/bybit-api) provides TypeScript and JavaScript clients for Bybit V5 REST and WebSocket APIs, covering market data, account queries and trading.

Start with a public price request, then add account access, orders or streaming updates as needed.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

Follow the [Node.js quickstart](/getting-started) to read a public BTC price. It includes the complete JavaScript program, run command and expected output. No credentials are needed.

## Choose a client

<!--@include: ./clients.md#client-list-->

## Next steps

- [Run your first request](/getting-started).
- [Read an order book](/guides/market-data).
- [Subscribe to live market updates](/guides/websockets).
- [Configure authentication](/guides/authentication).
- [Prepare for production](/guides/production) or [troubleshoot a problem](/guides/troubleshooting).
- [Browse the complete API reference](/reference).
- [Read the Bybit SDK FAQ](/faq/) or visit the [Bybit SDK overview on Siebly.com](https://siebly.com/sdk/bybit/).

For a longer walkthrough, see the [Bybit JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bybit/javascript/tutorial).
