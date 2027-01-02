import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  DefaultLogger,
  RestClient,
  WebsocketClient,
  type OrderBookLevel,
  type OrderBookResponse,
  type PerpAccountSummaryResponse,
  type PerpAssetContext,
  type SpotAssetContext,
  type SpotMeta,
  type Trade,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';

export type Network = 'mainnet' | 'testnet';
export type MarketKind = 'perpetual' | 'hip3' | 'spot';

export interface CoreMarket {
  coin: string;
  name: string;
  kind: MarketKind;
  dex: string;
  assetId: number;
  collateral: string | null;
  sizeDecimals: number;
  delisted: boolean;
  maxLeverage: number | null;
  markPrice: string | null;
  oraclePrice: string | null;
  midPrice: string | null;
  openInterest: string | null;
  fundingRate: string | null;
  volume24h: string | null;
  tokenId: string | null;
}

export interface CoreState {
  network: Network;
  capturedAt: string;
  dexes: {
    dex: string;
    name: string;
    collateral: string | null;
    markets: number;
  }[];
  markets: CoreMarket[];
}

const networkOf = (testnet: boolean): Network =>
  testnet ? 'testnet' : 'mainnet';
const newClient = (testnet: boolean) =>
  new RestClient({ testnet }, { timeout: 10_000 });
const tokensByIndex = (spot: SpotMeta) =>
  new Map(spot.tokens.map((token) => [token.index, token]));
const iso = (time: number) => new Date(time).toISOString();

export class InputError extends Error {}

function address(value: string | undefined, label = '--user'): string {
  if (!value || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new InputError(
      label + ' must be a public address: 0x followed by 40 hex digits.',
    );
  }
  return value.toLowerCase();
}

function integer(
  value: string,
  label: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new InputError(
      label + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}

async function inBatches<T, R>(
  items: readonly T[],
  size: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    results.push(...(await Promise.all(items.slice(i, i + size).map(run))));
  }
  return results;
}

async function selectDexes(client: RestClient, selection: string) {
  const all = (await client.getPerpDexs())
    .map((dex, index) => ({
      dex: index === 0 ? '' : dex?.name ?? '',
      name:
        index === 0
          ? 'Default perpetual DEX'
          : dex?.fullName || dex?.name || '',
      index,
      present: index === 0 || dex !== null,
    }))
    .filter((dex) => dex.present);
  if (selection === 'all') return all;
  const wanted = [...new Set(selection.split(',').map((s) => s.trim()))];
  return wanted.map((name) => {
    const key = name === 'default' ? '' : name;
    const found = all.find(
      (d) => d.dex === key && (name === 'default' || name !== ''),
    );
    if (!found)
      throw new InputError(
        'Unknown perpetual DEX: ' +
          name +
          '. Use default, all or a HIP-3 DEX name.',
      );
    return found;
  });
}

