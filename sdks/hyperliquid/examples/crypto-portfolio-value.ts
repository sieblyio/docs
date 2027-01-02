import { readFile } from 'node:fs/promises';
import { RestClient } from '@siebly/hyperliquid-api';

interface Snapshot {
  complete: boolean;
  assets: Array<{ asset: string; amount: string }>;
}

// Review this mapping before adding assets. Different tokens can share a ticker.
const priceTokens = new Map([
  ['HYPE', 'HYPE'],
  ['BTC', 'UBTC'],
  ['UBTC', 'UBTC'],
  ['ETH', 'UETH'],
  ['UETH', 'UETH'],
  ['SOL', 'USOL'],
  ['USOL', 'USOL'],
  ['USDT', 'USDT0'],
  ['USDT0', 'USDT0'],
  ['PURR', 'PURR'],
]);

async function main() {
  const data: unknown = JSON.parse(
    await readFile(process.argv[2] ?? 'portfolio-snapshot.json', 'utf8'),
  );
  if (
    typeof data !== 'object' ||
    data === null ||
    !('complete' in data) ||
    typeof data.complete !== 'boolean' ||
    !('assets' in data) ||
    !Array.isArray(data.assets)
  ) {
    throw new Error('Expected a portfolio snapshot.');
  }
  const snapshot: Snapshot = { complete: data.complete, assets: [] };
  for (const entry of data.assets as unknown[]) {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('asset' in entry) ||
      typeof entry.asset !== 'string' ||
      !('amount' in entry) ||
      typeof entry.amount !== 'string' ||
      !entry.amount.trim() ||
      !Number.isFinite(Number(entry.amount))
    ) {
      throw new Error('Invalid asset in portfolio snapshot.');
    }
    snapshot.assets.push({ asset: entry.asset, amount: entry.amount });
  }

  const [meta, contexts] = await new RestClient().getSpotAssetContexts();
  const tokens = new Map(meta.tokens.map((t) => [t.index, t.name]));
  const byCoin = new Map(contexts.map((c) => [c.coin, c]));
  const prices = new Map<string, number>();
  for (const pair of meta.universe) {
    const [base, quote] = pair.tokens;
    const baseName = tokens.get(base);
    const mid = byCoin.get(pair.name)?.midPx;
    if (baseName && tokens.get(quote) === 'USDC' && mid != null) {
      const price = Number(mid);
      if (Number.isFinite(price) && price > 0) prices.set(baseName, price);
    }
  }

  let total = 0;
  const unpriced: string[] = [];
  const rows = snapshot.assets.map(({ asset, amount }) => {
    const token = priceTokens.get(asset);
    const price =
      asset === 'USDC'
        ? 1
        : token === undefined
          ? undefined
          : prices.get(token);
    if (price === undefined) {
      unpriced.push(asset);
      return { asset, amount, priceUSDC: null, valueUSDC: null };
    }
    const value = Number(amount) * price;
    total += value;
    return {
      asset,
      amount,
      priceUSDC: price,
      valueUSDC: Number(value.toFixed(2)),
    };
  });

  console.table(rows);
  console.log('Estimated value of priced assets in USDC:', total.toFixed(2));
  if (unpriced.length) console.warn('No price for:', unpriced.join(', '));
  if (!snapshot.complete) {
    console.warn('The snapshot is incomplete because an exchange failed.');
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Valuation failed.');
  process.exitCode = 1;
});
