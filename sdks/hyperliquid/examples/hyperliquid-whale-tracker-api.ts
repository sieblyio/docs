import { open, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  WebsocketClient,
  type PerpPosition,
  type Trade,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    coins: { type: 'string', default: 'BTC,ETH,HYPE' },
    wallets: { type: 'string' },
    dexes: { type: 'string' },
    'min-value': { type: 'string', default: '50000' },
    side: { type: 'string', default: 'both' },
    limit: { type: 'string', default: '10' },
    seconds: { type: 'string', default: '60' },
    near: { type: 'string', default: '10' },
    input: { type: 'string' },
    report: { type: 'string', default: 'wallets' },
    format: { type: 'string', default: 'json' },
    out: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

interface Market {
  coin: string;
  label: string;
  perpetual: boolean;
  dex: string;
}
interface LargeTrade {
  id: string;
  time: string;
  coin: string;
  market: string;
  side: 'buy' | 'sell';
  price: number;
  size: number;
  value: number;
  buyer: string;
  seller: string;
  hash: string;
}
interface WalletActivity {
  wallet: string;
  trades: number;
  buyValue: number;
  sellValue: number;
  netBuyValue: number;
  totalValue: number;
  largestTrade: number;
  markets: string[];
  lastTrade: string;
}
interface Position {
  wallet: string;
  dex: string;
  coin: string;
  side: 'long' | 'short';
  size: number;
  entryPrice: number | null;
  value: number;
  leverage: number;
  marginMode: 'cross' | 'isolated';
  liquidationPrice: number | null;
  liquidationDistancePercent: number | null;
  nearLiquidation: boolean;
  unrealisedPnl: number;
  fundingSinceOpen: number;
}
interface WalletState {
  wallet: string;
  observedAt: string;
  accounts: Array<{
    dex: string;
    accountValue: number;
    marginUsed: number;
    positionValue: number;
  }>;
  positions: Position[];
  spotBalances: Array<{ coin: string; total: number; held: number }>;
  errors: Array<{ source: string; error: string }>;
}

const testnet = v.testnet ?? false;
const client = new RestClient({ testnet }, { timeout: 15_000 });

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function n(value: string | number | null | undefined): number | null {
  if (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '')
  )
    return null;
  const x = Number(value);
  return Number.isFinite(x) ? x : null;
}
function required(value: string | number, name: string): number {
  const x = n(value);
  if (x === null) throw new Error('Hyperliquid returned an invalid ' + name);
  return x;
}
function option(
  value: string,
  name: string,
  min: number,
  max: number,
  whole = false,
): number {
  const x = n(value);
  if (x === null || x < min || x > max || (whole && !Number.isInteger(x))) {
    throw new Error(
      '--' +
        name +
        ' must be from ' +
        min +
        ' to ' +
        max +
        (whole ? ' and a whole number' : ''),
    );
  }
  return x;
}
function list(value: string, name: string, max: number): string[] {
  const items = [...new Set(value.split(',').map((s) => s.trim()))];
  if (items.some((s) => !s) || items.length > max)
    throw new Error(
      '--' + name + ' needs 1 to ' + max + ' comma-separated values',
    );
  return items;
}
function walletAddress(value: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value))
    throw new Error('Invalid wallet address: ' + value);
  return value.toLowerCase();
}

const minimum = option(
  v['min-value']!,
  'min-value',
  0,
  Number.MAX_SAFE_INTEGER,
);
const limit = option(v.limit!, 'limit', 1, 100);
const side = v.side!;
const seen = new Set<string>();

async function resolveMarkets(): Promise<Map<string, Market>> {
  const names = list(v.coins!, 'coins', 10);
  const result = new Map<string, Market>();
  for (const name of names) {
    const asset = await client.resolveAsset(name);
    const coin = await client.nameToCoin(name);
    result.set(coin, {
      coin,
      label: name,
      perpetual: asset.kind === 'perp' || asset.kind === 'hip3',
      dex: coin.includes(':') ? coin.slice(0, coin.indexOf(':')) : '',
    });
  }
  return result;
}

function isTrade(x: unknown): x is Trade {
  if (typeof x !== 'object' || x === null) return false;
  const t = x as Record<string, unknown>;
  return (
    typeof t.coin === 'string' &&
    typeof t.hash === 'string' &&
    typeof t.px === 'string' &&
    typeof t.sz === 'string' &&
    (t.side === 'A' || t.side === 'B') &&
    typeof t.tid === 'number' &&
    Number.isFinite(t.tid) &&
    typeof t.time === 'number' &&
    Number.isFinite(t.time) &&
    Array.isArray(t.users) &&
    t.users.length === 2 &&
    typeof t.users[0] === 'string' &&
    typeof t.users[1] === 'string'
  );
}

