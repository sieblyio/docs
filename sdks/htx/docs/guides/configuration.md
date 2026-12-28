---
title: "HTX SDK client configuration"
description: "Configure REST timeouts, connection domains, WebSocket options and server-side credentials."
---

# Configuration

REST clients accept SDK options in the first constructor argument and Axios network options in the second. WebSocket clients use their own configuration object.

## REST and WebSocket options

<<< @/../examples/configure-rest.ts

This Node.js example chooses the Spot AWS production routes explicitly. It only constructs clients. `timeout` is an Axios network option, while `keepAlive` enables a Node.js HTTPS agent. Omit Node-only agents in browsers and Workers.

Use `apiKey` and `apiSecret` for private calls. Set credentials independently on every REST or WebSocket client that needs them.

## Domains are not test environments

`SpotClient` defaults to `spotAWS` (`https://api-aws.huobi.pro`). Since v1.2.0, `FuturesClient` defaults to `futures` (`https://api.hbdm.com`). The legacy REST key `futuresAWS` aliases `futures`. Use `baseUrlKey: 'futuresAlt1'` for the alternate Futures REST host. All of these routes use production data.

Spot WebSockets default to `aws`. For Futures, both `wsEnvironment: 'standard'` and `wsEnvironment: 'aws'` use `wss://api.hbdm.com`. If you omit `wsEnvironment`, the WebSocket client can infer it from its own `restOptions.baseUrlKey`. A separate REST client does not affect this choice.

[HTX announced](https://www.htx.com/en-us/support/85051737307873) that `api.hbdm.vn` may become unavailable at any time after 2026-12-30 02:00 UTC. If you set that host explicitly, update each override independently. Use `https://api.hbdm.com` for REST `baseUrl` and `wss://api.hbdm.com` for WebSocket `wsUrl`, keeping the channel path.

The released SDK has no `testnet` or `demoTrading` option. See [Testing without orders](/guides/testing-environments#test-without-placing-orders).

## Time and errors

Synchronize the host clock before troubleshooting signatures. `customTimestampFn` lets a REST integration supply its own timestamp source. `parseExceptions` controls error normalization; see [Error handling](/guides/errors).

Use the [client reference](/reference) for the complete option types.

[Proxies](/guides/proxies) · [Error handling](/guides/errors) · [Production usage](/guides/production)