export async function readCoreState(
  client: RestClient,
  testnet = false,
  selection = 'default',
): Promise<CoreState> {
  const [dexes, spotData] = await Promise.all([
    selectDexes(client, selection),
    client.getSpotAssetContexts(),
  ]);
  const [spot, spotContexts] = spotData;
  const tokens = tokensByIndex(spot);
  const perps = await inBatches(dexes, 3, async (dex) => ({
    dex,
    data: await client.getPerpAssetContexts(dex.dex ? { dex: dex.dex } : {}),
  }));
  const markets: CoreMarket[] = [];
  const dexInfo: CoreState['dexes'] = [];

  for (const {
    dex,
    data: [meta, contexts],
  } of perps) {
    if (meta.universe.length !== contexts.length) {
      throw new Error(
        'Perpetual metadata and market contexts have different lengths.',
      );
    }
    const collateral = tokens.get(meta.collateralToken)?.name ?? null;
    dexInfo.push({
      dex: dex.dex,
      name: dex.name,
      collateral,
      markets: meta.universe.length,
    });
    meta.universe.forEach((asset, i) => {
      const ctx: PerpAssetContext = contexts[i];
      markets.push({
        coin: asset.name,
        name: asset.name,
        kind: dex.index === 0 ? 'perpetual' : 'hip3',
        dex: dex.dex,
        assetId: dex.index === 0 ? i : 100_000 + dex.index * 10_000 + i,
        collateral,
        sizeDecimals: asset.szDecimals,
        delisted: asset.isDelisted ?? false,
        maxLeverage: asset.maxLeverage,
        markPrice: ctx.markPx,
        oraclePrice: ctx.oraclePx,
        midPrice: ctx.midPx,
        openInterest: ctx.openInterest,
        fundingRate: ctx.funding,
        volume24h: ctx.dayNtlVlm,
        tokenId: null,
      });
    });
  }

  const contextByCoin = new Map<string, SpotAssetContext>(
    spotContexts.map((ctx) => [ctx.coin, ctx]),
  );
  for (const pair of spot.universe) {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    if (!base || !quote)
      throw new Error('Unknown token in Spot pair ' + pair.name + '.');
    const ctx = contextByCoin.get(pair.name);
    markets.push({
      coin: pair.name,
      name: base.name + '/' + quote.name,
      kind: 'spot',
      dex: '',
      assetId: 10_000 + pair.index,
      collateral: quote.name,
      sizeDecimals: base.szDecimals,
      delisted: false,
      maxLeverage: null,
      markPrice: ctx?.markPx ?? null,
      oraclePrice: null,
      midPrice: ctx?.midPx ?? null,
      openInterest: null,
      fundingRate: null,
      volume24h: ctx?.dayNtlVlm ?? null,
      tokenId: base.tokenId,
    });
  }
  return {
    network: networkOf(testnet),
    capturedAt: new Date().toISOString(),
    dexes: dexInfo,
    markets,
  };
}

export async function resolveMarket(
  client: RestClient,
  input: string,
): Promise<CoreMarket> {
  const [kindPrefix, ...rest] = input.split('=');
  let query = input;
  let kind: 'spot' | 'perpetual' | undefined;
  if (rest.length) {
    if (
      (kindPrefix !== 'spot' && kindPrefix !== 'perp') ||
      rest.length !== 1 ||
      !rest[0]
    ) {
      throw new InputError(
        'Use spot=HYPE/USDC or perp=BTC to distinguish market types.',
      );
    }
    kind = kindPrefix === 'spot' ? 'spot' : 'perpetual';
    query = rest[0];
  }
  const dex =
    kind !== 'spot' && query.includes(':') ? query.split(':')[0] : 'default';
  const state = await readCoreState(client, false, dex);
  const exact = state.markets.filter(
    (m) => m.coin === query || m.name === query,
  );
  const candidates = exact.length
    ? exact
    : state.markets.filter(
        (m) =>
          m.coin.toLowerCase() === query.toLowerCase() ||
          m.name.toLowerCase() === query.toLowerCase(),
      );
  const matches = candidates.filter(
    (m) => !kind || (kind === 'spot' ? m.kind === 'spot' : m.kind !== 'spot'),
  );
  if (matches.length === 0)
    throw new InputError('Unknown HyperCore market: ' + input + '.');
  const canonicalCoin = matches.find((m) => m.coin === query);
  if (matches.length === 1) return matches[0];
  if (canonicalCoin) return canonicalCoin;
  throw new InputError(
    'Ambiguous market ' + input + '. Prefix it with spot= or perp=.',
  );
}

function depth(levels: OrderBookLevel[], limit: number) {
  return levels.slice(0, limit).reduce(
    (sum, level) => ({
      size: sum.size + Number(level.sz),
      notional: sum.notional + Number(level.sz) * Number(level.px),
      orders: sum.orders + level.n,
    }),
    { size: 0, notional: 0, orders: 0 },
  );
}

export function summariseBook(book: OrderBookResponse, levels = 10) {
  const [bids, asks] = book.levels;
  const bid = bids[0] ? Number(bids[0].px) : null;
  const ask = asks[0] ? Number(asks[0].px) : null;
  const spread = bid !== null && ask !== null ? ask - bid : null;
  return {
    coin: book.coin,
    time: iso(book.time),
    bestBid: bids[0]?.px ?? null,
    bestAsk: asks[0]?.px ?? null,
    spread,
    spreadBps:
      spread !== null && bid !== null && ask !== null && bid + ask > 0
        ? (spread / ((bid + ask) / 2)) * 10_000
        : null,
    bids: depth(bids, levels),
    asks: depth(asks, levels),
    bidLevels: bids.slice(0, levels),
    askLevels: asks.slice(0, levels),
  };
}