function convert(t: Trade, markets: Map<string, Market>): LargeTrade | null {
  const m = markets.get(t.coin);
  if (!m) return null;
  const id = t.coin + ':' + t.tid;
  if (seen.has(id)) return null;
  seen.add(id);
  if (seen.size > 100_000) {
    const first = seen.values().next().value;
    if (first !== undefined) seen.delete(first);
  }
  const price = required(t.px, 'trade price');
  const size = required(t.sz, 'trade size');
  const value = price * size;
  const direction = t.side === 'B' ? 'buy' : 'sell';
  if (value < minimum || (side !== 'both' && side !== direction)) return null;
  return {
    id,
    time: new Date(t.time).toISOString(),
    coin: t.coin,
    market: m.label,
    side: direction,
    price,
    size,
    value,
    buyer: t.users[0].toLowerCase(),
    seller: t.users[1].toLowerCase(),
    hash: t.hash,
  };
}

function rankWallets(trades: LargeTrade[]): WalletActivity[] {
  const wallets = new Map<string, WalletActivity>();
  function add(wallet: string, t: LargeTrade, buy: boolean) {
    const w = wallets.get(wallet) ?? {
      wallet,
      trades: 0,
      buyValue: 0,
      sellValue: 0,
      netBuyValue: 0,
      totalValue: 0,
      largestTrade: 0,
      markets: [],
      lastTrade: t.time,
    };
    w.trades++;
    if (buy) w.buyValue += t.value;
    else w.sellValue += t.value;
    w.netBuyValue = w.buyValue - w.sellValue;
    w.totalValue += t.value;
    w.largestTrade = Math.max(w.largestTrade, t.value);
    if (!w.markets.includes(t.market)) w.markets.push(t.market);
    if (t.time > w.lastTrade) w.lastTrade = t.time;
    wallets.set(wallet, w);
  }
  for (const t of trades) {
    add(t.buyer, t, true);
    add(t.seller, t, false);
  }
  return [...wallets.values()].sort(
    (a, b) => b.totalValue - a.totalValue || a.wallet.localeCompare(b.wallet),
  );
}

function marketSummary(trades: LargeTrade[]) {
  const result = new Map<
    string,
    {
      market: string;
      trades: number;
      value: number;
      buyValue: number;
      sellValue: number;
      netBuyValue: number;
      wallets: number;
    }
  >();
  const wallets = new Map<string, Set<string>>();
  for (const t of trades) {
    const row = result.get(t.market) ?? {
      market: t.market,
      trades: 0,
      value: 0,
      buyValue: 0,
      sellValue: 0,
      netBuyValue: 0,
      wallets: 0,
    };
    row.trades++;
    row.value += t.value;
    if (t.side === 'buy') row.buyValue += t.value;
    else row.sellValue += t.value;
    row.netBuyValue = row.buyValue - row.sellValue;
    const set = wallets.get(t.market) ?? new Set<string>();
    set.add(t.buyer);
    set.add(t.seller);
    wallets.set(t.market, set);
    row.wallets = set.size;
    result.set(t.market, row);
  }
  return [...result.values()].sort((a, b) => b.value - a.value);
}

async function recent(markets: Map<string, Market>) {
  const trades: LargeTrade[] = [];
  const errors: Array<{ market: string; error: string }> = [];
  let received = 0;
  for (const m of markets.values()) {
    try {
      const data: Trade[] = await client.getRecentTrades({ coin: m.coin });
      for (const t of data) {
        if (!isTrade(t))
          throw new Error('Hyperliquid returned an invalid trade');
        received++;
        const row = convert(t, markets);
        if (row) trades.push(row);
      }
    } catch (e) {
      errors.push({ market: m.label, error: errorText(e) });
    }
  }
  if (errors.length === markets.size)
    throw new Error(
      'Could not read any selected market: ' + JSON.stringify(errors),
    );
  trades.sort((a, b) => b.value - a.value);
  return { trades, errors, received };
}

