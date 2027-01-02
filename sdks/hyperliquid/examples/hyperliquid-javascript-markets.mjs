// @ts-check
import { writeFile } from 'node:fs/promises';
import { HyperliquidApiError, RestClient } from '@siebly/hyperliquid-api';

const testnet = process.env.HYPERLIQUID_TESTNET === 'true';
const client = new RestClient({ testnet }, { timeout: 10_000 });

/**
 * @typedef {object} Market
 * @property {string} name
 * @property {string} coin
 * @property {string} type
 * @property {string} dex
 * @property {string | null} markPrice
 * @property {string | null} change24hPercent
 * @property {string} volume24h
 * @property {string | null} openInterest
 * @property {string | null} hourlyFunding
 */

/** @type {Market[]} */
const markets = [];

/**
 * @param {string} price
 * @param {string} previous
 */
function change(price, previous) {
  const before = Number(previous);
  if (!before) return null;
  return (((Number(price) - before) / before) * 100).toFixed(2);
}

async function loadMarkets() {
  const dexList = await client.getPerpDexs();
  let dexs = ['', ...dexList.flatMap((dex) => (dex ? [dex.name] : []))];
  const selectedDex = process.env.HYPERLIQUID_DEX;
  if (selectedDex) {
    const dex = selectedDex === 'main' ? '' : selectedDex;
    if (!dexs.includes(dex))
      throw new Error('Unknown perpetual DEX: ' + selectedDex);
    dexs = [dex];
  }

  // Sequential requests keep the number of concurrent API calls low.
  for (const dex of dexs) {
    const [meta, contexts] = await client.getPerpAssetContexts({ dex });
    meta.universe.forEach((asset, i) => {
      const ctx = contexts[i];
      if (!ctx || asset.isDelisted) return;
      markets.push({
        name: asset.name,
        coin: asset.name,
        type: dex ? 'HIP-3' : 'perpetual',
        dex: dex || 'main',
        markPrice: ctx.markPx,
        change24hPercent: change(ctx.markPx, ctx.prevDayPx),
        volume24h: ctx.dayNtlVlm,
        openInterest: ctx.openInterest,
        hourlyFunding: ctx.funding,
      });
    });
  }

  if (selectedDex) return;
  const [spot, spotContexts] = await client.getSpotAssetContexts();
  const tokens = new Map(spot.tokens.map((token) => [token.index, token.name]));
  const pairs = new Map(spot.universe.map((pair) => [pair.name, pair]));
  for (const ctx of spotContexts) {
    const pair = pairs.get(ctx.coin);
    if (!pair) continue;
    const [base, quote] = pair.tokens;
    markets.push({
      name: (tokens.get(base) ?? base) + '/' + (tokens.get(quote) ?? quote),
      coin: ctx.coin,
      type: 'Spot',
      dex: 'Spot',
      markPrice: ctx.markPx,
      change24hPercent: change(ctx.markPx, ctx.prevDayPx),
      volume24h: ctx.dayNtlVlm,
      openInterest: null,
      hourlyFunding: null,
    });
  }
}

/** @param {unknown} value */
function csvCell(value) {
  let text = value == null ? '' : String(value);
  // Prevent spreadsheet applications from treating text as a formula.
  if (/^(=|[+@\t\r]|-(?![\d.]))/.test(text) && !/^@\d+$/.test(text))
    text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

async function main() {
  const search = (process.argv[2] ?? '').toUpperCase();
  const output = process.argv[3];
  if (output && !/\.(json|csv)$/i.test(output)) {
    throw new Error('Use a .json or .csv output file.');
  }

  await loadMarkets();
  const selected = markets
    .filter(
      (market) =>
        market.name.toUpperCase().includes(search) ||
        market.coin.toUpperCase().includes(search),
    )
    .sort((a, b) => Number(b.volume24h) - Number(a.volume24h));

  console.log(
    (testnet ? 'Testnet' : 'Mainnet') +
      ': ' +
      selected.length +
      (selected.length === 1 ? ' market selected' : ' markets selected'),
  );
  console.table(
    selected.slice(0, 10).map((market) => ({
      market: market.name,
      type: market.type,
      coin: market.coin,
      mark: market.markPrice,
      '24h %': market.change24hPercent,
    })),
  );

  if (!output) return;
  if (output.toLowerCase().endsWith('.json')) {
    await writeFile(output, JSON.stringify(selected, null, 2) + '\n');
  } else {
    /** @type {(keyof Market)[]} */
    const columns = [
      'name',
      'coin',
      'type',
      'dex',
      'markPrice',
      'change24hPercent',
      'volume24h',
      'openInterest',
      'hourlyFunding',
    ];
    const lines = [
      columns.join(','),
      ...selected.map((market) =>
        columns.map((column) => csvCell(market[column])).join(','),
      ),
    ];
    await writeFile(output, lines.join('\n') + '\n');
  }
  console.log('Saved ' + output);
}

main().catch((error) => {
  if (error instanceof HyperliquidApiError) {
    console.error(
      'Hyperliquid request failed:',
      error.message,
      'HTTP status:',
      error.status ?? 'none',
    );
  } else {
    console.error(error instanceof Error ? error.message : String(error));
  }
  process.exitCode = 1;
});