export async function readMarket(
  client: RestClient,
  input: string,
  limit = 10,
) {
  const market = await resolveMarket(client, input);
  if (market.delisted) return { market, orderBook: null, recentTrades: [] };
  const [book, trades] = await Promise.all([
    client.getOrderBook({ coin: market.coin }),
    client.getRecentTrades({ coin: market.coin }),
  ]);
  return {
    market,
    orderBook: summariseBook(book, limit),
    recentTrades: [...trades]
      .sort((a, b) => b.time - a.time)
      .slice(0, limit)
      .map((t: Trade) => ({
        ...t,
        utc: iso(t.time),
      })),
  };
}

// Subtract decimal strings without binary floating-point rounding.
function subtract(a: string, b: string): string {
  const parts = [a, b].map((value) => {
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
    if (!match) throw new Error('Invalid decimal value: ' + value);
    return match;
  });
  const scale = Math.max(parts[0][3]?.length ?? 0, parts[1][3]?.length ?? 0);
  const values = parts.map((m) => {
    const n = BigInt(m[2] + (m[3] ?? '').padEnd(scale, '0'));
    return m[1] ? -n : n;
  });
  const result = values[0] - values[1];
  const sign = result < 0n ? '-' : '';
  const digits = (result < 0n ? -result : result)
    .toString()
    .padStart(scale + 1, '0');
  if (!scale) return sign + digits;
  const fraction = digits.slice(-scale).replace(/0+$/, '');
  return sign + digits.slice(0, -scale) + (fraction ? '.' + fraction : '');
}

export async function resolveAccount(client: RestClient, input: string) {
  const requested = address(input);
  const role = await client.getUserRole({ user: requested });
  if (role.role === 'missing')
    throw new InputError(
      'No HyperCore account was found for ' + requested + ' on this network.',
    );
  return {
    requested,
    role: role.role,
    user: role.role === 'agent' ? role.data.user.toLowerCase() : requested,
    master: role.role === 'subAccount' ? role.data.master.toLowerCase() : null,
  };
}

function perpetualAccount(
  dex: string,
  collateral: string | null,
  state: PerpAccountSummaryResponse,
) {
  return {
    dex,
    collateral,
    time: iso(state.time),
    accountValue: state.marginSummary.accountValue,
    marginUsed: state.marginSummary.totalMarginUsed,
    positionValue: state.marginSummary.totalNtlPos,
    withdrawable: state.withdrawable,
    positions: state.assetPositions.map(({ position }) => position),
  };
}

export async function readAccount(
  client: RestClient,
  input: string,
  testnet = false,
  selection = 'default',
) {
  const identity = await resolveAccount(client, input);
  const user = identity.user;
  const startedAt = new Date().toISOString();
  const [spotMeta, dexes] = await Promise.all([
    client.getSpotMetadata(),
    selectDexes(client, selection),
  ]);
  const tokens = tokensByIndex(spotMeta);
  const [mode, spot, staking, vaults] = await Promise.all([
    client.getUserAbstraction({ user }),
    client.getSpotBalances({ user }),
    client.getStakingSummary({ user }),
    client.getUserVaultDeposits({ user }),
  ]);
  const perpetuals = await inBatches(dexes, 2, async ({ dex, name }) => {
    const params = dex ? { user, dex } : { user };
    const [meta, state, orders] = await Promise.all([
      client.getPerpMetadata(dex ? { dex } : {}),
      client.getPerpAccountSummary(params),
      client.getFrontendOpenOrders(params),
    ]);
    return {
      ...perpetualAccount(
        dex,
        tokens.get(meta.collateralToken)?.name ?? null,
        state,
      ),
      name,
      openOrders: orders,
    };
  });
  return {
    network: networkOf(testnet),
    identity,
    mode,
    startedAt,
    completedAt: new Date().toISOString(),
    note:
      mode === 'unifiedAccount' || mode === 'portfolioMargin'
        ? 'Spot holds the trading balance shared by Spot and perpetuals. Do not add Spot and perpetual values together.'
        : 'Spot, perpetual, staking and vault balances are reported separately.',
    spot: spot.balances.map((balance) => ({
      ...balance,
      tokenId: tokens.get(balance.token)?.tokenId ?? null,
      totalMinusHold: subtract(balance.total, balance.hold),
    })),
    tokenToAvailableAfterMaintenance:
      spot.tokenToAvailableAfterMaintenance ?? null,
    perpetuals,
    staking,
    vaults: vaults.map((v) => ({
      ...v,
      lockedUntil: iso(v.lockedUntilTimestamp),
    })),
  };
}