function normalisePosition(
  wallet: string,
  dex: string,
  p: PerpPosition,
  mark: number | null,
  near: number,
): Position {
  const size = required(p.szi, 'position size');
  const liquidation = n(p.liquidationPx);
  const distance =
    mark !== null && mark > 0 && liquidation !== null
      ? (Math.abs(mark - liquidation) / mark) * 100
      : null;
  return {
    wallet,
    dex,
    coin: p.coin,
    side: size > 0 ? 'long' : 'short',
    size,
    entryPrice: n(p.entryPx),
    value: required(p.positionValue, 'position value'),
    leverage: p.leverage.value,
    marginMode: p.leverage.type,
    liquidationPrice: liquidation,
    liquidationDistancePercent: distance,
    nearLiquidation: distance !== null && distance <= near,
    unrealisedPnl: required(p.unrealizedPnl, 'unrealised PnL'),
    fundingSinceOpen: required(p.cumFunding.sinceOpen, 'position funding'),
  };
}

async function readPositions(wallets: string[], dexes: string[]) {
  const near = option(v.near!, 'near', 0, 100);
  const marks = new Map<string, number>();
  const marketErrors: Array<{ dex: string; error: string }> = [];
  for (const dex of dexes) {
    try {
      const [meta, contexts] = await client.getPerpAssetContexts(
        dex ? { dex } : {},
      );
      meta.universe.forEach((a, i) => {
        const mark = n(contexts[i]?.markPx);
        if (mark !== null) marks.set(a.name, mark);
      });
    } catch (e) {
      marketErrors.push({ dex, error: errorText(e) });
    }
  }
  const states: WalletState[] = [];
  for (const wallet of wallets) {
    const state: WalletState = {
      wallet,
      observedAt: new Date().toISOString(),
      accounts: [],
      positions: [],
      spotBalances: [],
      errors: [],
    };
    for (const dex of dexes) {
      try {
        const account = await client.getPerpAccountSummary(
          dex ? { user: wallet, dex } : { user: wallet },
        );
        state.accounts.push({
          dex,
          accountValue: required(
            account.marginSummary.accountValue,
            'account value',
          ),
          marginUsed: required(
            account.marginSummary.totalMarginUsed,
            'margin used',
          ),
          positionValue: required(
            account.marginSummary.totalNtlPos,
            'position value',
          ),
        });
        for (const { position } of account.assetPositions) {
          if (required(position.szi, 'position size') !== 0) {
            state.positions.push(
              normalisePosition(
                wallet,
                dex,
                position,
                marks.get(position.coin) ?? null,
                near,
              ),
            );
          }
        }
      } catch (e) {
        state.errors.push({ source: dex || 'main', error: errorText(e) });
      }
    }
    try {
      const spot = await client.getSpotBalances({ user: wallet });
      state.spotBalances = spot.balances
        .map((b) => ({
          coin: b.coin,
          total: required(b.total, 'spot balance'),
          held: required(b.hold, 'held balance'),
        }))
        .filter((b) => b.total !== 0 || b.held !== 0);
    } catch (e) {
      state.errors.push({ source: 'spot', error: errorText(e) });
    }
    state.positions.sort((a, b) => b.value - a.value);
    states.push(state);
  }
  const exposure = new Map<
    string,
    {
      coin: string;
      wallets: number;
      longValue: number;
      shortValue: number;
      netValue: number;
      nearLiquidation: number;
    }
  >();
  for (const s of states) {
    for (const p of s.positions) {
      const e = exposure.get(p.coin) ?? {
        coin: p.coin,
        wallets: 0,
        longValue: 0,
        shortValue: 0,
        netValue: 0,
        nearLiquidation: 0,
      };
      e.wallets++;
      if (p.side === 'long') e.longValue += p.value;
      else e.shortValue += p.value;
      e.netValue = e.longValue - e.shortValue;
      if (p.nearLiquidation) e.nearLiquidation++;
      exposure.set(p.coin, e);
    }
  }
  return {
    states,
    positions: states
      .flatMap((s) => s.positions)
      .sort((a, b) => b.value - a.value),
    exposure: [...exposure.values()].sort(
      (a, b) => b.longValue + b.shortValue - a.longValue - a.shortValue,
    ),
    marketErrors,
  };
}

function csv(rows: object[]): string {
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]!);
  const cell = (x: unknown): string => {
    if (x === null || x === undefined) return '';
    const s = Array.isArray(x) ? x.join('; ') : String(x);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [
      keys.join(','),
      ...rows.map((r) =>
        keys.map((k) => cell((r as Record<string, unknown>)[k])).join(','),
      ),
    ].join('\n') + '\n'
  );
}

async function output(rows: object[], summary: unknown): Promise<void> {
  const text =
    v.format === 'csv' ? csv(rows) : JSON.stringify(summary, null, 2) + '\n';
  if (v.out) await writeFile(v.out, text, { flag: 'wx' });
  else if (v.format === 'table') console.table(rows);
  else process.stdout.write(text);
}

