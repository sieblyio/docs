import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  SpotClient,
  WebsocketClient,
  WS_KEY_MAP,
  type DefaultLogger,
  type SpotAPISuccessResponse,
  type SpotAssetPair,
  type SpotAssetTickerInfo,
  type SpotGetOHLCParams,
  type SpotOHLCData,
  type SpotOpenOrder,
  type SpotOrderBook,
  type SpotSubmitOrderParams,
  type SpotTradeData,
  type WSTopicRequest,
} from '@siebly/kraken-api';

const TOKENISED = 'tokenized_asset' as const;

export type PublicClient = Pick<
  SpotClient,
  | 'getAssetPairs'
  | 'getAssetInfo'
  | 'getTicker'
  | 'getOrderBook'
  | 'getRecentTrades'
  | 'getCandles'
>;
export type PrivateClient = PublicClient &
  Pick<
    SpotClient,
    | 'getExtendedBalance'
    | 'getOpenOrders'
    | 'getClosedOrders'
    | 'getTradesHistory'
    | 'submitOrder'
    | 'cancelOrder'
  >;

export type MarketGroup = 'xstocks' | 'spv' | 'other';

export interface StockMarket {
  id: string;
  symbol: string;
  asset: string;
  ticker: string;
  group: MarketGroup;
  quote: string;
  status: string;
  venue: string | null;
  minimumQuantity: string;
  minimumValue: string | null;
  tickSize: string;
  quantityDecimals: number;
}

export interface StockQuote {
  id: string;
  symbol: string;
  asset: string;
  ticker: string;
  group: MarketGroup;
  quote: string;
  status: string;
  bid: number | null;
  ask: number | null;
  last: number | null;
  spread: number | null;
  spreadPercent: number | null;
  changeTodayPercent: number | null;
  volume24h: number;
  turnover24h: number;
  trades24h: number;
}

export const INTERVALS = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '4h': 240,
  '1d': 1440,
  '1w': 10080,
} as const satisfies Record<string, NonNullable<SpotGetOHLCParams['interval']>>;
export type Interval = keyof typeof INTERVALS;

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unwrap<T>(response: SpotAPISuccessResponse<T>): T {
  if (response.error?.length) {
    throw new Error('Kraken: ' + response.error.join(', '));
  }
  if (response.result === undefined || response.result === null) {
    throw new Error('Kraken returned no result.');
  }
  return response.result;
}

function num(value: string | number | undefined): number {
  const n = value === undefined || value === '' ? NaN : Number(value);
  if (!Number.isFinite(n)) {
    throw new Error('Kraken returned an invalid number: ' + String(value));
  }
  return n;
}

function priceOrNull(value: string | undefined): number | null {
  if (value === undefined || value === '') return null;
  const n = num(value);
  return n > 0 ? n : null;
}

function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}

function requiredValue(value: string | undefined, name: string): string {
  if (!value?.trim()) throw new Error('Supply ' + name + '.');
  return value.trim();
}

function quoteName(quote: string): string {
  const fiat: Record<string, string> = {
    ZUSD: 'USD',
    ZEUR: 'EUR',
    ZGBP: 'GBP',
    ZJPY: 'JPY',
    ZCAD: 'CAD',
  };
  return Object.hasOwn(fiat, quote) ? fiat[quote] : quote;
}

function classify(base: string): Pick<StockMarket, 'group' | 'ticker'> {
  if (base.length > 3 && base.endsWith('SPV')) {
    return { group: 'spv', ticker: base.slice(0, -3) };
  }
  if (base.length > 1 && base.endsWith('x')) {
    return { group: 'xstocks', ticker: base.slice(0, -1) };
  }
  return { group: 'other', ticker: base };
}

export function readMarket(id: string, pair: SpotAssetPair): StockMarket {
  const quote = quoteName(pair.quote);
  return {
    id,
    symbol: pair.wsname ?? pair.base + '/' + quote,
    asset: pair.base,
    ...classify(pair.base),
    quote,
    status: pair.status ?? 'unknown',
    venue: pair.execution_venue ?? null,
    minimumQuantity: pair.ordermin,
    minimumValue: pair.costmin ?? null,
    tickSize:
      pair.tick_size ?? (10 ** -pair.pair_decimals).toFixed(pair.pair_decimals),
    quantityDecimals: pair.lot_decimals,
  };
}

