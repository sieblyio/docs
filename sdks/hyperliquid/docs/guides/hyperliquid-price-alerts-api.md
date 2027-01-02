---
title: "Hyperliquid Price Alerts API in TypeScript: WebSocket and Webhooks"
titleTemplate: ":title | Siebly Docs"
description: "Create Hyperliquid price alerts in TypeScript with @siebly/hyperliquid-api. Monitor thresholds and percentage changes across perpetual, Spot and HIP-3 markets, save alerts and send webhooks."
faq:
  - q: "How do I create Hyperliquid price alerts with an API?"
    a: "Read initial prices with `RestClient.getAllMids()` and subscribe to `bbo` updates with the `@siebly/hyperliquid-api` WebSocket client. Compare each mid price with your alert rules."
  - q: "Do Hyperliquid price alerts need an API key?"
    a: "No. This program uses public Hyperliquid market data without a wallet or API key."
  - q: "Can I monitor Hyperliquid Spot and HIP-3 price alerts?"
    a: "Yes. Pass Spot pairs such as `HYPE/USDC` or HIP-3 markets in the format `dex:market`."
  - q: "Can Hyperliquid price alerts be sent to a webhook?"
    a: "Yes. Set `ALERT_WEBHOOK_URL` to send each alert as a JSON HTTP POST request to your own service."
---

# Hyperliquid Price Alerts API in TypeScript: WebSocket and Webhooks

Build Hyperliquid price alerts in TypeScript with [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), from the same maintainers as the popular `binance`, `bybit-api` and `okx-api` SDKs. This [Siebly](https://siebly.com/) program monitors several markets for price thresholds and percentage movements, saves alerts and sends optional webhooks.

## Install the Hyperliquid TypeScript SDK {#install}

Use Node.js 24 or later:

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-price-alerts-api.mts`. The program reads public market data. It needs no API key or wallet and does not place orders.

## Create Hyperliquid price alerts {#rules}

```sh
node hyperliquid-price-alerts-api.mts --rule "BTC>=100000" --rule "ETH<=2000" --rule "HYPE~2"
```

| Rule | Trigger |
| --- | --- |
| `BTC>=100000` | The BTC mid price is at or above 100,000 |
| `ETH<=2000` | The ETH mid price is at or below 2,000 |
| `HYPE~2` | The HYPE mid price moves at least 2% up or down from its initial price |

Quote each rule because shells interpret `>` and `<` as redirection. You can monitor up to 20 rules in one process.

The program calls `RestClient.getAllMids()` to read initial prices. It then subscribes to the `bbo` WebSocket stream for each market and calculates the midpoint between the best bid and best offer. Updates with an empty side of the book are ignored. If no WebSocket update arrives for 30 seconds, the program reads prices through REST every 15 seconds until the stream resumes.

Each rule triggers once by default. If a threshold is already met when the program starts, the rule triggers immediately. The process exits when every rule has triggered and pending alerts have been delivered.

## Check Hyperliquid price alert rules {#check}

```sh
node hyperliquid-price-alerts-api.mts --check --rule "BTC>=100000" --rule "HYPE~2"
```

`--check` prints the current prices and whether each threshold is met, then exits. It does not send notifications. Percentage rules have no initial comparison until monitoring starts, so their `matched` value is `null` in this mode.

## Monitor Hyperliquid Spot and HIP-3 markets {#markets}

```sh
node hyperliquid-price-alerts-api.mts --rule "HYPE/USDC>=50" --rule "xyz:TSLA>=300" --seconds 300
```

`RestClient.resolveAsset()` and `RestClient.nameToCoin()` convert market names to the identifiers used by Hyperliquid. Use a pair name for Spot and the DEX name followed by a colon for a HIP-3 perpetual market deployed by another DEX. Replace `xyz:TSLA` with a HIP-3 market that is currently available.

## Repeat alerts and set a cooldown {#repeat}

```sh
node hyperliquid-price-alerts-api.mts --rule "BTC>=100000" --rule "ETH~1" --repeat --cooldown 60
```

With `--repeat`, a threshold alert triggers again only after the price moves back across the threshold and crosses it again. A percentage alert uses the notified price as its new baseline. The default cooldown is 60 seconds per rule. A threshold crossing during the cooldown does not send a notification. Set `--cooldown 0` to disable the cooldown.

Use `--seconds` to stop after a fixed number of seconds, or press Ctrl+C. The default value, 0, runs until the alerts finish or you stop the process.

## Save Hyperliquid alerts and send webhooks {#webhooks}

```sh
node hyperliquid-price-alerts-api.mts --rule "SOL~1" --log alerts/sol.jsonl --repeat
```

Every alert is printed as a JSON line. `--log` also appends it to a file. Each alert contains the UTC time, network, rule number, market, condition, threshold, current price, baseline price and percentage change from the baseline.

To send the same JSON to your own notification service, set `ALERT_WEBHOOK_URL` before starting the program:

```sh
export ALERT_WEBHOOK_URL="https://example.com/hyperliquid-alerts"
node hyperliquid-price-alerts-api.mts --rule "BTC>=100000"
```

Replace the example address with your own endpoint. The program sends an HTTP POST request with a ten-second timeout. Use HTTPS; HTTP is allowed only for local testing. Keep webhook URLs private because they can contain access tokens. Alerts are delivered in order, and a failed delivery is reported without retrying.

## Test Hyperliquid price alerts on testnet {#testnet}

```sh
node hyperliquid-price-alerts-api.mts --testnet --rule "ETH~1" --seconds 60
```

Add `--testnet` to use Hyperliquid Testnet for both REST requests and WebSocket subscriptions.

## Frequently asked questions {#faq}

### How do I create Hyperliquid price alerts with an API?

Read initial prices with `RestClient.getAllMids()` and subscribe to `bbo` updates with the `@siebly/hyperliquid-api` WebSocket client. Compare each mid price with your alert rules.

### Do Hyperliquid price alerts need an API key?

No. This program uses public Hyperliquid market data without a wallet or API key.

### Can I monitor Hyperliquid Spot and HIP-3 price alerts?

Yes. Pass Spot pairs such as `HYPE/USDC` or HIP-3 markets in the format `dex:market`.

### Can Hyperliquid price alerts be sent to a webhook?

Yes. Set `ALERT_WEBHOOK_URL` to send each alert as a JSON HTTP POST request to your own service.

## Complete program {#complete-program}

<<< @/../examples/hyperliquid-price-alerts-api.ts

## Related guides {#related}

- [Hyperliquid price API](/guides/hyperliquid-price-api): read current Hyperliquid prices.
- [Hyperliquid WebSocket API](/guides/websocket-api): subscribe to more market data streams.
- [Hyperliquid webhooks](/guides/hyperliquid-webhooks): connect Hyperliquid to other services.
- [Siebly exchange SDKs](https://siebly.io/): work with Hyperliquid and nine other exchanges.

## Crypto price alerts across 10 exchanges {#crypto-price-alerts-api}

To monitor median prices and price differences across Hyperliquid and nine other exchanges, see the [crypto price alerts API guide](/guides/crypto-price-alerts-api).
