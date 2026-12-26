---
title: "Gate.io TypeScript & JavaScript SDK for Node.js"
description: "Open-source Gate.io TypeScript and JavaScript SDK for Node.js (gateio-api). Typed V4 REST, market streams and WebSocket trading clients for Spot, margin and derivatives."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# Gate.io TypeScript & JavaScript API SDK

[`gateio-api`](https://www.npmjs.com/package/gateio-api) provides TypeScript and JavaScript clients for Gate.io (Gate.com) V4 Spot, margin and derivatives APIs. Read market data, follow account changes and manage orders through typed REST and WebSocket methods.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

Follow the [Node.js quickstart](/getting-started) to read a public Bitcoin price without credentials. Examples use live services by default. For testing with simulated funds, [configure TestNet](/guides/testing-environments).

## Choose a client

<!--@include: ./clients.md#client-list-->

## Next steps

- [Read market data](/guides/market-data) or [stream tickers](/guides/websockets).
- [Read account balances](/guides/authentication) and [subscribe to private updates](/guides/private-streams).
- [Place, amend and cancel Spot orders](/guides/orders).
- [Send WebSocket API requests](/guides/websocket-api).
- [Configure your clients](/guides/configuration), [prepare for production](/guides/production) or [browse the reference](/reference).
- [Read the Gate.io SDK FAQ](/faq/) or visit the [Gate.io SDK overview on Siebly.com](https://siebly.com/sdk/gateio/).
