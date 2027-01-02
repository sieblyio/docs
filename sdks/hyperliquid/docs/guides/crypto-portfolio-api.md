---
title: "Crypto portfolio API in TypeScript: balances across 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto portfolio tracker in TypeScript with Siebly SDKs. Combine Hyperliquid, Binance and eight other exchanges, export balances to JSON and CSV, estimate values in USDC, and export Hyperliquid trade history."
faq:
  - q: "How do I get crypto balances from multiple exchanges in TypeScript?"
    a: "Install the Siebly SDK for each exchange, read each account with its balance method, and map the responses to a common holding type. Use Promise.allSettled so that a failed exchange does not discard the balances returned by the others."
  - q: "Is there a crypto portfolio API that does not need an API key?"
    a: "Hyperliquid returns account balances, portfolio history and fills when you supply the main account address. Reading these fields does not require a private key. The other nine exchanges in this guide require API credentials for private account balances."
  - q: "How do I get Hyperliquid trade history?"
    a: "Call getUserFillsByTime() on RestClient from @siebly/hyperliquid-api with startTime and endTime in Unix milliseconds. Each response contains at most 2,000 fills, and only the 10,000 most recent fills are available."
  - q: "What API key permissions does a crypto portfolio tracker need?"
    a: "Use dedicated read-only API keys on each centralised exchange, disable trading and withdrawals, and restrict every key with a strict IP whitelist. Store the keys on a server or in a local environment file outside version control."
  - q: "Why are some of my exchange balances missing?"
    a: "Each request reads the account types listed in this guide. Separate funding, margin and futures wallets, Hyperliquid perpetual collateral, and Hyperliquid subaccounts are not included in the combined balance totals. Check the failed and skipped lists in portfolio-snapshot.json as well."
---

# Crypto portfolio API in TypeScript: balances across 10 exchanges

The Siebly SDKs let one TypeScript program read crypto account balances from Hyperliquid and nine centralised exchanges. The examples below save a combined JSON snapshot and a CSV file, estimate the value of those holdings in USDC, and export 30 days of Hyperliquid trade history.

## Accounts read by each crypto exchange API

