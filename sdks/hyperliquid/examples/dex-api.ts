import { appendFile, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type GetOrderBookRequest,
  type OrderBookResponse,
  WebsocketClient,
  DefaultLogger,
  type Trade,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type SpotOrderBookParams } from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetOrderbookParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient, type GetSpotOrderBookReq } from 'gateio-api';
import { CBAdvancedTradeClient as CoinbaseClient } from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotGetOrderBookParams,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient, type SpotGetDepthReq } from '@siebly/htx-api';

const EXCHANGES = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'kucoin',
  'gateio',
  'coinbase',
  'kraken',
  'htx',
] as const;
type Exchange = (typeof EXCHANGES)[number];

interface Level {
  price: number;
  size: number;
}

interface Book {
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
  receivedAt: string;
  exchangeTime: string | null;
  bids: Level[];
  asks: Level[];
}

type RawBook = Omit<Book, 'exchange' | 'receivedAt' | 'exchangeTime'> & {
  time?: string | number;
};

function level(
  price: string | number | undefined,
  size: string | number | undefined,
): Level {
  const p = Number(price);
  const s = Number(size);
  if (
    price === undefined ||
    size === undefined ||
    price === '' ||
    size === '' ||
    !Number.isFinite(p) ||
    !Number.isFinite(s) ||
    p <= 0 ||
    s < 0
  ) {
    throw new Error('The exchange returned an invalid order book level');
  }
  return { price: p, size: s };
}

function pairs(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows.map((row) => level(row[0], row[1]));
}

function required<T>(value: T | null | undefined, exchange: string): T {
  if (value === null || value === undefined) {
    throw new Error('No order book returned by ' + exchange);
  }
  return value;
}