export async function listStocks(client: PublicClient): Promise<StockMarket[]> {
  const pairs = unwrap(await client.getAssetPairs({ aclass_base: TOKENISED }));
  return Object.entries(pairs)
    .filter(([, pair]) => pair.aclass_base === TOKENISED)
    .map(([id, pair]) => readMarket(id, pair))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export function findMarket(
  markets: StockMarket[],
  input: string | undefined,
): StockMarket {
  const wanted = requiredValue(input, '--symbol').toLowerCase();
  const exact = markets.filter((m) =>
    [m.id, m.symbol, m.asset].some((name) => name.toLowerCase() === wanted),
  );
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new Error(
      'Ambiguous symbol. Use one of: ' + exact.map((m) => m.symbol).join(', '),
    );
  }
  const underlying = markets.filter((m) => m.ticker.toLowerCase() === wanted);
  const xstocks = underlying.filter((m) => m.group === 'xstocks');
  if (xstocks.length === 1) return xstocks[0];
  if (underlying.length === 1) return underlying[0];
  if (underlying.length > 1) {
    throw new Error(
      'Ambiguous symbol. Use one of: ' +
        underlying.map((m) => m.symbol).join(', '),
    );
  }
  throw new Error('Unknown Kraken tokenised stock market: ' + input);
}

function single<T>(result: Record<string, T>, market: StockMarket): T {
  for (const name of [market.id, market.symbol, market.asset + market.quote]) {
    if (Object.hasOwn(result, name)) return result[name];
  }
  const entries = Object.entries(result).filter(([name]) => name !== 'last');
  if (entries.length === 1) return entries[0][1];
  throw new Error('Kraken returned no data for ' + market.symbol + '.');
}

function makeQuote(
  market: StockMarket,
  ticker: SpotAssetTickerInfo,
): StockQuote {
  const bid = priceOrNull(ticker.b[0]);
  const ask = priceOrNull(ticker.a[0]);
  const last = priceOrNull(ticker.c[0]);
  const open = priceOrNull(ticker.o);
  const spread = bid !== null && ask !== null ? ask - bid : null;
  const volume24h = num(ticker.v[1]);
  return {
    id: market.id,
    symbol: market.symbol,
    asset: market.asset,
    ticker: market.ticker,
    group: market.group,
    quote: market.quote,
    status: market.status,
    bid,
    ask,
    last,
    spread: spread === null ? null : Number(spread.toFixed(10)),
    spreadPercent:
      spread !== null && bid !== null && ask !== null
        ? (spread / ((ask + bid) / 2)) * 100
        : null,
    changeTodayPercent:
      last !== null && open !== null ? ((last - open) / open) * 100 : null,
    volume24h,
    turnover24h: volume24h * num(ticker.p[1]),
    trades24h: num(ticker.t[1]),
  };
}

export async function getQuotes(
  client: PublicClient,
  markets: StockMarket[],
): Promise<StockQuote[]> {
  const quotes: StockQuote[] = [];
  for (let start = 0; start < markets.length; start += 25) {
    const batch = markets.slice(start, start + 25);
    const result = unwrap(
      await client.getTicker({
        pair: batch.map((m) => m.id).join(','),
        asset_class: TOKENISED,
      }),
    );
    for (const market of batch) {
      const ticker = Object.hasOwn(result, market.id)
        ? result[market.id]
        : Object.hasOwn(result, market.symbol)
          ? result[market.symbol]
          : undefined;
      if (!ticker) {
        throw new Error('Kraken returned no ticker for ' + market.symbol + '.');
      }
      quotes.push(makeQuote(market, ticker));
    }
  }
  return quotes;
}

export async function compareMarkets(
  client: PublicClient,
  markets: StockMarket[],
  input: string | undefined,
) {
  const selected = findMarket(markets, input);
  const related = markets.filter(
    (m) => m.ticker === selected.ticker && m.quote === selected.quote,
  );
  const rows = await getQuotes(client, related);
  const reference =
    rows.find(
      (q) => q.group === 'xstocks' && q.bid !== null && q.ask !== null,
    ) ?? rows.find((q) => q.bid !== null && q.ask !== null);
  const midpoint = (q: StockQuote): number | null =>
    q.bid !== null && q.ask !== null ? (q.bid + q.ask) / 2 : null;
  const base = reference ? midpoint(reference) : null;
  return rows.map((q) => {
    const mid = midpoint(q);
    return {
      ...q,
      midpoint: mid,
      reference: reference?.symbol ?? null,
      differencePercent:
        mid !== null && base !== null ? ((mid - base) / base) * 100 : null,
    };
  });
}

export type Side = SpotSubmitOrderParams['type'];

export function parseSide(value: string | undefined): Side {
  if (value === 'buy' || value === 'sell') return value;
  throw new Error('--side must be buy or sell.');
}

export async function getBook(
  client: PublicClient,
  market: StockMarket,
  depth = 10,
) {
  const result = unwrap(
    await client.getOrderBook({
      pair: market.id,
      count: depth,
      asset_class: TOKENISED,
    }),
  );
  const book: SpotOrderBook = single(result, market);
  return {
    bids: book.bids
      .map(([price, quantity]) => ({
        price: num(price),
        quantity: num(quantity),
      }))
      .sort((a, b) => b.price - a.price),
    asks: book.asks
      .map(([price, quantity]) => ({
        price: num(price),
        quantity: num(quantity),
      }))
      .sort((a, b) => a.price - b.price),
  };
}