export interface Activity {
  kind: 'fill' | 'funding' | 'ledger';
  time: number;
  utc: string;
  hash: string | null;
  orderId: number | null;
  description: string;
  data: unknown;
}

export async function readActivity(
  client: RestClient,
  input: string,
  days = 7,
  filter: { hash?: string; orderId?: string } = {},
) {
  const { user } = await resolveAccount(client, input);
  if (filter.hash !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(filter.hash)) {
    throw new InputError('--hash must be 0x followed by 64 hex digits.');
  }
  const endTime = Date.now();
  const startTime = endTime - days * 86_400_000;
  const [fills, funding, ledger] = await Promise.all([
    client.getUserFillsByTime({
      user,
      startTime,
      endTime,
      aggregateByTime: false,
    }),
    client.getUserFundingHistory({ user, startTime, endTime }),
    client.getUserNonFundingLedgerUpdates({ user, startTime, endTime }),
  ]);
  const txHash = (hash: string) =>
    /^0x0+$/.test(hash) ? null : hash.toLowerCase();
  const base = (time: number, hash: string) => ({
    time,
    utc: iso(time),
    hash: txHash(hash),
  });
  const events: Activity[] = [
    ...fills.map(
      (fill): Activity => ({
        ...base(fill.time, fill.hash),
        kind: 'fill',
        orderId: fill.oid,
        description:
          fill.dir + ' ' + fill.sz + ' ' + fill.coin + ' at ' + fill.px,
        data: fill,
      }),
    ),
    ...funding.map(
      (f): Activity => ({
        ...base(f.time, f.hash),
        kind: 'funding',
        orderId: null,
        description: 'Funding ' + f.delta.usdc + ' for ' + f.delta.coin,
        data: f,
      }),
    ),
    ...ledger.map(
      (entry): Activity => ({
        ...base(entry.time, entry.hash),
        kind: 'ledger',
        orderId: null,
        description: entry.delta.type,
        data: entry,
      }),
    ),
  ].sort((a, b) => b.time - a.time);

  let order = null;
  if (filter.orderId !== undefined) {
    if (!/^(?:\d{1,16}|0x[0-9a-fA-F]{32})$/.test(filter.orderId)) {
      throw new InputError(
        '--order must be a numeric order ID or a 0x client order ID with 32 hex digits.',
      );
    }
    order = await client.getOrderStatus({ user, oid: filter.orderId });
  }
  const orderId = filter.orderId?.startsWith('0x')
    ? order?.status === 'order'
      ? order.order.order.oid
      : null
    : filter.orderId !== undefined
      ? Number(filter.orderId)
      : null;
  const matching = events.filter(
    (event) =>
      (filter.hash === undefined || event.hash === filter.hash.toLowerCase()) &&
      (filter.orderId === undefined ||
        (orderId !== null && event.orderId === orderId)),
  );
  return {
    user,
    start: iso(startTime),
    end: iso(endTime),
    returnedByApi: {
      fills: fills.length,
      funding: funding.length,
      ledger: ledger.length,
    },
    scope:
      'One response from each history endpoint; narrow --days to inspect a shorter period.',
    warnings: [
      ...(fills.length >= 2000
        ? [
            'Fills reached the 2000-row response limit. Use a smaller --days value to inspect a shorter period.',
          ]
        : []),
      ...(ledger.length >= 2000
        ? [
            'Ledger updates reached the 2000-row response limit. Use a smaller --days value to inspect a shorter period.',
          ]
        : []),
    ],
    order,
    count: matching.length,
    events: matching,
  };
}