async function loadRecording(path: string): Promise<LargeTrade[]> {
  const lines = (await readFile(path, 'utf8')).split('\n');
  const result = new Map<string, LargeTrade>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    let data: unknown;
    try {
      data = JSON.parse(line);
    } catch {
      throw new Error('Invalid JSON on recording line ' + (i + 1));
    }
    if (typeof data !== 'object' || data === null)
      throw new Error('Invalid recording line ' + (i + 1));
    const entry = data as {
      type?: string;
      trade?: LargeTrade;
      network?: string;
    };
    if (entry.type !== 'trade') continue;
    const t = entry.trade;
    if (
      !t ||
      typeof t.id !== 'string' ||
      typeof t.time !== 'string' ||
      typeof t.market !== 'string' ||
      typeof t.buyer !== 'string' ||
      typeof t.seller !== 'string' ||
      !Number.isFinite(t.value) ||
      !['buy', 'sell'].includes(t.side)
    ) {
      throw new Error('Invalid trade on recording line ' + (i + 1));
    }
    if (entry.network !== (testnet ? 'testnet' : 'mainnet'))
      throw new Error('Recording uses a different network; check --testnet');
    if (t.value >= minimum && (side !== 'both' || false) && t.side !== side)
      continue;
    if (t.value < minimum) continue;
    result.set(t.id, t);
  }
  return [...result.values()].sort((a, b) => b.value - a.value);
}

async function watch(markets: Map<string, Market>): Promise<void> {
  const seconds = option(v.seconds!, 'seconds', 1, 86400);
  if (v.format !== 'json')
    throw new Error('watch streams JSON lines; leave --format as json');
  const file = v.out ? await open(v.out, 'wx') : null;
  const logger = {
    trace: (..._args: unknown[]) => {},
    info: (..._args: unknown[]) => {},
    error: (...args: unknown[]) => {
      console.error(...args.map(errorText));
    },
  };
  const ws = new WebsocketClient({ testnet }, logger);
  const trades: LargeTrade[] = [];
  let pending = Promise.resolve();
  let finished = false;
  try {
    await new Promise<void>((resolve) => {
      const stop = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        resolve();
      };
      const write = (entry: object) => {
        const line =
          JSON.stringify({
            network: testnet ? 'testnet' : 'mainnet',
            ...entry,
          }) + '\n';
        pending = pending
          .then(async () => {
            if (file) await file.writeFile(line);
            else process.stdout.write(line);
          })
          .catch((e: unknown) => {
            console.error(errorText(e));
            process.exitCode = 1;
            stop();
          });
      };
      const fail = (e: unknown) => {
        console.error(errorText(e));
        process.exitCode = 1;
        stop();
      };
      const timer = setTimeout(stop, seconds * 1000);
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      ws.on('exception', fail);
      ws.on('reconnected', () => {
        if (!finished)
          write({ type: 'reconnected', time: new Date().toISOString() });
      });
      ws.on('message', (event: unknown) => {
        if (finished || typeof event !== 'object' || event === null) return;
        const m = event as { channel?: string; data?: unknown };
        if (m.channel === 'error') {
          fail(new Error('Hyperliquid rejected a WebSocket subscription'));
          return;
        }
        if (m.channel !== 'trades' || !Array.isArray(m.data)) return;
        try {
          for (const t of m.data) {
            if (!isTrade(t))
              throw new Error('Hyperliquid returned an invalid trade');
            const trade = convert(t, markets);
            if (!trade) continue;
            trades.push(trade);
            if (trades.length > 20_000) trades.shift();
            write({ type: 'trade', trade });
          }
        } catch (e) {
          fail(e);
        }
      });
      const subscriptions: WebsocketSubscription[] = [...markets.keys()].map(
        (coin) => ({ type: 'trades', coin }),
      );
      ws.subscribe(subscriptions).catch(fail);
    });
    pending = pending.then(async () => {
      const summary =
        JSON.stringify({
          type: 'summary',
          network: testnet ? 'testnet' : 'mainnet',
          retainedTrades: trades.length,
          wallets: rankWallets(trades).slice(0, limit),
        }) + '\n';
      if (file) await file.writeFile(summary);
      else process.stdout.write(summary);
    });
  } finally {
    ws.closeAll();
    await pending;
    await file?.close();
  }
}