export async function estimateOrder(
  client: PublicClient,
  market: StockMarket,
  side: Side,
  quantity: number,
) {
  const book = await getBook(client, market, 100);
  const levels = side === 'buy' ? book.asks : book.bids;
  let remaining = quantity;
  let value = 0;
  let used = 0;
  for (const level of levels) {
    const filled = Math.min(remaining, level.quantity);
    if (filled <= 0) continue;
    value += filled * level.price;
    remaining -= filled;
    used++;
    if (remaining <= quantity * 1e-12) {
      remaining = 0;
      break;
    }
  }
  const filledQuantity = quantity - remaining;
  const averagePrice = filledQuantity > 0 ? value / filledQuantity : null;
  const best = levels[0]?.price ?? null;
  return {
    symbol: market.symbol,
    side,
    requestedQuantity: quantity,
    filledQuantity,
    unfilledQuantity: remaining,
    averagePrice,
    value,
    quote: market.quote,
    levelsUsed: used,
    slippagePercent:
      averagePrice !== null && best !== null
        ? (Math.abs(averagePrice - best) / best) * 100
        : null,
  };
}

export async function getTrades(
  client: PublicClient,
  market: StockMarket,
  limit: number,
) {
  const result = unwrap(
    await client.getRecentTrades({
      pair: market.id,
      count: limit,
      asset_class: TOKENISED,
    }),
  );
  const rows: SpotTradeData[] = single<SpotTradeData[] | string>(
    result,
    market,
  ) as SpotTradeData[];
  if (!Array.isArray(rows)) throw new Error('Kraken returned invalid trades.');
  return rows
    .slice(-limit)
    .map(([price, quantity, time, side, type, , id]) => ({
      symbol: market.symbol,
      id,
      time: new Date(num(time) * 1000).toISOString(),
      side: side === 'b' ? 'buy' : side === 's' ? 'sell' : side,
      type: type === 'l' ? 'limit' : type === 'm' ? 'market' : type,
      price: num(price),
      quantity: num(quantity),
    }))
    .reverse();
}

export function parseInterval(value: string | undefined): Interval {
  const interval = value ?? '1d';
  if (!Object.hasOwn(INTERVALS, interval)) {
    throw new Error(
      '--interval must be one of: ' + Object.keys(INTERVALS).join(', '),
    );
  }
  return interval as Interval;
}

export interface StockCandle {
  symbol: string;
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  vwap: number;
  volume: number;
  trades: number;
}

export async function getCandles(
  client: PublicClient,
  market: StockMarket,
  interval: Interval,
  limit: number,
): Promise<StockCandle[]> {
  const result = unwrap(
    await client.getCandles({
      pair: market.id,
      interval: INTERVALS[interval],
      asset_class: TOKENISED,
    }),
  );
  const rows = single<SpotOHLCData[] | number>(result, market);
  if (!Array.isArray(rows)) throw new Error('Kraken returned invalid candles.');
  // Kraken's last candle is the current, unfinished interval.
  return rows
    .slice(0, -1)
    .slice(-limit)
    .map(([time, open, high, low, close, vwap, volume, trades]) => ({
      symbol: market.symbol,
      time: new Date(num(time) * 1000).toISOString(),
      open: num(open),
      high: num(high),
      low: num(low),
      close: num(close),
      vwap: num(vwap),
      volume: num(volume),
      trades: num(trades),
    }));
}

export async function getHoldings(
  client: PrivateClient,
  markets: StockMarket[],
) {
  const [balancesResponse, assetsResponse] = [
    await client.getExtendedBalance({ rebase_multiplier: 'rebased' }),
    await client.getAssetInfo({ aclass: TOKENISED }),
  ];
  const balances = unwrap(balancesResponse);
  const assets = unwrap(assetsResponse);
  const aliasToAsset = new Map<string, string>();
  for (const [name, info] of Object.entries(assets)) {
    aliasToAsset.set(name, name);
    aliasToAsset.set(info.altname, name);
  }
  const held = Object.entries(balances)
    .map(([name, b]) => ({
      asset: aliasToAsset.get(name) ?? name,
      balance: num(b.balance),
      held: num(b.hold_trade),
      available:
        num(b.balance) + num(b.credit) - num(b.credit_used) - num(b.hold_trade),
      known: aliasToAsset.has(name),
    }))
    .filter((h) => h.known && (h.balance !== 0 || h.held !== 0));

  const selected = new Map<string, StockMarket>();
  for (const h of held) {
    const candidates = markets.filter((m) => m.asset === h.asset);
    const market = candidates.find((m) => m.quote === 'USD') ?? candidates[0];
    if (market) selected.set(h.asset, market);
  }
  const quotes = await getQuotes(client, [...selected.values()]);
  const byAsset = new Map(quotes.map((q) => [q.asset, q]));
  return held.map(({ known: _known, ...h }) => {
    const q = byAsset.get(h.asset);
    return {
      ...h,
      symbol: q?.symbol ?? null,
      bid: q?.bid ?? null,
      quote: q?.quote ?? null,
      value: q?.bid != null ? h.balance * q.bid : null,
    };
  });
}