export async function readValidators(client: RestClient) {
  const validators = await client.getValidatorSummaries();
  const total = validators.reduce((sum, v) => sum + v.stake, 0);
  return [...validators]
    .sort((a, b) => b.stake - a.stake)
    .map((v) => ({
      name: v.name,
      validator: v.validator,
      signer: v.signer,
      active: v.isActive,
      jailed: v.isJailed,
      recentBlocks: v.nRecentBlocks,
      stake: v.stake,
      stakeShare: total > 0 ? v.stake / total : null,
      dailyUptime:
        v.stats.find(([period]) => period === 'day')?.[1].uptimeFraction ??
        null,
    }));
}

export function compareStates(before: CoreState, after: CoreState) {
  if (before.network !== after.network)
    throw new InputError('Snapshots must come from the same network.');
  const sameDexes = (s: CoreState) =>
    s.dexes
      .map((d) => d.dex)
      .sort()
      .join(',');
  if (sameDexes(before) !== sameDexes(after))
    throw new InputError('Snapshots must include the same perpetual DEXs.');
  // Include the market kind because identifiers are scoped to each market type.
  const key = (m: CoreMarket) =>
    (m.kind === 'spot' ? 'spot:' : 'perp:') + m.coin;
  const old = new Map(before.markets.map((m) => [key(m), m]));
  const current = new Map(after.markets.map((m) => [key(m), m]));
  const changes = after.markets.flatMap((m) => {
    const p = old.get(key(m));
    if (!p) return [];
    const previous = p.markPrice === null ? null : Number(p.markPrice);
    const next = m.markPrice === null ? null : Number(m.markPrice);
    return [
      {
        coin: m.coin,
        name: m.name,
        kind: m.kind,
        previousMarkPrice: p.markPrice,
        markPrice: m.markPrice,
        markChangePercent:
          previous !== null && next !== null && previous > 0
            ? ((next - previous) / previous) * 100
            : null,
        previousOpenInterest: p.openInterest,
        openInterest: m.openInterest,
        previousFundingRate: p.fundingRate,
        fundingRate: m.fundingRate,
        delistingChanged: p.delisted !== m.delisted,
        delisted: m.delisted,
      },
    ];
  });
  return {
    network: after.network,
    from: before.capturedAt,
    to: after.capturedAt,
    listed: after.markets
      .filter((m) => !old.has(key(m)))
      .map(({ coin, name, kind }) => ({ coin, name, kind })),
    removed: before.markets
      .filter((m) => !current.has(key(m)))
      .map(({ coin, name, kind }) => ({ coin, name, kind })),
    changes,
  };
}

async function loadState(file: string): Promise<CoreState> {
  const value: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (
    typeof value !== 'object' ||
    value === null ||
    !('network' in value) ||
    (value.network !== 'mainnet' && value.network !== 'testnet') ||
    !('capturedAt' in value) ||
    typeof value.capturedAt !== 'string' ||
    !('markets' in value) ||
    !Array.isArray(value.markets) ||
    !('dexes' in value) ||
    !Array.isArray(value.dexes)
  ) {
    throw new InputError(file + ' is not a saved markets snapshot.');
  }
  const validMarket = (m: unknown): boolean =>
    typeof m === 'object' &&
    m !== null &&
    'coin' in m &&
    typeof m.coin === 'string' &&
    'kind' in m &&
    (m.kind === 'spot' || m.kind === 'perpetual' || m.kind === 'hip3') &&
    'markPrice' in m &&
    (m.markPrice === null || typeof m.markPrice === 'string');
  const validDex = (d: unknown): boolean =>
    typeof d === 'object' &&
    d !== null &&
    'dex' in d &&
    typeof d.dex === 'string';
  if (!value.markets.every(validMarket) || !value.dexes.every(validDex)) {
    throw new InputError(file + ' contains invalid market or DEX records.');
  }
  return value as CoreState;
}

