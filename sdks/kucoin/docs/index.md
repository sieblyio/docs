---
title: "KuCoin TypeScript & JavaScript SDK for Node.js"
description: "Open-source KuCoin TypeScript and JavaScript SDK for Node.js (kucoin-api). Typed REST and WebSocket clients for Spot, margin, futures and Unified Trading Account APIs."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# KuCoin TypeScript & JavaScript API SDK

[`kucoin-api`](https://www.npmjs.com/package/kucoin-api) provides TypeScript and JavaScript clients for KuCoin Spot, margin, futures and Unified Trading Account APIs. Read market data, follow account changes and manage orders through typed REST and WebSocket methods.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

Follow the [Node.js quickstart](/getting-started) to read a public Bitcoin price without credentials. Clients use live services. Read [Testing environments](/guides/testing-environments) before trying order examples.

## Choose a client

<!--@include: ./clients.md#client-list-->

## Next steps

- [Read market data](/guides/market-data) or [stream tickers](/guides/websockets).
- [Read account balances](/guides/authentication) and [subscribe to private updates](/guides/private-streams).
- [Place, amend and cancel Spot orders](/guides/orders).
- [Send WebSocket API requests](/guides/websocket-api).
- [Configure your clients](/guides/configuration), [prepare for production](/guides/production) or [browse the reference](/reference).
- [Read the KuCoin SDK FAQ](/faq/) or visit the [KuCoin SDK overview on Siebly.com](https://siebly.com/sdk/kucoin/).