function orderView(id: string, order: SpotOpenOrder) {
  return {
    id,
    clientOrderId: order.cl_ord_id ?? null,
    symbol: order.descr.pair,
    side: order.descr.type,
    type: order.descr.ordertype,
    status: order.status,
    openedAt: new Date(order.opentm * 1000).toISOString(),
    price: order.descr.price,
    quantity: order.vol,
    filledQuantity: order.vol_exec,
    averagePrice: order.price,
  };
}

export async function getAccountOrders(
  client: PrivateClient,
  closed = false,
  maxPages = 5,
) {
  const orders = new Map<string, ReturnType<typeof orderView>>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const params = {
      aclass: TOKENISED,
      with_cursor: true,
      limit: 50,
      rebase_multiplier: 'rebased' as const,
      ...(cursor ? { cursor } : {}),
    };
    let rows: Record<string, SpotOpenOrder>;
    let next: string | null | undefined;
    if (closed) {
      const result = unwrap(await client.getClosedOrders(params));
      rows = result.closed;
      next = result.cursor?.next;
    } else {
      const result = unwrap(await client.getOpenOrders(params));
      rows = result.open;
      next = result.cursor?.next;
    }
    for (const [id, order] of Object.entries(rows)) {
      orders.set(id, orderView(id, order));
    }
    if (!next) return { orders: [...orders.values()], complete: true };
    if (next === cursor) {
      throw new Error('Kraken repeated an order pagination cursor.');
    }
    cursor = next;
  }
  return { orders: [...orders.values()], complete: false };
}

export async function getFills(
  client: PrivateClient,
  market: StockMarket,
  maxPages = 5,
) {
  const fills = new Map<
    string,
    {
      id: string;
      orderId: string;
      symbol: string;
      time: string;
      side: string;
      price: string;
      quantity: string;
      value: string;
    }
  >();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = unwrap(
      await client.getTradesHistory({
        pair: market.id,
        with_cursor: true,
        limit: 50,
        rebase_multiplier: 'rebased',
        ...(cursor ? { cursor } : {}),
      }),
    );
    for (const [id, trade] of Object.entries(result.trades)) {
      if (
        ![market.id, market.symbol, market.asset + market.quote].includes(
          trade.pair,
        )
      ) {
        continue;
      }
      fills.set(id, {
        id,
        orderId: trade.ordertxid,
        symbol: market.symbol,
        time: new Date(trade.time * 1000).toISOString(),
        side: trade.type,
        price: trade.price,
        quantity: trade.vol,
        value: trade.cost,
      });
    }
    const next = result.cursor?.next;
    if (!next) return { fills: [...fills.values()], complete: true };
    if (next === cursor) {
      throw new Error('Kraken repeated a trade pagination cursor.');
    }
    cursor = next;
  }
  return { fills: [...fills.values()], complete: false };
}

function decimal(
  value: string,
  name: string,
): { units: bigint; scale: number } {
  if (!/^\d+(\.\d+)?$/.test(value) || value.length > 40) {
    throw new Error(name + ' must be a positive decimal number.');
  }
  const [whole, fraction = ''] = value.split('.');
  const units = BigInt(whole + fraction);
  if (units <= 0n) throw new Error(name + ' must be greater than zero.');
  return { units, scale: fraction.length };
}

function fractionLength(value: string): number {
  return (value.split('.')[1] ?? '').replace(/0+$/, '').length;
}