export async function watchCore(
  client: RestClient,
  input: string,
  seconds: number,
  testnet: boolean,
  userInput?: string,
) {
  const market = await resolveMarket(client, input);
  if (market.delisted) throw new InputError('Cannot watch a delisted market.');
  const user = userInput
    ? (await resolveAccount(client, userInput)).user
    : undefined;
  const ws = new WebsocketClient({ testnet }, { ...DefaultLogger, info() {} });
  const counts: Record<string, number> = {};
  const latest: Record<string, unknown> = {};
  const trades = new Map<string, Trade>();
  try {
    await new Promise<void>((done, fail) => {
      const stop = () => {
        cleanup();
        done();
      };
      const timer = setTimeout(stop, seconds * 1000);
      function cleanup() {
        clearTimeout(timer);
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
      }
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      ws.on('exception', (error) =>
        console.error('WebSocket exception:', error),
      );
      ws.on('message', (event) => {
        let data: unknown;
        switch (event.channel) {
          case 'l2Book':
            if (event.data.coin !== market.coin) return;
            data = summariseBook(event.data, 5);
            break;
          case 'activeAssetCtx':
          case 'activeSpotAssetCtx':
            if (event.data.coin !== market.coin) return;
            data = event.data;
            break;
          case 'trades': {
            const added: Trade[] = [];
            for (const trade of event.data) {
              if (trade.coin !== market.coin) continue;
              const key = trade.time + ':' + trade.tid;
              if (trades.has(key)) continue;
              trades.set(key, trade);
              added.push(trade);
            }
            if (!added.length) return;
            data = added;
            break;
          }
          case 'allDexsClearinghouseState':
            data = event.data.clearinghouseStates
              .filter(
                ([, state]) =>
                  state.assetPositions.length > 0 ||
                  Number(state.marginSummary.accountValue) !== 0,
              )
              .map(([dex, state]) => perpetualAccount(dex, null, state));
            break;
          case 'spotState':
            data = event.data.spotState.balances;
            break;
          case 'userFills':
            data = event.data;
            break;
          default:
            return;
        }
        counts[event.channel] = (counts[event.channel] ?? 0) + 1;
        latest[event.channel] = data;
        console.error(
          JSON.stringify({
            receivedAt: new Date().toISOString(),
            channel: event.channel,
            data,
          }),
        );
      });
      const topics: WebsocketSubscription[] = [
        { type: 'l2Book', coin: market.coin },
        { type: 'activeAssetCtx', coin: market.coin },
        { type: 'trades', coin: market.coin },
      ];
      if (user)
        topics.push(
          { type: 'allDexsClearinghouseState', user },
          { type: 'spotState', user },
        );
      ws.subscribe(topics).catch((error: unknown) => {
        cleanup();
        fail(error);
      });
    });
  } finally {
    ws.closeAll();
  }
  return {
    network: networkOf(testnet),
    market: market.name,
    user: user ?? null,
    counts,
    uniqueTrades: trades.size,
    latest,
  };
}

function filterMarkets(
  state: CoreState,
  kind?: string,
  search?: string,
  includeDelisted = false,
) {
  if (kind && !['perpetual', 'hip3', 'spot'].includes(kind)) {
    throw new InputError('--kind must be perpetual, hip3 or spot.');
  }
  return state.markets
    .filter(
      (m) =>
        (includeDelisted || !m.delisted) &&
        (!kind || m.kind === kind) &&
        (!search ||
          m.name.toLowerCase().includes(search.toLowerCase()) ||
          m.coin.toLowerCase().includes(search.toLowerCase())),
    )
    .sort((a, b) => Number(b.volume24h ?? 0) - Number(a.volume24h ?? 0));
}

const page =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HyperCore explorer</title>' +
  '<style>body{font:16px system-ui;margin:2rem;max-width:1100px}input,select,button{font:inherit;padding:.5rem;margin:.2rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f4f4;padding:1rem}</style>' +
  '<h1>HyperCore explorer</h1><form id="f"><select id="kind"><option value="markets">Markets</option><option value="market">One market</option><option value="account">Account</option><option value="activity">Account activity</option><option value="validators">Validators</option></select>' +
  '<input id="q" aria-label="Market or public address" placeholder="Market, e.g. BTC or spot=HYPE/USDC, or public address" size="60"><button>Read</button></form><pre id="out">Choose a query.</pre>' +
  '<script>const f=document.getElementById("f");function query(){const k=document.getElementById("kind").value;const q=document.getElementById("q").value.trim();const p=new URLSearchParams();if(k==="markets"&&q)p.set("search",q);if(k==="market")p.set("market",q);if(k==="account"||k==="activity")p.set("user",q);return fetch("/api/"+k+"?"+p).then(r=>r.json()).then(d=>document.getElementById("out").textContent=JSON.stringify(d,null,2)).catch(e=>document.getElementById("out").textContent=String(e));}f.onsubmit=e=>{e.preventDefault();query()};query();</script></html>';

