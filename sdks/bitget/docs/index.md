---
title: "Bitget TypeScript & JavaScript SDK for Node.js"
description: "Open-source Bitget TypeScript and JavaScript SDK for Node.js (bitget-api). Typed REST, streams and WebSocket trading clients for Unified Trading Account V3 and Classic V2."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# Bitget TypeScript & JavaScript API SDK

[`bitget-api`](https://www.npmjs.com/package/bitget-api) provides TypeScript and JavaScript clients for Bitget Unified Trading Account (UTA) V3 and Classic V2 APIs. Read Spot and futures prices, subscribe to private account updates and manage orders with typed REST and WebSocket methods.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

Start with the [Node.js quickstart](/getting-started), which uses V3 to read a public Bitcoin ticker without credentials. The guides use UTA V3, with [Classic V2 alternatives](/clients) for existing Classic accounts. Examples use production services by default. To use simulated funds, configure [demo trading](/guides/configuration#demo-trading).

## Choose a client

<!--@include: ./clients.md#client-list-->

## Next steps

- [Read public market data](/guides/market-data) or [subscribe to tickers](/guides/websockets).
- [Read UTA or Classic account balances](/guides/authentication) and [subscribe to private updates](/guides/private-streams).
- [Place, amend and cancel a UTA Spot order](/guides/orders).
- [Send UTA WebSocket API commands](/guides/websocket-api).
- Choose a [runtime setup](/compatibility), including [Cloudflare Workers](/environments/cloudflare-workers), or browse the [API reference](/reference).
- [Read the Bitget SDK FAQ](/faq/) or visit the [Bitget SDK overview on Siebly.com](https://siebly.com/sdk/bitget/).