function compareDecimal(a: string, b: string): number {
  const x = decimalOrZero(a);
  const y = decimalOrZero(b);
  const scale = Math.max(x.scale, y.scale);
  const left = x.units * 10n ** BigInt(scale - x.scale);
  const right = y.units * 10n ** BigInt(scale - y.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

function decimalOrZero(value: string) {
  return /^0+(\.0+)?$/.test(value)
    ? { units: 0n, scale: 0 }
    : decimal(value, 'Value');
}

export interface LimitOrderInput {
  side: Side;
  price: string;
  quantity: string;
  postOnly?: boolean;
}

export function buildLimitOrder(
  market: StockMarket,
  input: LimitOrderInput,
): SpotSubmitOrderParams {
  const price = decimal(input.price, '--price');
  const quantity = decimal(input.quantity, '--quantity');
  const tick = decimal(market.tickSize, 'Market tick size');
  const scale = Math.max(price.scale, tick.scale);
  const scaledPrice = price.units * 10n ** BigInt(scale - price.scale);
  const scaledTick = tick.units * 10n ** BigInt(scale - tick.scale);
  if (scaledPrice % scaledTick !== 0n) {
    throw new Error(
      '--price must be a multiple of ' +
        market.tickSize +
        ' for ' +
        market.symbol +
        '.',
    );
  }
  if (fractionLength(input.quantity) > market.quantityDecimals) {
    throw new Error(
      '--quantity supports at most ' +
        market.quantityDecimals +
        ' decimal places for ' +
        market.symbol +
        '.',
    );
  }
  if (compareDecimal(input.quantity, market.minimumQuantity) < 0) {
    throw new Error(
      'Minimum quantity for ' +
        market.symbol +
        ' is ' +
        market.minimumQuantity +
        '.',
    );
  }
  if (market.minimumValue !== null) {
    const product = (price.units * quantity.units).toString();
    const digits = price.scale + quantity.scale;
    const padded = product.padStart(digits + 1, '0');
    const value =
      digits === 0
        ? padded
        : padded.slice(0, -digits) + '.' + padded.slice(-digits);
    if (compareDecimal(value, market.minimumValue) < 0) {
      throw new Error(
        'Minimum order value for ' +
          market.symbol +
          ' is ' +
          market.minimumValue +
          ' ' +
          market.quote +
          '.',
      );
    }
  }
  if (market.status !== 'online' && market.status !== 'post_only') {
    throw new Error(
      market.symbol +
        ' does not accept new orders; status is ' +
        market.status +
        '.',
    );
  }
  if (market.status === 'post_only' && !input.postOnly) {
    throw new Error(
      market.symbol +
        ' is post-only. Add --post-only to place a resting order.',
    );
  }
  return {
    ordertype: 'limit',
    type: input.side,
    pair: market.id,
    asset_class: TOKENISED,
    price: input.price,
    volume: input.quantity,
    timeinforce: 'GTC',
    ...(input.postOnly ? { oflags: 'post' } : {}),
  };
}

export type OrderMode = 'preview' | 'validate' | 'send';

export async function handleOrder(
  market: StockMarket,
  input: LimitOrderInput,
  mode: OrderMode,
  privateClient: () => PrivateClient,
) {
  const request = buildLimitOrder(market, input);
  if (mode === 'preview') {
    return { mode, symbol: market.symbol, request };
  }
  const client = privateClient();
  if (mode === 'validate') {
    const result = unwrap(
      await client.submitOrder({ ...request, validate: true }),
    );
    return { mode, symbol: market.symbol, result };
  }
  const clientOrderId = randomUUID().replaceAll('-', '');
  try {
    const result = unwrap(
      await client.submitOrder({
        ...request,
        cl_ord_id: clientOrderId,
        validate: false,
      }),
    );
    return { mode, symbol: market.symbol, clientOrderId, result };
  } catch (error) {
    throw new Error(
      messageOf(error) +
        '. Check open and closed orders for client order ID ' +
        clientOrderId +
        ' before sending another order.',
    );
  }
}

export async function cancelStockOrder(
  client: PrivateClient,
  id: string,
  confirm: boolean,
) {
  const { orders, complete } = await getAccountOrders(client);
  const order = orders.find((o) => o.id === id || o.clientOrderId === id);
  if (!order) {
    throw new Error(
      'No matching open tokenised stock order was found' +
        (complete ? '.' : ' in the pages checked.'),
    );
  }
  if (!confirm) return { mode: 'preview', order };
  const result = unwrap(await client.cancelOrder({ txid: order.id }));
  return { mode: 'cancel', orderId: order.id, result };
}

const logger: DefaultLogger = {
  trace: () => {},
  info: () => {},
  error: (...args: unknown[]) => {
    console.error(...args);
  },
};

export interface LiveUpdate {
  channel: 'ticker' | 'trade';
  type: string;
  data: Record<string, unknown>[];
}

export function readLiveUpdate(
  message: unknown,
  symbols: Set<string>,
): LiveUpdate | null {
  if (!isRecord(message)) return null;
  if (
    (message.channel !== 'ticker' && message.channel !== 'trade') ||
    !Array.isArray(message.data)
  ) {
    return null;
  }
  const data = message.data.filter(
    (item): item is Record<string, unknown> =>
      isRecord(item) &&
      typeof item.symbol === 'string' &&
      symbols.has(item.symbol),
  );
  if (!data.length) return null;
  return {
    channel: message.channel,
    type: typeof message.type === 'string' ? message.type : 'update',
    data,
  };
}

export async function streamStocks(
  markets: StockMarket[],
  seconds: number,
  onUpdate: (update: LiveUpdate) => void,
): Promise<{ updates: number }> {
  const ws = new WebsocketClient({}, logger);
  const names = [...new Set(markets.map((m) => m.symbol))];
  const symbols = new Set(names);
  return await new Promise((resolve, reject) => {
    let finished = false;
    let updates = 0;
    const onMessage = (message: unknown) => {
      if (finished) return;
      const update = readLiveUpdate(message, symbols);
      if (update) {
        updates++;
        try {
          onUpdate(update);
        } catch (error) {
          finish(error);
        }
      }
    };
    const onResponse = (response: unknown) => {
      if (isRecord(response) && response.success === false) {
        finish(
          new Error(
            'Kraken WebSocket subscription failed: ' +
              String(response.error ?? 'unknown error'),
          ),
        );
      }
    };
    const onException = (error: unknown) => finish(error);
    const onSignal = () => finish();
    const timer = setTimeout(() => finish(), seconds * 1000);

    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('response', onResponse);
      ws.off('exception', onException);
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      ws.closeAll();
      if (error !== undefined) reject(error);
      else resolve({ updates });
    }

    ws.on('message', onMessage);
    ws.on('response', onResponse);
    ws.on('exception', onException);
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    const ticker: WSTopicRequest<'ticker'> = {
      topic: 'ticker',
      payload: { symbol: names },
    };
    const trade: WSTopicRequest<'trade'> = {
      topic: 'trade',
      payload: { symbol: names, snapshot: false },
    };
    try {
      ws.subscribe(ticker, WS_KEY_MAP.spotPublicV2);
      ws.subscribe(trade, WS_KEY_MAP.spotPublicV2);
    } catch (error) {
      finish(error);
    }
  });
}

export function createStockServer(client: PublicClient): Server {
  let cache: { at: number; markets: Promise<StockMarket[]> } | undefined;
  const markets = async () => {
    if (!cache || Date.now() - cache.at > 60_000) {
      const entry = { at: Date.now(), markets: listStocks(client) };
      cache = entry;
      entry.markets.catch(() => {
        if (cache === entry) cache = undefined;
      });
    }
    return await cache.markets;
  };

  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD');
      send(405, { error: 'Only GET and HEAD are supported.' });
      return;
    }
    const host = (req.headers.host ?? '').toLowerCase();
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) {
      send(403, { error: 'Use the local server address.' });
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      send(400, { error: 'Invalid URL.' });
      return;
    }
    const q = url.searchParams;
    const routes = [
      '/markets',
      '/quotes',
      '/compare',
      '/book',
      '/trades',
      '/candles',
    ];
    if (!routes.includes(url.pathname)) {
      send(404, { error: 'Not found.', routes });
      return;
    }
    let all: StockMarket[];
    try {
      all = await markets();
    } catch (error) {
      send(502, { error: messageOf(error) });
      return;
    }
    let action: () => Promise<unknown>;
    try {
      const limit = integer(
        q.get('limit') ?? undefined,
        url.pathname === '/markets' || url.pathname === '/quotes' ? 20 : 10,
        1,
        url.pathname === '/candles' ? 720 : 100,
        'limit',
      );
      if (url.pathname === '/markets') {
        const search = (q.get('search') ?? '').toLowerCase();
        const filtered = all.filter((m) =>
          m.symbol.toLowerCase().includes(search),
        );
        action = async () => filtered.slice(0, limit);
      } else {
        const symbols = (q.get('symbol') ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (!symbols.length || symbols.length > 20) {
          throw new Error('Supply between 1 and 20 symbols.');
        }
        if (url.pathname !== '/quotes' && symbols.length !== 1) {
          throw new Error('Supply one symbol for this route.');
        }
        const selected = [...new Set(symbols.map((s) => findMarket(all, s)))];
        const market = selected[0];
        if (url.pathname === '/quotes') {
          action = () => getQuotes(client, selected);
        } else if (url.pathname === '/compare') {
          action = () => compareMarkets(client, all, market.id);
        } else if (url.pathname === '/book') {
          action = async () => ({
            symbol: market.symbol,
            ...(await getBook(client, market, limit)),
          });
        } else if (url.pathname === '/trades') {
          action = () => getTrades(client, market, limit);
        } else {
          const interval = parseInterval(q.get('interval') ?? undefined);
          action = () => getCandles(client, market, interval, limit);
        }
      }
    } catch (error) {
      send(400, { error: messageOf(error) });
      return;
    }
    try {
      send(200, await action());
    } catch (error) {
      send(502, { error: messageOf(error) });
    }
  });
}