export function createCoreServer(
  client: RestClient,
  testnet = false,
  selection = 'default',
) {
  let cached: { at: number; value: Promise<CoreState> } | undefined;
  function markets() {
    if (!cached || Date.now() - cached.at > 15_000) {
      const entry = {
        at: Date.now(),
        value: readCoreState(client, testnet, selection),
      };
      cached = entry;
      entry.value.catch(() => {
        if (cached === entry) cached = undefined;
      });
    }
    return cached.value;
  }
  const send = (res: ServerResponse, status: number, data: unknown) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(data, null, 2));
  };
  let active = 0;
  return createServer(async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      send(res, 405, { error: 'Only GET is supported.' });
      return;
    }
    if (active >= 4) {
      send(res, 503, {
        error: 'Too many concurrent requests. Try again shortly.',
      });
      return;
    }
    active++;
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const p = url.searchParams;
      const limit = integer(p.get('limit') ?? '20', 'limit', 1, 2000);
      switch (url.pathname) {
        case '/':
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(page);
          break;
        case '/api/markets': {
          const state = await markets();
          const rows = filterMarkets(
            state,
            p.get('kind') ?? undefined,
            p.get('search') ?? undefined,
          );
          send(res, 200, {
            network: state.network,
            capturedAt: state.capturedAt,
            dexes: state.dexes,
            total: rows.length,
            markets: rows.slice(0, limit),
          });
          break;
        }
        case '/api/market':
          send(
            res,
            200,
            await readMarket(
              client,
              p.get('market') ?? 'BTC',
              Math.min(limit, 20),
            ),
          );
          break;
        case '/api/account':
          send(
            res,
            200,
            await readAccount(
              client,
              address(p.get('user') ?? undefined, 'user'),
              testnet,
              selection,
            ),
          );
          break;
        case '/api/activity': {
          const result = await readActivity(
            client,
            address(p.get('user') ?? undefined, 'user'),
            integer(p.get('days') ?? '7', 'days', 1, 365),
            {
              hash: p.get('hash') ?? undefined,
              orderId: p.get('order') ?? undefined,
            },
          );
          send(res, 200, { ...result, events: result.events.slice(0, limit) });
          break;
        }
        case '/api/validators':
          send(res, 200, (await readValidators(client)).slice(0, limit));
          break;
        default:
          send(res, 404, { error: 'Unknown route.' });
      }
    } catch (error) {
      send(res, error instanceof InputError ? 400 : 502, {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      active--;
    }
  });
}