| Exchange | SDK | Account | Environment variables |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | `@siebly/hyperliquid-api` | Spot balances | `HYPERLIQUID_ACCOUNT_ADDRESS` |
| [Binance](https://docs.siebly.com/binance/) | `binance` | Spot | `BINANCE_API_KEY`, `BINANCE_API_SECRET` |
| [Bybit](https://docs.siebly.com/bybit/) | `bybit-api` | Unified Trading Account | `BYBIT_API_KEY`, `BYBIT_API_SECRET` |
| [OKX](https://docs.siebly.com/okx/) | `okx-api` | Trading account | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` |
| [Bitget](https://docs.siebly.com/bitget/) | `bitget-api` | Unified Trading Account | `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` |
| [KuCoin](https://docs.siebly.com/kucoin/) | `kucoin-api` | Accounts returned by `getBalances()` | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` |
| [Gate.io](https://docs.siebly.com/gateio/) | `gateio-api` | Spot | `GATEIO_API_KEY`, `GATEIO_API_SECRET` |
| [Coinbase](https://docs.siebly.com/coinbase/) | `coinbase-api` | Advanced Trade | `COINBASE_API_KEY`, `COINBASE_API_SECRET` |
| [Kraken](https://docs.siebly.com/kraken/) | `@siebly/kraken-api` | Spot | `KRAKEN_API_KEY`, `KRAKEN_API_SECRET` |
| [HTX](https://docs.siebly.com/htx/) | `@siebly/htx-api` | Active Spot accounts | `HTX_API_KEY`, `HTX_API_SECRET` |

Use Mainnet accounts and set only the variables for the exchanges you want to include. The program skips an exchange when none of its variables are set. If only some of an exchange's variables are present, it reports that exchange as failed.

## Install the SDKs and set credentials

Use Node.js 24 or later to run TypeScript files directly.

```sh
mkdir crypto-portfolio
cd crypto-portfolio
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
printf '.env\nportfolio-snapshot.json\nportfolio-holdings.csv\nhyperliquid-fills.csv\n' >> .gitignore
umask 077
touch .env
```

For the centralised exchanges, create a dedicated read-only key for this program. Apply a strict IP whitelist containing only the public IP addresses of the machine running it, grant the minimum permissions needed to read balances, and disable trading and withdrawals. Store credentials in environment variables on the server, never in browser code. Hyperliquid account reads use the main account's public address and need no private key.

Edit `.env` with a text editor. For example, to read a Hyperliquid account and a Binance account:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
BINANCE_API_KEY=your_read_only_key
BINANCE_API_SECRET=your_read_only_secret
```

If your KuCoin account uses the EU or AU API, also set `KUCOIN_API_REGION` to `EU` or `AU`. The default is `global`.

## Export balances from 10 exchanges to JSON and CSV {#combined-balances}

Save this program as `crypto-portfolio.mts`. The `.mts` extension makes Node.js treat it as an ES module.

```typescript
import { writeFile } from 'node:fs/promises';
import { RestClient as HyperliquidClient } from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV3 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import { CBAdvancedTradeClient } from 'coinbase-api';
import { SpotClient as KrakenClient } from '@siebly/kraken-api';
import { SpotClient as HtxClient } from '@siebly/htx-api';

const SCALE = 18;

class PortfolioError extends Error {}

interface Holding {
  exchange: string;
  account: string;
  asset: string;
  originalAsset: string;
  amount: string;
}

function parseDecimal(input: string | number): bigint {
  const value = String(input);
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new PortfolioError('Unexpected decimal amount.');
  const fraction = match[3] ?? '';
  if (fraction.length > SCALE && /[1-9]/.test(fraction.slice(SCALE))) {
    throw new PortfolioError('Amount has more than 18 decimal places.');
  }
  const digits = fraction.slice(0, SCALE).padEnd(SCALE, '0');
  const result = BigInt(match[2]! + digits);
  return match[1] ? -result : result;
}

function formatDecimal(value: bigint): string {
  const sign = value < 0n ? '-' : '';
  const absolute = value < 0n ? -value : value;
  const base = 10n ** BigInt(SCALE);
  const fraction = (absolute % base)
    .toString()
    .padStart(SCALE, '0')
    .replace(/0+$/, '');
  return sign + (absolute / base).toString() + (fraction ? '.' + fraction : '');
}

const krakenAliases = new Map([
  ['XBT', 'BTC'],
  ['XXBT', 'BTC'],
  ['XETH', 'ETH'],
  ['XXRP', 'XRP'],
  ['XLTC', 'LTC'],
  ['ZUSD', 'USD'],
  ['ZEUR', 'EUR'],
  ['ZGBP', 'GBP'],
]);

function holding(
  exchange: string,
  account: string,
  originalAsset: string,
  ...parts: Array<string | number>
): Holding {
  const total = parts.reduce((sum, part) => sum + parseDecimal(part), 0n);
  const upper = originalAsset.toUpperCase();
  return {
    exchange,
    account,
    asset: exchange === 'Kraken' ? krakenAliases.get(upper) ?? upper : upper,
    originalAsset,
    amount: formatDecimal(total),
  };
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new PortfolioError('Set ' + name + '.');
  return value;
}

interface Source {
  name: string;
  variables: string[];
  read: () => Promise<Holding[]>;
}

const sources: Source[] = [
  {
    name: 'Hyperliquid',
    variables: ['HYPERLIQUID_ACCOUNT_ADDRESS'],
    read: async () => {
      const client = new HyperliquidClient({
        accountAddress: env('HYPERLIQUID_ACCOUNT_ADDRESS'),
      });
      const spot = await client.getSpotBalances();
      return spot.balances.map((b) =>
        holding('Hyperliquid', 'Spot', b.coin, b.total),
      );
    },
  },
  {
    name: 'Binance',
    variables: ['BINANCE_API_KEY', 'BINANCE_API_SECRET'],
    read: async () => {
      const client = new BinanceClient({
        api_key: env('BINANCE_API_KEY'),
        api_secret: env('BINANCE_API_SECRET'),
      });
      const account = await client.getAccountInformation();
      return account.balances.map((b) =>
        holding('Binance', 'Spot', b.asset, b.free, b.locked),
      );
    },
  },
  {
    name: 'Bybit',
    variables: ['BYBIT_API_KEY', 'BYBIT_API_SECRET'],
    read: async () => {
      const client = new BybitClient(
        {
          key: env('BYBIT_API_KEY'),
          secret: env('BYBIT_API_SECRET'),
          throwExceptions: true,
        },
        { timeout: 10_000 },
      );
      const response = await client.getWalletBalance({
        accountType: 'UNIFIED',
      });
      const account = response.result.list[0];
      if (!account) {
        throw new PortfolioError('Bybit returned no Unified Trading Account.');
      }
      return account.coin.map((b) =>
        holding('Bybit', 'Unified', b.coin, b.walletBalance),
      );
    },
  },
  {
    name: 'OKX',
    variables: ['OKX_API_KEY', 'OKX_API_SECRET', 'OKX_API_PASSPHRASE'],
    read: async () => {
      const client = new OkxClient({
        apiKey: env('OKX_API_KEY'),
        apiSecret: env('OKX_API_SECRET'),
        apiPass: env('OKX_API_PASSPHRASE'),
      });
      const accounts = await client.getBalance();
      if (!accounts[0]) {
        throw new PortfolioError('OKX returned no trading account.');
      }
      return accounts[0].details.map((b) =>
        holding('OKX', 'Trading', b.ccy, b.cashBal),
      );
    },
  },
  {
    name: 'Bitget',
    variables: ['BITGET_API_KEY', 'BITGET_API_SECRET', 'BITGET_API_PASSPHRASE'],
    read: async () => {
      const client = new BitgetClient({
        apiKey: env('BITGET_API_KEY'),
        apiSecret: env('BITGET_API_SECRET'),
        apiPass: env('BITGET_API_PASSPHRASE'),
      });
      const response = await client.getBalances();
      return response.data.assets.map((b) =>
        holding('Bitget', 'Unified', b.coin, b.balance),
      );
    },
  },
  {
    name: 'KuCoin',
    variables: ['KUCOIN_API_KEY', 'KUCOIN_API_SECRET', 'KUCOIN_API_PASSPHRASE'],
    read: async () => {
      const apiRegion = process.env.KUCOIN_API_REGION || 'global';
      if (apiRegion !== 'global' && apiRegion !== 'EU' && apiRegion !== 'AU') {
        throw new PortfolioError('KUCOIN_API_REGION must be global, EU or AU.');
      }
      const client = new KucoinClient(
        {
          apiKey: env('KUCOIN_API_KEY'),
          apiSecret: env('KUCOIN_API_SECRET'),
          apiPassphrase: env('KUCOIN_API_PASSPHRASE'),
          apiRegion,
        },
        { timeout: 10_000 },
      );
      const response = await client.getBalances();
      return response.data.map((b) =>
        holding('KuCoin', b.type, b.currency, b.balance),
      );
    },
  },
  {
    name: 'Gate.io',
    variables: ['GATEIO_API_KEY', 'GATEIO_API_SECRET'],
    read: async () => {
      const client = new GateClient(
        {
          apiKey: env('GATEIO_API_KEY'),
          apiSecret: env('GATEIO_API_SECRET'),
        },
        { timeout: 10_000 },
      );
      const balances = await client.getSpotAccounts();
      return balances.map((b) =>
        holding('Gate.io', 'Spot', b.currency, b.available, b.locked),
      );
    },
  },
  {
    name: 'Coinbase',
    variables: ['COINBASE_API_KEY', 'COINBASE_API_SECRET'],
    read: async () => {
      const client = new CBAdvancedTradeClient({
        apiKey: env('COINBASE_API_KEY'),
        apiSecret: env('COINBASE_API_SECRET'),
      });
      const result: Holding[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await client.getAccounts(
          cursor ? { limit: 100, cursor } : { limit: 100 },
        );
        for (const a of page.accounts) {
          result.push(
            holding(
              'Coinbase',
              'Advanced Trade',
              a.currency,
              a.available_balance.value,
              a.hold.value,
            ),
          );
        }
        cursor = page.has_next ? page.cursor : undefined;
        if (page.has_next) {
          if (!cursor || seen.has(cursor)) {
            throw new PortfolioError('Coinbase pagination did not advance.');
          }
          seen.add(cursor);
        }
      } while (cursor);
      return result;
    },
  },
  {
    name: 'Kraken',
    variables: ['KRAKEN_API_KEY', 'KRAKEN_API_SECRET'],
    read: async () => {
      const client = new KrakenClient({
        apiKey: env('KRAKEN_API_KEY'),
        apiSecret: env('KRAKEN_API_SECRET'),
      });
      const response = await client.getAccountBalance();
      return Object.entries(response.result).map(([asset, amount]) =>
        holding('Kraken', 'Spot', asset, amount),
      );
    },
  },
  {
    name: 'HTX',
    variables: ['HTX_API_KEY', 'HTX_API_SECRET'],
    read: async () => {
      const client = new HtxClient(
        {
          apiKey: env('HTX_API_KEY'),
          apiSecret: env('HTX_API_SECRET'),
        },
        { timeout: 10_000 },
      );
      const accounts = (await client.getAccounts()).data.filter(
        (a) => a.type === 'spot' && a.state === 'working',
      );
      if (accounts.length === 0) {
        throw new PortfolioError('No active HTX Spot account found.');
      }
      const result: Holding[] = [];
      for (const account of accounts) {
        const response = await client.getAccountBalance({
          accountId: account.id,
        });
        for (const b of response.data.list) {
          if (b.type !== 'trade' && b.type !== 'frozen') {
            if (parseDecimal(b.balance) !== 0n) {
              throw new PortfolioError(
                'HTX returned an unsupported Spot balance type.',
              );
            }
            continue;
          }
          result.push(holding('HTX', 'Spot ' + b.type, b.currency, b.balance));
        }
      }
      return result;
    },
  },
];

function csvCell(value: string): string {
  // Keep spreadsheet applications from treating text as a formula.
  const text =
    /^[=+@\-\t\r]/.test(value) && !/^-\d+(\.\d+)?$/.test(value)
      ? "'" + value
      : value;
  return '"' + text.replaceAll('"', '""') + '"';
}

function errorDetails(error: unknown): string {
  if (error instanceof PortfolioError) return error.message;
  if (typeof error === 'object' && error !== null) {
    const code =
      'code' in error &&
      (typeof error.code === 'string' || typeof error.code === 'number')
        ? String(error.code)
        : undefined;
    if (code && /^[A-Za-z0-9_.-]{1,40}$/.test(code)) {
      return 'Request failed (code ' + code + ').';
    }
  }
  return 'Request failed.';
}

async function main() {
  if (process.env.BYBITTRACE) {
    throw new PortfolioError('Unset BYBITTRACE before running this example.');
  }
  const configured = sources.filter((source) =>
    source.variables.some((name) => Boolean(process.env[name])),
  );
  if (configured.length === 0) {
    throw new PortfolioError('Set the environment variables for an exchange.');
  }
  const skipped = sources
    .filter((source) => !configured.includes(source))
    .map((source) => source.name);

  const startedAt = new Date().toISOString();
  const results = await Promise.allSettled(
    configured.map(async (source) => {
      const missing = source.variables.filter((name) => !process.env[name]);
      if (missing.length) {
        throw new PortfolioError('Set ' + missing.join(', ') + '.');
      }
      return source.read();
    }),
  );

  const holdings: Holding[] = [];
  const failed: Array<{ exchange: string; error: string }> = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      holdings.push(
        ...result.value.filter((h) => parseDecimal(h.amount) !== 0n),
      );
    } else {
      failed.push({
        exchange: configured[index]!.name,
        error: errorDetails(result.reason),
      });
    }
  });

  const totals = new Map<string, bigint>();
  for (const h of holdings) {
    totals.set(h.asset, (totals.get(h.asset) ?? 0n) + parseDecimal(h.amount));
  }
  const assets = [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([asset, amount]) => ({ asset, amount: formatDecimal(amount) }));

  const snapshot = {
    startedAt,
    finishedAt: new Date().toISOString(),
    complete: failed.length === 0,
    skipped,
    failed,
    holdings,
    assets,
  };

  await writeFile(
    'portfolio-snapshot.json',
    JSON.stringify(snapshot, null, 2) + '\n',
    { mode: 0o600 },
  );
  const csv = [
    'exchange,account,asset,originalAsset,amount',
    ...holdings.map((h) =>
      [h.exchange, h.account, h.asset, h.originalAsset, h.amount]
        .map(csvCell)
        .join(','),
    ),
  ];
  await writeFile('portfolio-holdings.csv', csv.join('\n') + '\n', {
    mode: 0o600,
  });

  console.table(holdings);
  console.table(assets);
  if (skipped.length) console.log('Not configured:', skipped.join(', '));
  if (failed.length) {
    console.error('Incomplete snapshot. Failed accounts:', failed);
    process.exitCode = 1;
  }
  console.log('Saved portfolio-snapshot.json and portfolio-holdings.csv');
}

main().catch((error: unknown) => {
  console.error(errorDetails(error));
  process.exitCode = 1;
});
```

Run it from the project directory:

```sh
umask 077
node --env-file=.env crypto-portfolio.mts
```

Both output files are replaced on each run. The JSON file records when collection started and finished, which exchanges were skipped, and which failed. If any exchange fails, the program saves the remaining data and exits with code 1, so a scheduled job can reject an incomplete snapshot. Rename the files or copy them elsewhere if you want to keep a history.

## Which balance field is added to the total {#balance-fields}

| Exchange | Field used |
| --- | --- |
| Hyperliquid | `spot.balances[].total` |
| Binance | `free + locked` |
| Bybit | `walletBalance` |
| OKX | `cashBal` |
| Bitget | `assets[].balance` |
| KuCoin | `balance` |
| Gate.io | `available + locked` |
| Coinbase | `available_balance + hold` |
| Kraken | Balance per asset |
| HTX | `trade` and `frozen` rows |

The program adds decimal strings with `bigint` at 18 decimal places, so adding `0.1` and `0.2` gives exactly `0.3`. It keeps negative balances and removes zero balances from the output.

The totals are asset quantities. Bybit, OKX and Bitget unified or trading accounts can contain collateral and debt; check the exchange's debt and equity fields if the account borrows. KuCoin's separate account rows are retained in the detailed holdings and combined by asset in the totals.

Asset names are uppercased, and the common Kraken names `XXBT`, `XBT`, `XETH` and a few Kraken fiat codes are mapped to their usual tickers. The CSV keeps the exchange's original name in `originalAsset`. Check that two assets with the same ticker are actually the same token before relying on a combined total.

## Estimate the portfolio value in USDC {#valuation}

Save this as `crypto-portfolio-value.mts`. It reads the saved snapshot and uses public Hyperliquid Spot mid prices, which need no credentials.

<<< @/../examples/crypto-portfolio-value.ts

```sh
node crypto-portfolio-value.mts
```

BTC, ETH and SOL are estimated from the `UBTC`, `UETH` and `USOL` Spot pairs, and USDT from `USDT0/USDC`. USDC is valued at 1. Assets without an entry in `priceTokens`, or without a mid price, are listed separately and excluded from the estimated total. The valuation applies only to the combined holdings and does not add Hyperliquid perpetual equity or vault deposits.

## Read Hyperliquid portfolio history and export trades {#hyperliquid-history}

Save this as `hyperliquid-portfolio-history.mts`. It uses the same `HYPERLIQUID_ACCOUNT_ADDRESS`.

<<< @/../examples/hyperliquid-portfolio-history.ts

```sh
umask 077
node --env-file=.env hyperliquid-portfolio-history.mts
```

`getUserAbstraction()` tells you how to interpret the account. In `unifiedAccount` and `portfolioMargin` modes, Spot balances are shared between Spot and perpetual trading. For the other modes, the example also prints the default perpetual account value. Use `getPerpAccountSummary({ dex })` to read positions on a specific HIP-3 perpetual DEX.

`getPortfolio()` returns account value and profit and loss histories for `day`, `week`, `month`, `allTime` and their perpetual-only variants. The example prints the monthly history. Subaccounts are listed by `getSubAccounts()`, which can return `null`; run the script with a subaccount's address to export that subaccount's fills. Vault deposits are printed separately.

The fills query starts 30 days before the current time. When a page contains 2,000 fills, the next request starts at the last timestamp, and duplicate fills are removed using the coin, time and trade ID. Hyperliquid makes only the 10,000 most recent fills available through this method. The example stops after 10 pages and exits with code 1 if it could not finish. For longer records, save exports regularly. To receive new fills after the export, subscribe to [Hyperliquid account updates](/guides/private-streams).

To record deposits, withdrawals and transfers, call `getUserNonFundingLedgerUpdates()` with an explicit `startTime`. Funding payments come from `getUserFundingHistory()`. See [Hyperliquid rate limits](/guides/rate-limits) before collecting history for many addresses.

## Store and refresh portfolio snapshots safely

- Run the collector on a server whose outbound IP address is on each key's whitelist. If you add or change servers, update the whitelist to match.
- Keep credentials in a secret manager or a file readable only by the service account. Protect the exported files as well, because they contain account balances.
- The combined program prints its own validation messages or a short error code. Avoid logging entire SDK error objects, which can contain signed request details.
- If a request fails, consult the exchange-specific guide listed below. Common configuration problems are a key created for a different environment, an IP address missing from the whitelist, and a server clock that is out of sync.
- Collect snapshots at a regular interval rather than on every page view. The accounts are read in parallel, and Coinbase and HTX can need several sequential requests.

## Frequently asked questions

### How do I get crypto balances from multiple exchanges in TypeScript?

Install the Siebly SDK for each exchange, read each account with its balance method, and map the responses to a common holding type. Use Promise.allSettled so that a failed exchange does not discard the balances returned by the others.

### Is there a crypto portfolio API that does not need an API key?

Hyperliquid returns account balances, portfolio history and fills when you supply the main account address. Reading these fields does not require a private key. The other nine exchanges in this guide require API credentials for private account balances.

### How do I get Hyperliquid trade history?

Call getUserFillsByTime() on RestClient from @siebly/hyperliquid-api with startTime and endTime in Unix milliseconds. Each response contains at most 2,000 fills, and only the 10,000 most recent fills are available.

### What API key permissions does a crypto portfolio tracker need?

Use dedicated read-only API keys on each centralised exchange, disable trading and withdrawals, and restrict every key with a strict IP whitelist. Store the keys on a server or in a local environment file outside version control.

### Why are some of my exchange balances missing?

Each request reads the account types listed in this guide. Separate funding, margin and futures wallets, Hyperliquid perpetual collateral, and Hyperliquid subaccounts are not included in the combined balance totals. Check the failed and skipped lists in portfolio-snapshot.json as well.

## Where to go next

- [Hyperliquid API in Node.js and TypeScript](/guides/hyperliquid-api-nodejs)
- [Binance API in Node.js and TypeScript](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Bybit API in Node.js and TypeScript](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html)
- [OKX API in Node.js and TypeScript](https://docs.siebly.com/okx/guides/okx-api-nodejs.html)
- [Bitget API in Node.js and TypeScript](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html)
- [KuCoin API in Node.js and TypeScript](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html)
- [Gate.io API in Node.js and TypeScript](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html)
- [Coinbase API in Node.js and TypeScript](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html)
- [Kraken API in Node.js and TypeScript](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html)
- [HTX API in Node.js and TypeScript](https://docs.siebly.com/htx/guides/htx-api-nodejs.html)
- [Crypto exchange API in TypeScript for prices and WebSockets](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Hyperliquid API reference](/reference)
- [Siebly SDKs on Siebly.io](https://siebly.io/) and [Siebly.com](https://siebly.com/)

For other tasks, browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).