type OutputRow = Record<string, unknown>;

function csvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) {
    text = "'" + text;
  }
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function toCsv(value: unknown): string {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error('CSV output requires a command that returns a list.');
  }
  if (!value.length) return '';
  const rows: OutputRow[] = value;
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return (
    [
      columns.map(csvCell).join(','),
      ...rows.map((row) => columns.map((c) => csvCell(row[c])).join(',')),
    ].join('\n') + '\n'
  );
}

const HELP = `Usage: node kraken-tokenised-stocks-api.mts <command> [options]

Commands:
  markets                     List tokenised stock and ETF markets
  quotes --symbol TSLA,AAPL   Read current prices and spreads
  compare --symbol TSLA       Compare markets for the same stock or ETF
  book --symbol TSLA          Read the order book
  estimate --symbol TSLA      Estimate a market order from the order book
  trades --symbol TSLA        Read recent public trades
  candles --symbol TSLA       Read completed candles
  stream --symbol TSLA,AAPL   Stream ticker and trade updates
  serve                       Start a read-only local HTTP API
  holdings                    Read and value tokenised stock balances
  orders [--closed]           Read open or closed orders
  fills --symbol TSLA         Read your fills for one market
  order --symbol TSLA         Preview, validate or send a limit order
  cancel --id ORDER_ID        Preview or send an order cancellation

Options:
  --search TEXT     Filter markets by symbol
  --group NAME      xstocks, spv or other
  --status STATUS   Filter markets, for example online or post_only
  --sort NAME       Market sort: symbol, turnover or spread
  --interval NAME   1m, 5m, 15m, 30m, 1h, 4h, 1d or 1w
  --limit N         Maximum number of results
  --pages N         Maximum account pages, default 5
  --seconds N       Stream duration, default 30
  --port N          Local HTTP port, default 8787
  --side SIDE       buy or sell
  --price N         Limit price
  --quantity N      Order quantity
  --post-only       Send a post-only limit order
  --validate        Ask Kraken to validate the order without placing it
  --confirm         Send the order or cancellation to Kraken
  --format FORMAT   json or csv
  --out FILE        Write the output to a file
  --help            Show this help
`;