async function requestBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<RawBook> {
  const usdt = { quote: 'USDT', market: 'spot' } as const;
  switch (exchange) {
    case 'hyperliquid':
      throw new Error('Use the Hyperliquid client');
    case 'binance': {
      const symbol = asset + 'USDT';
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await new BinanceClient().getOrderBook(params);
      return {
        ...usdt,
        symbol,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'bybit': {
      const symbol = asset + 'USDT';
      const params: GetOrderbookParamsV5 = {
        category: 'spot',
        symbol,
        limit: depth,
      };
      const res = await new BybitClient().getOrderbook(params);
      if (res.retCode !== 0) throw new Error(res.retMsg);
      return {
        ...usdt,
        symbol,
        time: res.result.ts,
        bids: pairs(res.result.b),
        asks: pairs(res.result.a),
      };
    }
    case 'okx': {
      const symbol = asset + '-USDT';
      const [book] = await new OkxClient().getOrderBook({
        instId: symbol,
        sz: String(depth),
      });
      const data = required(book, exchange);
      return {
        ...usdt,
        symbol,
        time: data.ts,
        bids: pairs(data.bids),
        asks: pairs(data.asks),
      };
    }
    case 'bitget': {
      const symbol = asset + 'USDT';
      const res = await new BitgetClient().getSpotOrderBookDepth({
        symbol,
        type: 'step0',
        limit: String(depth),
      });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'kucoin': {
      const symbol = asset + '-USDT';
      const res = await new KucoinClient().getOrderBookLevel100({ symbol });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.time,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'gateio': {
      const symbol = asset + '_USDT';
      const params: GetSpotOrderBookReq = {
        currency_pair: symbol,
        limit: depth,
      };
      const book = await new GateClient().getSpotOrderBook(params);
      return {
        ...usdt,
        symbol,
        time: book.update,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'coinbase': {
      const symbol = asset + '-USD';
      const { pricebook } = await new CoinbaseClient().getPublicProductBook({
        product_id: symbol,
        limit: depth,
      });
      return {
        symbol,
        quote: 'USD',
        market: 'spot',
        time: pricebook.time,
        bids: pricebook.bids.map((l) => level(l.price, l.size)),
        asks: pricebook.asks.map((l) => level(l.price, l.size)),
      };
    }
    case 'kraken': {
      const pair = (asset === 'BTC' ? 'XBT' : asset) + 'USD';
      const params: SpotGetOrderBookParams = { pair, count: depth };
      const res = await new KrakenClient().getOrderBook(params);
      const [entry] = Object.entries(res.result);
      const [symbol, book] = required(entry, exchange);
      return {
        symbol,
        quote: 'USD',
        market: 'spot',
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'htx': {
      const symbol = asset.toLowerCase() + 'usdt';
      const params: SpotGetDepthReq = {
        symbol,
        type: 'step0',
        depth: [5, 10, 20, 30].find((n) => n >= depth),
      };
      const res = await new HtxClient().getMarketDepth(params);
      const book = required(res.tick, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
  }
}

async function fetchBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<Book> {
  const { time, ...raw } = await requestBook(exchange, asset, depth);
  const positive = (l: Level) => l.size > 0;
  const bids = raw.bids
    .filter(positive)
    .sort((a, b) => b.price - a.price)
    .slice(0, depth);
  const asks = raw.asks
    .filter(positive)
    .sort((a, b) => a.price - b.price)
    .slice(0, depth);
  if (!bids.length || !asks.length)
    throw new Error('The order book has an empty side');
  let exchangeTime: string | null = null;
  if (time !== undefined && time !== '') {
    const date = new Date(
      typeof time === 'string' && /^\d+$/.test(time) ? Number(time) : time,
    );
    if (Number.isFinite(date.getTime())) exchangeTime = date.toISOString();
  }
  return {
    ...raw,
    exchange,
    receivedAt: new Date().toISOString(),
    exchangeTime,
    bids,
    asks,
  };
}

const VENUES = [...EXCHANGES, 'hyperliquid-spot'] as const;
type Venue = (typeof VENUES)[number];
type Side = 'buy' | 'sell';
interface DexBook extends Omit<Book, 'exchange'> {
  exchange: Venue;
}

class InputError extends Error {}
function check(condition: unknown, text: string): asserts condition {
  if (!condition) throw new InputError(text);
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function numeric(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function positive(value: string, name: string): number {
  const n = Number(value);
  check(
    /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) && Number.isFinite(n) && n > 0,
    name + ' must be a positive number',
  );
  return n;
}
function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  check(
    /^\d+$/.test(value) && Number.isSafeInteger(n) && n >= min && n <= max,
    name + ' must be an integer from ' + min + ' to ' + max,
  );
  return n;
}
async function timeout<T>(promise: Promise<T>, ms = 15000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Request timed out')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function assetName(value: string): string {
  check(
    /^[A-Za-z0-9]{1,20}$/.test(value),
    'asset must be a ticker such as BTC, ETH or HYPE',
  );
  // Preserve mixed-case Hyperliquid tickers such as kPEPE.
  return value.startsWith('k') ? value : value.toUpperCase();
}

function normalizeHyperliquid(book: OrderBookResponse, depth: number): RawBook {
  const [bids, asks] = book.levels;
  return {
    symbol: book.coin,
    quote: 'USDC',
    market:
      book.coin.startsWith('@') || book.coin.includes('/')
        ? 'spot'
        : 'perpetual',
    time: book.time,
    bids: bids
      .map((l) => level(l.px, l.sz))
      .filter((l) => l.size > 0)
      .slice(0, depth),
    asks: asks
      .map((l) => level(l.px, l.sz))
      .filter((l) => l.size > 0)
      .slice(0, depth),
  };
}

async function fetchHyperliquidBook(
  client: HyperliquidClient,
  coin: string,
  depth: number,
  venue: Venue = 'hyperliquid',
): Promise<DexBook> {
  const params: GetOrderBookRequest = { coin };
  const response: OrderBookResponse = required(
    await client.getOrderBook(params),
    venue,
  );
  const raw = normalizeHyperliquid(response, depth);
  return {
    exchange: venue,
    symbol: raw.symbol,
    quote: raw.quote,
    market: raw.market,
    receivedAt: new Date().toISOString(),
    exchangeTime: new Date(response.time).toISOString(),
    bids: raw.bids,
    asks: raw.asks,
  };
}

function normalizeLevels(book: DexBook, depth: number): DexBook {
  const bids = book.bids
    .filter((l) => l.size > 0)
    .sort((a, b) => b.price - a.price)
    .slice(0, depth);
  const asks = book.asks
    .filter((l) => l.size > 0)
    .sort((a, b) => a.price - b.price)
    .slice(0, depth);
  if (!bids.length || !asks.length)
    throw new Error('The order book has an empty side');
  if (bids[0].price >= asks[0].price)
    throw new Error('The order book is locked or crossed');
  return { ...book, bids, asks };
}

// #region estimate
export function estimate(levels: readonly Level[], quantity: number) {
  let remaining = quantity;
  let total = 0;
  let worstPrice: number | null = null;
  for (const l of levels) {
    const taken = Math.min(remaining, l.size);
    if (taken <= 0) continue;
    total += taken * l.price;
    remaining -= taken;
    worstPrice = l.price;
    if (remaining <= quantity * 1e-12) {
      remaining = 0;
      break;
    }
  }
  const filled = quantity - remaining;
  return {
    quantity: filled,
    total,
    average: filled > 0 ? total / filled : null,
    worstPrice,
    complete: remaining === 0,
  };
}
// #endregion estimate

// #region split
export function splitOrder(
  books: readonly DexBook[],
  side: Side,
  quantity: number,
) {
  const levels = books.flatMap((book) =>
    (side === 'buy' ? book.asks : book.bids).map((l) => ({ ...l, book })),
  );
  levels.sort((a, b) =>
    side === 'buy' ? a.price - b.price : b.price - a.price,
  );
  const selected = new Map<Venue, Level[]>();
  let remaining = quantity;
  for (const l of levels) {
    const taken = Math.min(remaining, l.size);
    const list = selected.get(l.book.exchange) ?? [];
    list.push({ price: l.price, size: taken });
    selected.set(l.book.exchange, list);
    remaining -= taken;
    if (remaining <= quantity * 1e-12) {
      remaining = 0;
      break;
    }
  }
  const allocations = [...selected].map(([exchange, list]) => {
    const b = required(
      books.find((item) => item.exchange === exchange),
      exchange,
    );
    const filled = list.reduce((sum, l) => sum + l.size, 0);
    const total = list.reduce((sum, l) => sum + l.size * l.price, 0);
    return {
      exchange,
      symbol: b.symbol,
      market: b.market,
      quote: b.quote,
      quantity: filled,
      total,
      average: total / filled,
      worstPrice: list[list.length - 1].price,
    };
  });
  const filled = quantity - remaining;
  const total = allocations.reduce((sum, p) => sum + p.total, 0);
  return {
    quantity: filled,
    total,
    average: filled > 0 ? total / filled : null,
    complete: remaining === 0,
    allocations,
  };
}
// #endregion split

function tradeRow(t: Trade) {
  return {
    coin: t.coin,
    time: new Date(t.time).toISOString(),
    side: t.side === 'B' ? 'buy' : 'sell',
    price: Number(t.px),
    size: Number(t.sz),
    value: Number(t.px) * Number(t.sz),
    buyer: t.users[0],
    seller: t.users[1],
    hash: t.hash,
    id: t.tid,
  };
}

function change(current: string, previous: string): number | null {
  const c = numeric(current);
  const p = numeric(previous);
  return c !== null && p !== null && p > 0 ? (c / p - 1) * 100 : null;
}

export function createDexApi(testnet = false) {
  const hl = new HyperliquidClient({ testnet }, { timeout: 10000 });
  const network = testnet ? 'testnet' : 'mainnet';
  let spotCache:
    | { expires: number; value: ReturnType<typeof hl.getSpotMetadata> }
    | undefined;

  function spotMetadata() {
    if (!spotCache || spotCache.expires < Date.now()) {
      const value = timeout(hl.getSpotMetadata());
      spotCache = { expires: Date.now() + 60000, value };
      value.catch(() => {
        if (spotCache?.value === value) spotCache = undefined;
      });
    }
    return spotCache.value;
  }

  async function resolveCoin(input: string): Promise<string> {
    check(
      /^(?:[A-Za-z0-9_:-]{1,60}|@[0-9]{1,10}|[A-Za-z0-9]{1,30}\/[A-Za-z0-9]{1,30})$/.test(
        input,
      ),
      'market must be a coin such as BTC, xyz:TSLA, HYPE/USDC or @107',
    );
    if (!input.includes('/')) {
      return input.startsWith('@') || input.includes(':')
        ? input
        : assetName(input);
    }
    const meta = await spotMetadata();
    const tokens = new Map(meta.tokens.map((t) => [t.index, t.name]));
    const pair = meta.universe.find(
      (p) =>
        (
          tokens.get(p.tokens[0]) +
          '/' +
          tokens.get(p.tokens[1])
        ).toUpperCase() === input.toUpperCase(),
    );
    check(pair, 'No Hyperliquid Spot market for ' + input);
    return pair.name;
  }

  async function listDexes() {
    const [dexes, metadata, spot] = await timeout(
      Promise.all([hl.getPerpDexs(), hl.getAllPerpMetadata(), spotMetadata()]),
    );
    const tokens = new Map(spot.tokens.map((t) => [t.index, t.name]));
    return dexes.map((dex, i) => {
      const meta = required(metadata[i], 'Hyperliquid DEX ' + i);
      return {
        dex: dex?.name ?? 'main',
        fullName: dex?.fullName ?? 'Hyperliquid',
        deployer: dex?.deployer ?? null,
        collateral:
          tokens.get(meta.collateralToken) ?? String(meta.collateralToken),
        activeMarkets: meta.universe.filter((a) => !a.isDelisted).length,
        delistedMarkets: meta.universe.filter((a) => a.isDelisted).length,
      };
    });
  }

  // #region markets
  async function listMarkets(dex = 'main', search = '', limit = 20) {
    let rows;
    if (dex === 'spot') {
      const [meta, contexts] = await timeout(hl.getSpotAssetContexts());
      const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
      const byCoin = new Map(contexts.map((c) => [c.coin, c]));
      rows = meta.universe.flatMap((pair) => {
        const ctx = byCoin.get(pair.name);
        const base = tokens.get(pair.tokens[0]);
        const quote = tokens.get(pair.tokens[1]);
        if (!ctx || !base || !quote) return [];
        return [
          {
            name: base.name + '/' + quote.name,
            coin: pair.name,
            dex: 'spot',
            market: 'spot',
            quote: quote.name,
            markPrice: numeric(ctx.markPx),
            midPrice: numeric(ctx.midPx),
            change24hPercent: change(ctx.markPx, ctx.prevDayPx),
            volume24h: numeric(ctx.dayNtlVlm),
            fundingHourly: null as number | null,
            openInterest: null as number | null,
          },
        ];
      });
    } else {
      let selected = dex;
      let collateral = 'USDC';
      if (dex !== 'main') {
        const info = (await listDexes()).filter(
          (d) => d.dex.toLowerCase() === dex.toLowerCase(),
        );
        const exact = info.find((d) => d.dex === dex);
        check(
          exact || info.length === 1,
          'Unknown or ambiguous DEX: ' + dex + '. Run dexes to list names.',
        );
        selected = (exact ?? info[0]).dex;
        collateral = (exact ?? info[0]).collateral;
      }
      const [meta, contexts] = await timeout(
        hl.getPerpAssetContexts(dex === 'main' ? {} : { dex: selected }),
      );
      rows = meta.universe.flatMap((asset, i) => {
        const ctx = contexts[i];
        if (asset.isDelisted || !ctx) return [];
        return [
          {
            name: asset.name,
            coin: asset.name,
            dex: selected,
            market: 'perpetual',
            quote: collateral,
            markPrice: numeric(ctx.markPx),
            midPrice: numeric(ctx.midPx),
            change24hPercent: change(ctx.markPx, ctx.prevDayPx),
            volume24h: numeric(ctx.dayNtlVlm),
            fundingHourly: numeric(ctx.funding),
            openInterest: numeric(ctx.openInterest),
          },
        ];
      });
    }
    const matches = rows.filter((r) =>
      r.name.toLowerCase().includes(search.toLowerCase()),
    );
    matches.sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0));
    return {
      dex,
      network,
      total: matches.length,
      markets: matches.slice(0, limit),
    };
  }
  // #endregion markets

  async function spotCoin(asset: string): Promise<string> {
    const meta = await spotMetadata();
    const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
    const wrapped: Record<string, [string, string]> = {
      BTC: ['UBTC', 'Unit Bitcoin'],
      ETH: ['UETH', 'Unit Ethereum'],
      SOL: ['USOL', 'Unit Solana'],
    };
    const candidates = meta.universe.filter((p) => {
      const base = tokens.get(p.tokens[0]);
      const quote = tokens.get(p.tokens[1]);
      if (!base || quote?.name !== 'USDC') return false;
      if (base.name === asset) return true;
      const alias = Object.hasOwn(wrapped, asset) ? wrapped[asset] : undefined;
      return (
        alias !== undefined &&
        base.name === alias[0] &&
        base.fullName === alias[1]
      );
    });
    const pair =
      candidates.find((p) => tokens.get(p.tokens[0])?.name === asset) ??
      candidates[0];
    if (!pair) throw new Error('No Hyperliquid USDC Spot market for ' + asset);
    return pair.name;
  }

  async function book(
    venue: Venue,
    asset: string,
    depth: number,
  ): Promise<DexBook> {
    if (testnet && venue !== 'hyperliquid' && venue !== 'hyperliquid-spot') {
      throw new InputError(
        'Testnet is available for hyperliquid and hyperliquid-spot only',
      );
    }
    if (venue === 'hyperliquid-spot') {
      return normalizeLevels(
        await fetchHyperliquidBook(hl, await spotCoin(asset), depth, venue),
        depth,
      );
    }
    const result =
      venue === 'hyperliquid'
        ? await fetchHyperliquidBook(hl, asset, depth)
        : await fetchBook(venue, asset, depth);
    return normalizeLevels(result, depth);
  }

  async function quote(
    asset: string,
    side: Side,
    quantity: number,
    venues: Venue[],
    depth = 20,
  ) {
    const started = Date.now();
    const results = await Promise.allSettled(
      venues.map((v) => timeout(book(v, asset, depth))),
    );
    const books: DexBook[] = [];
    const errors: { exchange: Venue; error: string }[] = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') books.push(r.value);
      else errors.push({ exchange: venues[i], error: message(r.reason) });
    });
    const times = books.map((b) => Date.parse(b.receivedAt));
    const receivedApartMs = times.length
      ? Math.max(...times) - Math.min(...times)
      : 0;
    const quotes = books.map((b) => {
      const mid = (b.bids[0].price + b.asks[0].price) / 2;
      const execution = estimate(side === 'buy' ? b.asks : b.bids, quantity);
      const impactBps =
        execution.average === null
          ? null
          : (side === 'buy'
              ? execution.average / mid - 1
              : 1 - execution.average / mid) * 10000;
      return {
        exchange: b.exchange,
        venueType:
          b.exchange === 'hyperliquid' || b.exchange === 'hyperliquid-spot'
            ? 'DEX'
            : 'CEX',
        symbol: b.symbol,
        market: b.market,
        quote: b.quote,
        mid,
        spreadBps: ((b.asks[0].price - b.bids[0].price) / mid) * 10000,
        ...execution,
        impactBps,
        receivedAt: b.receivedAt,
      };
    });
    quotes.sort((a, b) => {
      if (a.complete !== b.complete) return a.complete ? -1 : 1;
      if (!a.complete && !b.complete) return b.quantity - a.quantity;
      return side === 'buy'
        ? (a.average ?? 0) - (b.average ?? 0)
        : (b.average ?? 0) - (a.average ?? 0);
    });
    const spot = books.filter((b) => b.market === 'spot');
    const perpetual = books.filter((b) => b.market === 'perpetual');
    return {
      asset,
      side,
      quantity,
      network,
      durationMs: Date.now() - started,
      receivedApartMs,
      quotes,
      combined:
        receivedApartMs <= 5000
          ? {
              spot: spot.length ? splitOrder(spot, side, quantity) : null,
              perpetual: perpetual.length
                ? splitOrder(perpetual, side, quantity)
                : null,
            }
          : null,
      errors,
    };
  }

  async function trades(market: string, limit = 20) {
    const coin = await resolveCoin(market);
    const data = await timeout(hl.getRecentTrades({ coin }));
    return {
      coin,
      trades: [...data]
        .sort((a, b) => b.time - a.time)
        .slice(0, limit)
        .map(tradeRow),
    };
  }

  // #region wallet
  async function wallet(address: string, dex = 'main', limit = 10) {
    check(
      /^0x[0-9a-fA-F]{40}$/.test(address),
      'address must be a public 0x address with 40 hexadecimal characters',
    );
    check(
      /^[A-Za-z0-9_:-]{1,60}$/.test(dex) && dex !== 'spot',
      'wallet DEX must be main or a HIP-3 DEX name',
    );
    const account = dex === 'main' ? { user: address } : { user: address, dex };
    const [perp, spot, orders, fills] = await timeout(
      Promise.all([
        hl.getPerpAccountSummary(account),
        hl.getSpotBalances({ user: address }),
        hl.getOpenOrders(account),
        hl.getUserFills({ user: address }),
      ]),
    );
    return {
      address,
      dex,
      network,
      accountValue: Number(perp.marginSummary.accountValue),
      marginUsed: Number(perp.marginSummary.totalMarginUsed),
      withdrawable: Number(perp.withdrawable),
      spotBalances: spot.balances
        .filter((b) => Number(b.total) !== 0)
        .map((b) => ({
          coin: b.coin,
          total: Number(b.total),
          held: Number(b.hold),
        })),
      positions: perp.assetPositions.map(({ position: p }) => ({
        coin: p.coin,
        size: Number(p.szi),
        entryPrice: numeric(p.entryPx),
        value: Number(p.positionValue),
        unrealisedPnl: Number(p.unrealizedPnl),
        liquidationPrice: numeric(p.liquidationPx),
      })),
      openOrders: orders,
      recentFills: [...fills]
        .sort((a, b) => b.time - a.time)
        .slice(0, limit)
        .map((f) => ({
          coin: f.coin,
          time: new Date(f.time).toISOString(),
          side: f.side === 'B' ? 'buy' : 'sell',
          price: Number(f.px),
          size: Number(f.sz),
          direction: f.dir,
        })),
    };
  }
  // #endregion wallet

  return { listDexes, listMarkets, quote, trades, wallet, resolveCoin };
}

type Api = ReturnType<typeof createDexApi>;
type Params = Record<string, string | undefined>;

function venuesFor(value: string | undefined, testnet: boolean): Venue[] {
  if (value === undefined)
    return testnet ? ['hyperliquid', 'hyperliquid-spot'] : [...VENUES];
  const result: Venue[] = [];
  for (const v of value.split(',').map((item) => item.trim())) {
    check((VENUES as readonly string[]).includes(v), 'Unknown exchange: ' + v);
    check(
      !testnet || v === 'hyperliquid' || v === 'hyperliquid-spot',
      'Testnet is available for hyperliquid and hyperliquid-spot only',
    );
    if (!result.includes(v as Venue)) result.push(v as Venue);
  }
  return result;
}

async function execute(
  api: Api,
  command: string,
  p: Params,
  testnet: boolean,
): Promise<unknown> {
  const allowed: Record<string, string[]> = {
    dexes: [],
    markets: ['dex', 'search', 'limit'],
    quote: ['asset', 'side', 'quantity', 'exchanges', 'depth'],
    trades: ['market', 'limit'],
    wallet: ['address', 'dex', 'limit'],
  };
  check(Object.hasOwn(allowed, command), 'Unknown command: ' + command);
  for (const key of Object.keys(p)) {
    check(
      p[key] === undefined || allowed[command].includes(key),
      'Unsupported option for ' + command + ': ' + key,
    );
  }
  switch (command) {
    case 'dexes':
      return api.listDexes();
    case 'markets':
      return api.listMarkets(
        p.dex ?? 'main',
        p.search ?? '',
        integer(p.limit ?? '20', 'limit', 1, 1000),
      );
    case 'quote': {
      const side = p.side ?? 'buy';
      check(side === 'buy' || side === 'sell', 'side must be buy or sell');
      return api.quote(
        assetName(p.asset ?? 'BTC'),
        side,
        positive(p.quantity ?? '0.01', 'quantity'),
        venuesFor(p.exchanges, testnet),
        integer(p.depth ?? '20', 'depth', 5, 20),
      );
    }
    case 'trades':
      return api.trades(
        p.market ?? 'BTC',
        integer(p.limit ?? '20', 'limit', 1, 100),
      );
    case 'wallet':
      return api.wallet(
        p.address ?? '',
        p.dex ?? 'main',
        integer(p.limit ?? '10', 'limit', 1, 100),
      );
    default:
      throw new InputError('Unknown command: ' + command);
  }
}

// #region stream
async function stream(
  api: Api,
  market: string,
  seconds: number,
  testnet: boolean,
  out?: string,
) {
  const coin = await api.resolveCoin(market);
  const ws = new WebsocketClient(
    { testnet },
    { ...DefaultLogger, info() {}, trace() {} },
  );
  const topics: WebsocketSubscription[] = [
    { type: 'l2Book', coin },
    { type: 'trades', coin },
  ];
  if (out) await writeFile(out, '', { flag: 'wx', mode: 0o600 });
  let writes = Promise.resolve();
  let count = 0;
  let ended = false;
  await new Promise<void>((done, reject) => {
    let failure: unknown;
    const stop = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      ws.closeAll();
      writes.then(() => {
        if (failure) reject(failure);
        else if (count === 0)
          reject(new Error('No WebSocket data received for ' + coin));
        else done();
      }, reject);
    };
    const emit = (data: object) => {
      if (ended) return;
      count++;
      const line = JSON.stringify({
        receivedAt: new Date().toISOString(),
        ...data,
      });
      console.log(line);
      if (out) {
        writes = writes
          .then(() => appendFile(out, line + '\n'))
          .catch((error: unknown) => {
            failure = error;
            stop();
          });
      }
    };
    const timer = setTimeout(stop, seconds * 1000);
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    ws.on('message', (event) => {
      if (event.channel === 'l2Book' && event.data.coin === coin) {
        const [bids, asks] = event.data.levels;
        emit({
          channel: 'l2Book',
          coin,
          time: new Date(event.data.time).toISOString(),
          bids: bids.slice(0, 5).map((l) => level(l.px, l.sz)),
          asks: asks.slice(0, 5).map((l) => level(l.px, l.sz)),
        });
      } else if (event.channel === 'trades') {
        for (const t of event.data) {
          if (t.coin === coin) emit({ channel: 'trades', ...tradeRow(t) });
        }
      }
    });
    ws.on('exception', (error) =>
      console.error('WebSocket exception:', message(error)),
    );
    ws.subscribe(topics).catch((error: unknown) => {
      if (ended) return;
      failure = error;
      stop();
    });
  });
}
// #endregion stream

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}

export function createDexServer(api: Api, testnet = false) {
  let active = 0;
  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  const server = createServer(async (req, res) => {
    const host = req.headers.host ?? '';
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
      send(res, 403, { error: 'Use the local server address' });
      return;
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      send(res, 405, { error: 'Use GET' });
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      send(res, 400, { error: 'Invalid URL' });
      return;
    }
    if (url.pathname === '/health') {
      send(res, 200, {
        status: 'ok',
        network: testnet ? 'testnet' : 'mainnet',
      });
      return;
    }
    const command = url.pathname.slice(1);
    if (!['dexes', 'markets', 'quote', 'trades', 'wallet'].includes(command)) {
      send(res, 404, { error: 'Unknown endpoint' });
      return;
    }
    const p: Params = Object.create(null);
    for (const [key, value] of url.searchParams) {
      if (Object.hasOwn(p, key)) {
        send(res, 400, { error: 'Duplicate parameter: ' + key });
        return;
      }
      p[key] = value;
    }
    url.searchParams.sort();
    const key = command + '?' + url.searchParams.toString();
    let entry = cache.get(key);
    if (entry && entry.expires <= Date.now()) {
      cache.delete(key);
      entry = undefined;
    }
    if (!entry) {
      if (active >= 4) {
        send(res, 503, { error: 'Too many concurrent requests' });
        return;
      }
      active++;
      const value = execute(api, command, p, testnet).finally(() => {
        active--;
      });
      if (cache.size >= 100) {
        const first = cache.keys().next().value;
        if (first !== undefined) cache.delete(first);
      }
      entry = { expires: Date.now() + 2000, value };
      cache.set(key, entry);
      const current = entry;
      value.catch(() => {
        if (cache.get(key) === current) cache.delete(key);
      });
    }
    try {
      const data = await entry.value;
      if (command === 'quote') {
        const q = data as Awaited<ReturnType<Api['quote']>>;
        send(res, q.quotes.length ? 200 : 502, data);
      } else send(res, 200, data);
    } catch (error) {
      send(res, error instanceof InputError ? 400 : 502, {
        error: message(error),
      });
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  return server;
}

const help = [
  'Usage: node dex-api.mts <command> [options]',
  '',
  '  dexes',
  '  markets [--dex main|spot|<HIP-3 DEX>] [--search BTC] [--limit 20]',
  '  quote [--asset BTC] [--side buy|sell] [--quantity 0.01] [--exchanges hyperliquid,binance] [--depth 20]',
  '  trades [--market BTC|HYPE/USDC|xyz:TSLA] [--limit 20]',
  '  wallet --address 0x... [--dex main] [--limit 10]',
  '  stream [--market BTC] [--seconds 15] [--out stream.ndjson]',
  '  serve [--port 8787]',
  '',
  'Add --testnet to read Hyperliquid Testnet data.',
  'Add --out <file> to save the output of a read command as JSON.',
  'Exchanges: ' + VENUES.join(', '),
].join('\n');

async function main() {
  const names = [
    'asset',
    'side',
    'quantity',
    'exchanges',
    'depth',
    'dex',
    'search',
    'limit',
    'market',
    'address',
    'seconds',
    'port',
    'out',
  ];
  const options: Record<string, { type: 'string' | 'boolean' }> = {
    testnet: { type: 'boolean' },
    help: { type: 'boolean' },
  };
  for (const name of names) options[name] = { type: 'string' };
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options,
  });
  if (values.help || positionals.length === 0) {
    console.log(help);
    return;
  }
  check(
    positionals.length === 1,
    'Use one command. Run with --help to list commands.',
  );
  const command = positionals[0];
  const testnet = values.testnet === true;
  const api = createDexApi(testnet);
  const p: Params = {};
  for (const name of names) {
    const value = values[name];
    if (typeof value === 'string') p[name] = value;
  }
  const out = p.out;
  delete p.out;
  if (command === 'stream') {
    for (const key of Object.keys(p))
      check(
        ['market', 'seconds'].includes(key),
        'Unsupported option for stream: ' + key,
      );
    await stream(
      api,
      p.market ?? 'BTC',
      integer(p.seconds ?? '15', 'seconds', 1, 3600),
      testnet,
      out,
    );
    return;
  }
  if (command === 'serve') {
    check(out === undefined, 'Unsupported option for serve: out');
    for (const key of Object.keys(p))
      check(key === 'port', 'Unsupported option for serve: ' + key);
    const port = integer(p.port ?? '8787', 'port', 0, 65535);
    const server = createDexServer(api, testnet);
    server.on('error', (error) => {
      console.error(message(error));
      process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object')
        console.log('DEX API listening on http://127.0.0.1:' + address.port);
    });
    const stop = () => {
      server.close();
      server.closeAllConnections();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return;
  }
  const data = await execute(api, command, p, testnet);
  const json = JSON.stringify(data, null, 2) + '\n';
  if (out) await writeFile(out, json, { flag: 'wx', mode: 0o600 });
  process.stdout.write(json);
  if (command === 'quote') {
    const q = data as Awaited<ReturnType<Api['quote']>>;
    if (q.errors.length) process.exitCode = q.quotes.length ? 2 : 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
