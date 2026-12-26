---
title: "Coinbase TypeScript & JavaScript SDK for Node.js"
description: "Open-source Coinbase TypeScript and JavaScript SDK for Node.js (coinbase-api). Typed REST and WebSocket clients for Advanced Trade and Global derivatives APIs."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# Coinbase TypeScript & JavaScript API SDK

[`coinbase-api`](https://www.npmjs.com/package/coinbase-api) provides typed TypeScript and JavaScript clients for Coinbase Advanced Trade REST APIs and WebSockets. Start with public market data, then add account access and order management.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

The [Node.js quickstart](/getting-started) reads a public Bitcoin price without credentials.

## Choose a client

<!--@include: ./clients.md#client-list-->

Coinbase's API families have different accounts, credentials and protocols. The main walkthroughs use **Advanced Trade spot**. For international derivatives, use the [Global client and guides](/products/global); US futures (CFM) remain on `CBAdvancedTradeClient`.

## Next steps

- [Read market data](/guides/market-data) or [subscribe to updates](/guides/websockets).
- [Configure credentials](/guides/authentication) and [manage orders](/guides/orders).
- [Observe private account updates](/guides/private-streams).
- [Choose another Coinbase API](/products).
- [Prepare for production](/guides/production) or [browse the reference](/reference).
- [Read the Coinbase SDK FAQ](/faq/) or visit the [Coinbase SDK overview on Siebly.com](https://siebly.com/sdk/coinbase/).