export function createPrivateClient(): SpotClient {
  const apiKey = process.env.KRAKEN_API_KEY;
  const apiSecret = process.env.KRAKEN_API_SECRET;
  if (!apiKey || !apiSecret) {
    throw new Error('Set KRAKEN_API_KEY and KRAKEN_API_SECRET.');
  }
  return new SpotClient({ apiKey, apiSecret });
}

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      symbol: { type: 'string' },
      search: { type: 'string' },
      group: { type: 'string' },
      status: { type: 'string' },
      sort: { type: 'string' },
      interval: { type: 'string' },
      limit: { type: 'string' },
      pages: { type: 'string' },
      seconds: { type: 'string' },
      port: { type: 'string' },
      side: { type: 'string' },
      price: { type: 'string' },
      quantity: { type: 'string' },
      id: { type: 'string' },
      closed: { type: 'boolean' },
      'post-only': { type: 'boolean' },
      validate: { type: 'boolean' },
      confirm: { type: 'boolean' },
      format: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.help || !positionals.length) {
    console.log(HELP);
    return;
  }
  if (positionals.length !== 1) throw new Error('Supply one command.');
  const command = positionals[0];
  const commands = [
    'markets',
    'quotes',
    'compare',
    'book',
    'estimate',
    'trades',
    'candles',
    'stream',
    'serve',
    'holdings',
    'orders',
    'fills',
    'order',
    'cancel',
  ];
  if (!commands.includes(command)) {
    throw new Error('Unknown command: ' + command + '. Use --help.');
  }
  if (v.validate && v.confirm) {
    throw new Error('Use either --validate or --confirm, not both.');
  }
  if (
    (v.confirm && command !== 'order' && command !== 'cancel') ||
    (v.validate && command !== 'order')
  ) {
    throw new Error('--validate and --confirm apply only to order commands.');
  }
  const format =
    v.format ?? (v.out?.toLowerCase().endsWith('.csv') ? 'csv' : 'json');
  if (format !== 'json' && format !== 'csv') {
    throw new Error('--format must be json or csv.');
  }
  if (
    ['stream', 'serve'].includes(command) &&
    (v.out !== undefined || v.format !== undefined)
  ) {
    throw new Error('--out and --format do not apply to ' + command + '.');
  }

  const client = new SpotClient();
  const pages = integer(v.pages, 5, 1, 100, '--pages');
  let output: unknown;

  if (command === 'serve') {
    const port = integer(v.port, 8787, 0, 65535, '--port');
    const server = createStockServer(client);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        const address = server.address();
        const actual =
          address && typeof address === 'object' ? address.port : port;
        console.error(
          'Kraken tokenised stocks API: http://127.0.0.1:' + actual,
        );
        const stop = () => {
          server.close(() => resolve());
          server.closeIdleConnections();
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
    });
    return;
  }

  if (command === 'orders') {
    const result = await getAccountOrders(
      createPrivateClient(),
      Boolean(v.closed),
      pages,
    );
    if (!result.complete) {
      console.error('More orders are available. Increase --pages.');
    }
    output = result.orders;
  } else if (command === 'cancel') {
    output = await cancelStockOrder(
      createPrivateClient(),
      requiredValue(v.id, '--id'),
      Boolean(v.confirm),
    );
  } else {
    const markets = await listStocks(client);
    const stock = () => findMarket(markets, v.symbol);
    const several = () => {
      const input = requiredValue(v.symbol, '--symbol');
      const parts = input.split(',').map((s) => s.trim());
      if (parts.length > 20 || parts.some((s) => !s)) {
        throw new Error('Supply between 1 and 20 comma-separated symbols.');
      }
      return [...new Set(parts.map((s) => findMarket(markets, s)))];
    };

    switch (command) {
      case 'markets': {
        const limit = integer(v.limit, 20, 1, 10000, '--limit');
        if (v.group && !['xstocks', 'spv', 'other'].includes(v.group)) {
          throw new Error('--group must be xstocks, spv or other.');
        }
        const sort = v.sort ?? 'symbol';
        if (!['symbol', 'turnover', 'spread'].includes(sort)) {
          throw new Error('--sort must be symbol, turnover or spread.');
        }
        const search = (v.search ?? '').toLowerCase();
        const filtered = markets.filter(
          (m) =>
            (!v.group || m.group === v.group) &&
            (!v.status || m.status === v.status) &&
            (!search ||
              m.symbol.toLowerCase().includes(search) ||
              m.id.toLowerCase().includes(search)),
        );
        if (sort === 'symbol') {
          output = filtered.slice(0, limit);
        } else {
          const quotes = await getQuotes(client, filtered);
          quotes.sort((a, b) =>
            sort === 'turnover'
              ? b.turnover24h - a.turnover24h
              : (a.spreadPercent ?? Infinity) - (b.spreadPercent ?? Infinity),
          );
          // Different quote currencies cannot share one turnover ranking.
          if (
            sort === 'turnover' &&
            new Set(filtered.map((m) => m.quote)).size > 1
          ) {
            throw new Error(
              'Turnover sorting requires a single quote currency.',
            );
          }
          output = quotes.slice(0, limit);
        }
        break;
      }
      case 'quotes':
        output = await getQuotes(client, several());
        break;
      case 'compare':
        output = await compareMarkets(client, markets, v.symbol);
        break;
      case 'book': {
        const market = stock();
        const book = await getBook(
          client,
          market,
          integer(v.limit, 10, 1, 500, '--limit'),
        );
        output =
          format === 'csv'
            ? [
                ...book.bids.map((level) => ({
                  symbol: market.symbol,
                  side: 'bid',
                  ...level,
                })),
                ...book.asks.map((level) => ({
                  symbol: market.symbol,
                  side: 'ask',
                  ...level,
                })),
              ]
            : { symbol: market.symbol, ...book };
        break;
      }
      case 'estimate': {
        const quantity = requiredValue(v.quantity, '--quantity');
        decimal(quantity, '--quantity');
        output = await estimateOrder(
          client,
          stock(),
          parseSide(v.side),
          Number(quantity),
        );
        break;
      }
      case 'trades':
        output = await getTrades(
          client,
          stock(),
          integer(v.limit, 20, 1, 1000, '--limit'),
        );
        break;
      case 'candles':
        output = await getCandles(
          client,
          stock(),
          parseInterval(v.interval),
          integer(v.limit, 30, 1, 720, '--limit'),
        );
        break;
      case 'stream': {
        const selected = several();
        const seconds = integer(v.seconds, 30, 1, 3600, '--seconds');
        const result = await streamStocks(selected, seconds, (update) => {
          console.log(JSON.stringify(update));
        });
        console.error('Received ' + result.updates + ' updates.');
        return;
      }
      case 'holdings': {
        const account = createPrivateClient();
        output = await getHoldings(account, markets);
        break;
      }
      case 'fills': {
        const result = await getFills(createPrivateClient(), stock(), pages);
        if (!result.complete) {
          console.error('More fills are available. Increase --pages.');
        }
        output = result.fills;
        break;
      }
      case 'order': {
        const mode: OrderMode = v.confirm
          ? 'send'
          : v.validate
            ? 'validate'
            : 'preview';
        output = await handleOrder(
          stock(),
          {
            side: parseSide(v.side),
            price: requiredValue(v.price, '--price'),
            quantity: requiredValue(v.quantity, '--quantity'),
            postOnly: Boolean(v['post-only']),
          },
          mode,
          createPrivateClient,
        );
        break;
      }
    }
  }

  const text =
    format === 'csv' ? toCsv(output) : JSON.stringify(output, null, 2) + '\n';
  if (v.out) {
    const file = path.resolve(v.out);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text, { mode: 0o600 });
    console.error('Wrote ' + file);
  } else {
    process.stdout.write(text);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(messageOf(error));
    process.exitCode = 1;
  });
}