function csv(markets: CoreMarket[]): string {
  const columns: (keyof CoreMarket)[] = [
    'coin',
    'name',
    'kind',
    'dex',
    'assetId',
    'collateral',
    'sizeDecimals',
    'delisted',
    'maxLeverage',
    'markPrice',
    'oraclePrice',
    'midPrice',
    'openInterest',
    'fundingRate',
    'volume24h',
    'tokenId',
  ];
  const cell = (v: string | number | boolean | null) => {
    let s = v === null ? '' : String(v);
    if (typeof v === 'string' && !/^@\d+$/.test(s) && /^[=+@\-\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  return (
    [
      columns.join(','),
      ...markets.map((m) => columns.map((c) => cell(m[c])).join(',')),
    ].join('\n') + '\n'
  );
}

const usage = [
  'Commands: overview, markets, market, account, activity, validators, compare, watch, serve',
  '  markets --dexes all --kind hip3 --out markets.csv --format csv',
  '  markets --dexes all --out before.json',
  '  market --market BTC',
  '  account --user 0x... --dexes all',
  '  activity --user 0x... --days 7 [--hash 0x... | --order 123]',
  '  compare --before before.json --after after.json',
  '  watch --market "spot=HYPE/USDC" --seconds 10',
  '  serve --port 8080',
  'Add --testnet to read Hyperliquid Testnet.',
].join('\n');

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      testnet: { type: 'boolean', default: false },
      dexes: { type: 'string', default: 'default' },
      kind: { type: 'string' },
      search: { type: 'string' },
      'include-delisted': { type: 'boolean', default: false },
      market: { type: 'string', default: 'BTC' },
      user: { type: 'string' },
      days: { type: 'string', default: '7' },
      hash: { type: 'string' },
      order: { type: 'string' },
      limit: { type: 'string', default: '20' },
      before: { type: 'string' },
      after: { type: 'string' },
      seconds: { type: 'string', default: '10' },
      port: { type: 'string', default: '8080' },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0];
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1)
    throw new InputError('Pass one command.\n' + usage);
  if (v.format !== 'json' && !(v.format === 'csv' && command === 'markets')) {
    throw new InputError('Use --format json, or --format csv with markets.');
  }
  const testnet = v.testnet ?? false;
  const client = newClient(testnet);
  const limit = integer(v.limit, '--limit', 1, 10_000);
  let result: unknown;
  let text: string | undefined;

  switch (command) {
    case 'overview': {
      const [dexes, spot, status] = await Promise.all([
        client.getPerpDexs(),
        client.getSpotMetadata(),
        client.getExchangeStatus(),
      ]);
      result = {
        network: networkOf(testnet),
        status,
        perpetualDexes: dexes.flatMap((d, index) =>
          index === 0
            ? [
                {
                  dex: 'default',
                  name: 'Default perpetual DEX',
                  assetIdBase: 0,
                },
              ]
            : d
              ? [
                  {
                    dex: d.name,
                    name: d.fullName,
                    assetIdBase: 100_000 + index * 10_000,
                  },
                ]
              : [],
        ),
        spotTokens: spot.tokens.length,
        spotPairs: spot.universe.length,
      };
      break;
    }
    case 'markets': {
      filterMarkets(
        { network: networkOf(testnet), capturedAt: '', dexes: [], markets: [] },
        v.kind,
      );
      if (
        v.out &&
        v.format === 'json' &&
        (v.kind || v.search || v['include-delisted'])
      ) {
        throw new InputError(
          'A saved JSON snapshot includes every market. Remove --kind, --search and --include-delisted, or use --format csv.',
        );
      }
      const state = await readCoreState(client, testnet, v.dexes);
      const rows = filterMarkets(
        state,
        v.kind,
        v.search,
        v['include-delisted'],
      );
      result = v.out
        ? state
        : { ...state, total: rows.length, markets: rows.slice(0, limit) };
      if (v.format === 'csv') text = csv(rows);
      break;
    }
    case 'market':
      result = await readMarket(client, v.market, Math.min(limit, 20));
      break;
    case 'account':
      result = await readAccount(client, address(v.user), testnet, v.dexes);
      break;
    case 'activity': {
      const activity = await readActivity(
        client,
        address(v.user),
        integer(v.days, '--days', 1, 365),
        {
          hash: v.hash,
          orderId: v.order,
        },
      );
      result = { ...activity, events: activity.events.slice(0, limit) };
      break;
    }
    case 'validators':
      result = (await readValidators(client)).slice(0, limit);
      break;
    case 'compare': {
      if (!v.before)
        throw new InputError('Pass --before with a saved markets JSON file.');
      const before = await loadState(v.before);
      const after = v.after
        ? await loadState(v.after)
        : await readCoreState(client, testnet, v.dexes);
      result = compareStates(before, after);
      break;
    }
    case 'watch':
      result = await watchCore(
        client,
        v.market,
        integer(v.seconds, '--seconds', 1, 3600),
        testnet,
        v.user,
      );
      break;
    case 'serve':
      const port = integer(v.port, '--port', 1, 65535);
      await selectDexes(client, v.dexes);
      createCoreServer(client, testnet, v.dexes).listen(
        port,
        '127.0.0.1',
        () => {
          console.log('HyperCore explorer: http://127.0.0.1:' + v.port);
        },
      );
      return;
    default:
      throw new InputError('Unknown command: ' + command + '\n' + usage);
  }
  const output = text ?? JSON.stringify(result, null, 2) + '\n';
  if (v.out) {
    await writeFile(v.out, output, { encoding: 'utf8', flag: 'wx' });
    console.log('Saved ' + output.length + ' characters to ' + v.out);
  } else {
    process.stdout.write(output);
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