async function main(): Promise<void> {
  if (v.help) {
    console.log(
      'Usage: node program.mts scan|discover|positions|watch|analyse [options]',
    );
    return;
  }
  const command = positionals[0] ?? 'scan';
  if (
    positionals.length > 1 ||
    !['scan', 'discover', 'positions', 'watch', 'analyse'].includes(command)
  ) {
    throw new Error(
      'Use one command: scan, discover, positions, watch or analyse',
    );
  }
  if (!['both', 'buy', 'sell'].includes(side))
    throw new Error('--side must be both, buy or sell');
  if (!['json', 'csv', 'table'].includes(v.format!))
    throw new Error('--format must be json, csv or table');
  if (
    !['wallets', 'trades', 'markets', 'positions', 'exposure'].includes(
      v.report!,
    )
  ) {
    throw new Error(
      '--report must be wallets, trades, markets, positions or exposure',
    );
  }
  const network = testnet ? 'testnet' : 'mainnet';

  const tradeOutput = async (trades: LargeTrade[], extra: object) => {
    const wallets = rankWallets(trades).slice(0, limit);
    const largest = trades.slice(0, limit);
    const markets = marketSummary(trades);
    const rows =
      v.report === 'trades'
        ? largest
        : v.report === 'markets'
          ? markets
          : wallets;
    if (!['wallets', 'trades', 'markets'].includes(v.report!))
      throw new Error(
        'Use --report wallets, trades or markets for this command',
      );
    await output(rows, {
      network,
      retrievedAt: new Date().toISOString(),
      matchingTrades: trades.length,
      ...extra,
      wallets,
      trades: largest,
      markets,
    });
  };

  if (command === 'analyse') {
    if (!v.input)
      throw new Error('Pass --input with a JSONL recording created by watch');
    if (v['min-value'] === undefined)
      throw new Error('Invalid minimum trade value');
    await tradeOutput(await loadRecording(v.input), { input: v.input });
    return;
  }

  const selectedDexes = () =>
    v.dexes === undefined
      ? undefined
      : list(v.dexes, 'dexes', 10).map((d) => (d === 'main' ? '' : d));

  if (command === 'positions') {
    if (!v.wallets)
      throw new Error(
        'Pass --wallets with one or more public wallet addresses',
      );
    const wallets = list(v.wallets, 'wallets', 10).map(walletAddress);
    if (!['positions', 'exposure', 'wallets'].includes(v.report!))
      throw new Error('Use --report positions or exposure for positions');
    const p = await readPositions(wallets, selectedDexes() ?? ['']);
    if (p.marketErrors.length || p.states.some((s) => s.errors.length))
      process.exitCode = 2;
    await output(
      v.report === 'exposure'
        ? p.exposure.slice(0, limit)
        : p.positions.slice(0, limit),
      { network, ...p },
    );
    return;
  }

  const markets = await resolveMarkets();
  if (command === 'watch') {
    await watch(markets);
    return;
  }
  const data = await recent(markets);
  if (data.errors.length) process.exitCode = 2;
  if (command === 'scan') {
    await tradeOutput(data.trades, {
      receivedTrades: data.received,
      errors: data.errors,
    });
    return;
  }

  if (!['wallets', 'positions', 'exposure'].includes(v.report!)) {
    throw new Error('Use --report wallets, positions or exposure for discover');
  }
  const wallets = rankWallets(data.trades).slice(0, Math.min(limit, 10));
  const dexes = selectedDexes() ?? [
    ...new Set([
      '',
      ...[...markets.values()].filter((m) => m.perpetual).map((m) => m.dex),
    ]),
  ];
  if (dexes.length > 10) throw new Error('Select up to 10 DEXs with --dexes');
  const p = await readPositions(
    wallets.map((w) => w.wallet),
    dexes,
  );
  if (p.marketErrors.length || p.states.some((s) => s.errors.length))
    process.exitCode = 2;
  const ranked = wallets.map((w) => {
    const state = p.states.find((s) => s.wallet === w.wallet)!;
    return {
      ...w,
      openPositions: state.positions.length,
      positionValue: state.positions.reduce((sum, x) => sum + x.value, 0),
      nearLiquidation: state.positions.filter((x) => x.nearLiquidation).length,
    };
  });
  await output(
    v.report === 'positions'
      ? p.positions
      : v.report === 'exposure'
        ? p.exposure
        : ranked,
    {
      network,
      retrievedAt: new Date().toISOString(),
      receivedTrades: data.received,
      matchingTrades: data.trades.length,
      errors: data.errors,
      wallets: ranked,
      ...p,
    },
  );
}

main().catch((error: unknown) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
