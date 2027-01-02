import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  FuturesClient,
  type FuturesAPISuccessResponse,
  type FuturesContractInfo,
  type FuturesKlinePeriod,
  type FuturesMarginMode,
  type FuturesPositionSide,
  type FuturesV5ClosePositionReq,
  type FuturesV5Position,
  type FuturesV5SubmitAlgoOrderReq,
  type FuturesV5SubmitOrderReq,
} from '@siebly/htx-api';

const { values: o, positionals } = parseArgs({
  strict: true,
  allowPositionals: true,
  options: {
    help: { type: 'boolean', short: 'h' },
    contract: { type: 'string' },
    base: { type: 'string' },
    kind: { type: 'string' },
    sort: { type: 'string' },
    limit: { type: 'string' },
    contracts: { type: 'string' },
    quantity: { type: 'string' },
    value: { type: 'string' },
    side: { type: 'string' },
    type: { type: 'string' },
    tif: { type: 'string' },
    price: { type: 'string' },
    margin: { type: 'string' },
    'position-mode': { type: 'string' },
    'position-side': { type: 'string' },
    reduce: { type: 'boolean' },
    'take-profit': { type: 'string' },
    'stop-loss': { type: 'string' },
    trigger: { type: 'string' },
    'trigger-price': { type: 'string' },
    'client-id': { type: 'string' },
    'order-id': { type: 'string' },
    'algo-id': { type: 'string' },
    interval: { type: 'string' },
    hours: { type: 'string' },
    count: { type: 'string' },
    input: { type: 'string' },
    out: { type: 'string' },
    format: { type: 'string' },
    port: { type: 'string' },
    execute: { type: 'boolean' },
  },
});

type Row = Record<string, string | number | boolean | null>;
const command = positionals[0] ?? 'help';
const pub = new FuturesClient();

function choice<T extends string>(
  name: string,
  value: string,
  allowed: readonly T[],
): T {
  const found = allowed.find((a) => a === value);
  if (found === undefined)
    throw new Error(name + ' must be one of: ' + allowed.join(', ') + '.');
  return found;
}

function num(
  name: string,
  raw: string | number | undefined,
  fallback: number | undefined,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  integer = false,
): number {
  const n =
    raw === undefined
      ? fallback
      : typeof raw === 'string' && raw.trim() === ''
        ? NaN
        : Number(raw);
  if (
    n === undefined ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isSafeInteger(n))
  ) {
    throw new Error(
      name +
        ' must be ' +
        (integer ? 'an integer' : 'a number') +
        ' from ' +
        min +
        ' to ' +
        max +
        '.',
    );
  }
  return n;
}

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function data<T, K extends string = 'data'>(
  r: FuturesAPISuccessResponse<T, K>,
  key: K,
): T {
  if (
    (r.status !== undefined && r.status !== 'ok') ||
    (r.code !== undefined && r.code !== 200 && r.code !== 0)
  ) {
    throw new Error('HTX request failed: ' + (r.msg ?? r.status ?? r.code));
  }
  if (r[key] === undefined || r[key] === null)
    throw new Error('HTX returned no data.');
  return r[key];
}

const nullable = (v: string | number | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const time = (v: string | number | null | undefined): string | null => {
  const n = nullable(v);
  return n === null || n === 0 ? null : new Date(n).toISOString();
};

let privateClient: FuturesClient | undefined;
function auth(): FuturesClient {
  if (!privateClient) {
    privateClient = new FuturesClient({
      apiKey: required('HTX_API_KEY', process.env.HTX_API_KEY),
      apiSecret: required('HTX_API_SECRET', process.env.HTX_API_SECRET),
    });
  }
  return privateClient;
}

const limit = num('--limit', o.limit, 20, 1, 2000, true);
const format = choice('--format', o.format ?? 'table', [
  'table',
  'json',
  'csv',
] as const);

function help() {
  console.log(`Usage: node dist/htx-futures-api.js <command> [options]

Market data:
  contracts       List perpetual and delivery contracts
  inverse         List coin-margined perpetual contracts
  book            Estimate execution from order book depth
  funding         Download historical funding rates
  candles         Download futures candles
  liquidations    Read recent public liquidations
  watch           Record repeated market snapshots
  serve           Start a local contract dashboard

Account and orders (HTX V5):
  account         Read balances, positions and leverage
  orders          Read open orders
  conditional     Read open conditional orders
  status          Read one order
  fills           Read recent fills
  bills           Read account balance changes
  order           Preview or send a limit, post-only or market order
  batch           Preview or send several orders from a JSON file
  trigger         Preview or send a conditional order
  cancel          Preview or cancel an order by ID
  cancel-trigger  Preview or cancel a conditional order by ID
  close           Preview or close an entire position

Orders are previews unless --execute is supplied. See the HTX Futures API guide for examples.`);
}

async function contractInfo(): Promise<FuturesContractInfo[]> {
  return data(
    await pub.getLinearSwapContractInfo({ business_type: 'all' }),
    'data',
  );
}

async function getContract(
  code = o.contract ?? 'BTC-USDT',
): Promise<FuturesContractInfo> {
  const wanted = code.toUpperCase();
  const rows = data(
    await pub.getLinearSwapContractInfo({
      contract_code: wanted,
      business_type: 'all',
    }),
    'data',
  );
  const c = rows.find((r) => r.contract_code === wanted);
  if (!c) throw new Error('Unknown HTX linear contract: ' + wanted);
  if (!(c.contract_size > 0) || !(c.price_tick > 0))
    throw new Error('Invalid contract specifications for ' + wanted);
  return c;
}

async function markets() {
  const [contracts, interest, funding, quotes, indexes] = await Promise.all([
    contractInfo(),
    pub.getLinearSwapOpenInterest({ business_type: 'all' }),
    pub.getLinearSwapFundingRates(),
    pub.getLinearSwapMarketBbo({ business_type: 'all' }),
    pub.getLinearSwapIndexPrice(),
  ]);
  const oi = new Map(data(interest, 'data').map((r) => [r.contract_code, r]));
  const fr = new Map(data(funding, 'data').map((r) => [r.contract_code, r]));
  const bb = new Map(
    data(quotes, 'ticks').flatMap((r) =>
      r.contract_code ? [[r.contract_code, r] as const] : [],
    ),
  );
  const ix = new Map(
    data(indexes, 'data').flatMap((r) =>
      r.contract_code ? [[r.contract_code, r.index_price] as const] : [],
    ),
  );
  const aliases: Record<string, string> = {
    this_week: 'CW',
    next_week: 'NW',
    quarter: 'CQ',
    next_quarter: 'NQ',
  };
  return contracts
    .filter((c) => c.contract_status === 1)
    .map((c) => {
      const code = c.contract_code;
      const alias = aliases[c.contract_type]
        ? c.pair + '-' + aliases[c.contract_type]
        : code;
      const q = bb.get(code) ?? bb.get(alias);
      const bid = q?.bid?.[0] || null;
      const ask = q?.ask?.[0] || null;
      const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
      const index = ix.get(code) ?? ix.get(c.pair) ?? null;
      const f = fr.get(code);
      const open = oi.get(code);
      return {
        contract: code,
        base: c.symbol,
        kind: c.business_type === 'swap' ? 'perpetual' : 'delivery',
        contractSize: c.contract_size,
        priceTick: c.price_tick,
        marginModes: c.support_margin_mode ?? null,
        bid,
        ask,
        spreadPercent:
          bid !== null && ask !== null && mid
            ? ((ask - bid) / mid) * 100
            : null,
        indexPrice: index,
        basisPercent:
          mid !== null && index ? ((mid - index) / index) * 100 : null,
        fundingPercent:
          c.business_type === 'swap' && f && nullable(f.funding_rate) !== null
            ? Number(f.funding_rate) * 100
            : null,
        fundingTime: c.business_type === 'swap' ? time(f?.funding_time) : null,
        openInterest: open?.amount ?? null,
        openInterestValue: open?.value ?? null,
        deliveryTime:
          c.business_type === 'futures' ? time(c.delivery_time) : null,
      };
    });
}

async function listContracts() {
  const kind = choice('--kind', o.kind ?? 'all', [
    'all',
    'perpetual',
    'delivery',
  ] as const);
  const sort = choice('--sort', o.sort ?? 'interest', [
    'interest',
    'funding',
    'basis',
    'delivery',
  ] as const);
  const rows = (await markets()).filter(
    (r) =>
      (kind === 'all' || r.kind === kind) &&
      (!o.base || r.base === o.base.toUpperCase()) &&
      (!o.contract || r.contract === o.contract.toUpperCase()),
  );
  return rows.sort((a, b) => {
    if (sort === 'funding')
      return (
        (b.fundingPercent ?? -Infinity) - (a.fundingPercent ?? -Infinity) || 0
      );
    if (sort === 'basis')
      return Math.abs(b.basisPercent ?? 0) - Math.abs(a.basisPercent ?? 0);
    if (sort === 'delivery')
      return (a.deliveryTime ?? '9999').localeCompare(b.deliveryTime ?? '9999');
    return (b.openInterestValue ?? 0) - (a.openInterestValue ?? 0);
  });
}

async function inverse() {
  const rows = data(await pub.getCoinMPerpContractInfo(), 'data');
  const price =
    o.price === undefined
      ? null
      : num('--price', o.price, undefined, Number.EPSILON);
  const value =
    o.value === undefined
      ? null
      : num('--value', o.value, undefined, Number.EPSILON);
  return rows
    .filter((c) => !o.base || c.symbol === o.base.toUpperCase())
    .map((c) => {
      const contracts =
        value === null ? null : Math.floor(value / c.contract_size);
      return {
        contract: c.contract_code,
        settlement: c.symbol,
        usdPerContract: c.contract_size,
        priceTick: c.price_tick,
        contracts,
        underlyingQuantity:
          contracts !== null && price !== null
            ? (contracts * c.contract_size) / price
            : null,
      };
    });
}

async function book() {
  const c = await getContract();
  const count = num(
    '--contracts',
    o.contracts,
    100,
    1,
    Number.MAX_SAFE_INTEGER,
    true,
  );
  const depth = data(
    await pub.getLinearSwapMarketDepth({
      contract_code: c.contract_code,
      type: 'step0',
    }),
    'tick',
  );
  function walk(side: 'buy' | 'sell', levels: [number, number][]): Row {
    let remaining = count;
    let cost = 0;
    const best = levels[0]?.[0] ?? null;
    for (const [price, available] of levels) {
      const take = Math.min(remaining, available);
      cost += take * price;
      remaining -= take;
      if (remaining <= 0) break;
    }
    const filled = count - remaining;
    const average = filled ? cost / filled : null;
    return {
      contract: c.contract_code,
      side,
      requestedContracts: count,
      availableContracts: filled,
      underlyingQuantity: filled * c.contract_size,
      bestPrice: best,
      averagePrice: average,
      differencePercent:
        average !== null && best
          ? ((average - best) / best) * 100 * (side === 'buy' ? 1 : -1)
          : null,
      value: cost * c.contract_size,
      complete: remaining === 0,
    };
  }
  return {
    time: time(depth.ts),
    estimates: [
      walk(
        'buy',
        [...depth.asks].sort((a, b) => a[0] - b[0]),
      ),
      walk(
        'sell',
        [...depth.bids].sort((a, b) => b[0] - a[0]),
      ),
    ],
  };
}

async function funding() {
  const c = await getContract();
  if (c.business_type !== 'swap')
    throw new Error(
      'Funding applies to perpetual contracts. Choose a contract such as BTC-USDT.',
    );
  const found = new Map<string, Row>();
  for (let page = 1; found.size < limit; page++) {
    const p = data(
      await pub.getLinearSwapHistoricalFundingRate({
        contract_code: c.contract_code,
        page_index: page,
        page_size: Math.min(50, limit),
      }),
      'data',
    );
    for (const f of p.data) {
      if (found.size >= limit) break;
      found.set(f.funding_time, {
        time: time(f.funding_time),
        contract: c.contract_code,
        fundingPercent: Number(f.funding_rate) * 100,
        realisedPercent:
          nullable(f.realized_rate) === null
            ? null
            : Number(f.realized_rate) * 100,
        averagePremiumPercent:
          nullable(f.avg_premium_index) === null
            ? null
            : Number(f.avg_premium_index) * 100,
      });
    }
    if (!p.data.length || page >= Number(p.total_page)) break;
    await sleep(150);
  }
  const rows = [...found.values()].sort((a, b) =>
    String(a.time).localeCompare(String(b.time)),
  );
  return {
    cumulativePercent: rows.reduce((s, r) => s + Number(r.fundingPercent), 0),
    rows,
  };
}

async function candles() {
  const c = await getContract();
  const period = choice<FuturesKlinePeriod>(
    '--interval',
    o.interval ?? '60min',
    [
      '1min',
      '5min',
      '15min',
      '30min',
      '60min',
      '4hour',
      '12hour',
      '1day',
      '1week',
      '1mon',
    ],
  );
  const rows = data(
    await pub.getLinearSwapKlines({
      contract_code: c.contract_code,
      period,
      size: limit,
    }),
    'data',
  );
  return rows.map(
    (k): Row => ({
      time: new Date(k.id * 1000).toISOString(),
      contract: c.contract_code,
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close,
      contracts: k.vol,
      underlyingQuantity: k.amount,
    }),
  );
}

async function liquidations() {
  const c = await getContract();
  const hours = num('--hours', o.hours, 24, 1, 24);
  const now = Date.now();
  const rows = data(
    await pub.getLinearSwapLiquidationOrders({
      contract: c.contract_code,
      trade_type: 0,
    }),
    'data',
  );
  return rows
    .filter((r) => r.created_at >= now - hours * 3_600_000)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, limit)
    .map(
      (r): Row => ({
        time: time(r.created_at),
        contract: r.contract_code,
        side: r.direction,
        liquidatedPosition: r.direction === 'sell' ? 'long' : 'short',
        contracts: r.volume,
        underlyingQuantity: r.volume * c.contract_size,
        price: r.price,
        value: r.trade_turnover,
      }),
    );
}

type Mode = 'single_side' | 'dual_side';
type OrderInput = {
  contract?: string;
  side?: string;
  type?: string;
  price?: string | number;
  contracts?: string | number;
  quantity?: string | number;
  value?: string | number;
  margin?: string;
  positionSide?: string;
  reduceOnly?: boolean;
  tif?: string;
  takeProfit?: string | number;
  stopLoss?: string | number;
  clientId?: string;
};

function decimals(n: number): number {
  const [coefficient, exponent] = String(n).toLowerCase().split('e');
  const fraction = coefficient.split('.')[1]?.length ?? 0;
  return Math.max(0, fraction - Number(exponent ?? 0));
}

function roundPrice(price: number, tick: number, side: 'buy' | 'sell'): string {
  const units = price / tick;
  const rounded =
    side === 'buy' ? Math.floor(units + 1e-8) : Math.ceil(units - 1e-8);
  const result = Number((rounded * tick).toFixed(decimals(tick)));
  if (result <= 0)
    throw new Error('The rounded price must be greater than zero.');
  return String(result);
}

function clientId(raw?: string): string {
  if (raw !== undefined) {
    if (!/^[1-9][0-9]{0,15}$/.test(raw) || !Number.isSafeInteger(Number(raw)))
      throw new Error('Client ID must be a positive safe integer.');
    return raw;
  }
  return String(Date.now() * 100 + randomInt(100));
}

async function positionMode(): Promise<Mode> {
  if (o['position-mode'] !== undefined)
    return choice('--position-mode', o['position-mode'], [
      'single_side',
      'dual_side',
    ] as const);
  if (o.execute)
    return data(await auth().getMultiAssetPositionMode(), 'data').position_mode;
  return 'single_side';
}

function size(
  c: FuturesContractInfo,
  input: Pick<OrderInput, 'contracts' | 'quantity' | 'value'>,
  price: number | null,
): number {
  const supplied = [input.contracts, input.quantity, input.value].filter(
    (v) => v !== undefined,
  ).length;
  if (supplied !== 1)
    throw new Error('Specify exactly one of contracts, quantity or value.');
  let count: number;
  if (input.contracts !== undefined)
    count = num(
      'contracts',
      input.contracts,
      undefined,
      1,
      Number.MAX_SAFE_INTEGER,
      true,
    );
  else if (input.quantity !== undefined)
    count = Math.floor(
      num('quantity', input.quantity, undefined, Number.EPSILON) /
        c.contract_size +
        1e-8,
    );
  else {
    if (price === null || price <= 0)
      throw new Error('A reference price is required to convert a value.');
    count = Math.floor(
      num('value', input.value, undefined, Number.EPSILON) /
        (price * c.contract_size) +
        1e-8,
    );
  }
  if (!Number.isSafeInteger(count) || count < 1)
    throw new Error('The order is smaller than one contract.');
  return count;
}

function marginMode(
  raw: string | undefined,
  c: FuturesContractInfo,
): FuturesMarginMode {
  const margin = choice('margin', raw ?? 'cross', [
    'cross',
    'isolated',
  ] as const);
  if (
    c.support_margin_mode &&
    c.support_margin_mode !== 'all' &&
    !c.support_margin_mode.split(',').includes(margin)
  ) {
    throw new Error(
      c.contract_code + ' does not support ' + margin + ' margin.',
    );
  }
  return margin;
}

function sides(
  mode: Mode,
  specified?: string,
): FuturesPositionSide {
  if (mode === 'single_side') {
    if (specified && specified !== 'both')
      throw new Error(
        'Use --position-mode dual_side when specifying a long or short position side.',
      );
    return 'both';
  }
  return choice('--position-side', specified ?? '', ['long', 'short'] as const);
}

async function referencePrice(
  c: FuturesContractInfo,
  side: 'buy' | 'sell',
): Promise<number> {
  const depth = data(
    await pub.getLinearSwapMarketDepth({
      contract_code: c.contract_code,
      type: 'step0',
    }),
    'tick',
  );
  const prices = (side === 'buy' ? depth.asks : depth.bids)
    .map((l) => l[0])
    .filter((p) => p > 0);
  if (!prices.length)
    throw new Error('No order book price is available for ' + c.contract_code);
  return side === 'buy' ? Math.min(...prices) : Math.max(...prices);
}

async function prepare(input: OrderInput, mode: Mode) {
  const c = await getContract(input.contract ?? 'BTC-USDT');
  const side = choice('side', input.side ?? '', ['buy', 'sell'] as const);
  const type = choice('type', input.type ?? 'limit', [
    'limit',
    'post_only',
    'market',
  ] as const);
  const margin = marginMode(input.margin, c);
  const ps = sides(mode, input.positionSide);
  if (mode === 'dual_side') {
    const opening =
      (side === 'buy' && ps === 'long') || (side === 'sell' && ps === 'short');
    if (input.reduceOnly === opening) {
      throw new Error(
        'In dual-side mode, buying long or selling short opens a position; selling long or buying short requires --reduce.',
      );
    }
  }
  let price: number;
  if (type === 'market') {
    if (input.price !== undefined)
      throw new Error('Do not supply a price for a market order.');
    if (input.tif !== undefined)
      throw new Error('Time in force applies to limit orders.');
    price = await referencePrice(c, side);
  } else {
    price = Number(
      roundPrice(
        num('price', input.price, undefined, Number.EPSILON),
        c.price_tick,
        side,
      ),
    );
  }
  const contracts = size(c, input, price);
  const request: FuturesV5SubmitOrderReq = {
    contract_code: c.contract_code,
    margin_mode: margin,
    side,
    type,
    volume: String(contracts),
    position_side: ps,
    client_order_id: clientId(input.clientId),
  };
  if (type !== 'market') {
    request.price = price;
    if (input.tif !== undefined)
      request.time_in_force = choice('--tif', input.tif, [
        'gtc',
        'ioc',
        'fok',
      ] as const);
  }
  if (input.reduceOnly) request.reduce_only = 1;
  if (
    input.reduceOnly &&
    (input.takeProfit !== undefined || input.stopLoss !== undefined)
  ) {
    throw new Error('Attach take profit or stop loss to an opening order.');
  }
  const exitSide = side === 'buy' ? 'sell' : 'buy';
  if (input.takeProfit !== undefined) {
    const tp = num('take-profit', input.takeProfit, undefined, Number.EPSILON);
    if (side === 'buy' ? tp <= price : tp >= price)
      throw new Error('Take profit is on the wrong side of the entry price.');
    request.tp_trigger_price = roundPrice(tp, c.price_tick, exitSide);
    request.tp_type = 'market';
  }
  if (input.stopLoss !== undefined) {
    const sl = num('stop-loss', input.stopLoss, undefined, Number.EPSILON);
    if (side === 'buy' ? sl >= price : sl <= price)
      throw new Error('Stop loss is on the wrong side of the entry price.');
    request.sl_trigger_price = roundPrice(sl, c.price_tick, exitSide);
    request.sl_type = 'market';
  }
  return {
    request,
    underlyingQuantity: contracts * c.contract_size,
    estimatedValue: contracts * c.contract_size * price,
  };
}

function cliOrder(): OrderInput {
  return {
    contract: o.contract,
    side: o.side,
    type: o.type,
    price: o.price,
    contracts: o.contracts,
    quantity: o.quantity,
    value: o.value,
    margin: o.margin,
    positionSide: o['position-side'],
    reduceOnly: o.reduce,
    tif: o.tif,
    takeProfit: o['take-profit'],
    stopLoss: o['stop-loss'],
    clientId: o['client-id'],
  };
}

function readBatch(): OrderInput[] {
  const parsed: unknown = JSON.parse(
    readFileSync(required('--input', o.input), 'utf8'),
  );
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 10)
    throw new Error('The batch file must contain an array of 1 to 10 orders.');
  const allowed = new Set([
    'contract',
    'side',
    'type',
    'price',
    'contracts',
    'quantity',
    'value',
    'margin',
    'positionSide',
    'reduceOnly',
    'tif',
    'takeProfit',
    'stopLoss',
    'clientId',
  ]);
  return parsed.map((item: unknown, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('Invalid batch order ' + (i + 1));
    for (const [key, value] of Object.entries(item)) {
      if (!allowed.has(key))
        throw new Error('Unknown field in batch order ' + (i + 1) + ': ' + key);
      if (key === 'reduceOnly') {
        if (typeof value !== 'boolean')
          throw new Error('reduceOnly must be true or false.');
      } else if (typeof value !== 'string' && typeof value !== 'number') {
        throw new Error('Invalid value for ' + key + '.');
      }
      if (
        [
          'contract',
          'side',
          'type',
          'margin',
          'positionSide',
          'tif',
          'clientId',
        ].includes(key) &&
        typeof value !== 'string'
      ) {
        throw new Error(key + ' must be a string.');
      }
    }
    const result: OrderInput = item;
    return result;
  });
}

async function account() {
  const c = auth();
  const [balance, positions, mode] = await Promise.all([
    c.getMultiAssetAccountBalance(),
    c.getMultiAssetPositions(
      o.contract ? { contract_code: o.contract.toUpperCase() } : {},
    ),
    c.getMultiAssetPositionMode(),
  ]);
  const b = data(balance, 'data');
  const contracts = new Map(
    (await contractInfo()).map((x) => [x.contract_code, x]),
  );
  const rows: Row[] = data(positions, 'data')
    .filter((p) => Number(p.volume) !== 0)
    .map((p) => {
      const spec = contracts.get(p.contract_code);
      return {
        contract: p.contract_code,
        side: p.position_side === 'both' ? p.direction : p.position_side,
        margin: p.margin_mode,
        contracts: Number(p.volume),
        availableContracts: Number(p.available),
        underlyingQuantity: spec ? Number(p.volume) * spec.contract_size : null,
        entryPrice: Number(p.open_avg_price),
        leverage: Number(p.lever_rate),
        liquidationPrice: nullable(p.liquidation_price),
        unrealisedPnl: Number(p.profit_unreal),
        marginCurrency: p.margin_currency,
      };
    });
  return {
    positionMode: data(mode, 'data').position_mode,
    balance: {
      state: b.state,
      availableMargin: Number(b.available_margin),
      initialMargin: Number(b.initial_margin),
      maintenanceMargin: Number(b.maintenance_margin),
      details: b.details.map((d) => ({
        currency: d.currency,
        equity: Number(d.equity),
        available: Number(d.available),
        isolatedAvailable: nullable(d.isolated_available),
      })),
    },
    positions: rows,
  };
}

function accountRange() {
  const hours = num('--hours', o.hours, 24, 1, 48);
  const end = Date.now();
  return {
    start_time: end - hours * 3_600_000,
    end_time: end,
    limit: num('--limit', o.limit, 20, 1, 100, true),
  };
}

function csv(rows: object[]): string {
  const records = rows as Row[];
  if (!records.length) return '';
  const columns = [...new Set(records.flatMap((r) => Object.keys(r)))];
  return (
    [
      columns.join(','),
      ...records.map((r) =>
        columns
          .map((key) => {
            const v = r[key];
            if (v === null || v === undefined) return '';
            let s = String(v);
            if (typeof v === 'string' && /^[=+@-]/.test(s)) s = "'" + s;
            return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
          })
          .join(','),
      ),
    ].join('\n') + '\n'
  );
}

function print(value: unknown, rows: object[]) {
  if (o.out) {
    writeFileSync(
      o.out,
      o.out.toLowerCase().endsWith('.csv')
        ? csv(rows)
        : JSON.stringify(value, null, 2) + '\n',
      { flag: 'wx' },
    );
    console.log('Saved ' + rows.length + ' rows to ' + o.out);
  } else if (format === 'json') console.log(JSON.stringify(value, null, 2));
  else if (format === 'csv') process.stdout.write(csv(rows));
  else console.table(rows.slice(0, limit));
}

function printJson(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

async function watch() {
  const codes = (o.contract ?? 'BTC-USDT')
    .split(',')
    .map((c) => c.trim().toUpperCase());
  const count = num('--count', o.count, 10, 1, 1000, true);
  const seconds = num('--interval', o.interval, 10, 5, 3600);
  const initial = await markets();
  for (const code of codes)
    if (!initial.some((m) => m.contract === code))
      throw new Error('Unknown active contract: ' + code);
  if (o.out) writeFileSync(o.out, '', { flag: 'wx' });
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  const previous = new Map<string, number>();
  try {
    for (let i = 0; i < count && !stop.signal.aborted; i++) {
      const current = i === 0 ? initial : await markets();
      for (const m of current.filter((r) => codes.includes(r.contract))) {
        const prev = previous.get(m.contract);
        const row = {
          time: new Date().toISOString(),
          ...m,
          openInterestChange:
            prev !== undefined && m.openInterestValue !== null
              ? m.openInterestValue - prev
              : null,
        };
        if (m.openInterestValue !== null)
          previous.set(m.contract, m.openInterestValue);
        const line = JSON.stringify(row);
        console.log(line);
        if (o.out) appendFileSync(o.out, line + '\n');
      }
      if (i + 1 < count)
        await sleep(seconds * 1000, undefined, { signal: stop.signal });
    }
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  } finally {
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
  }
}

const html = `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HTX futures</title><style>
body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #ddd;padding:.5rem;text-align:right}th:first-child,td:first-child{text-align:left}
input{padding:.5rem;margin-bottom:1rem}
</style></head><body><h1>HTX futures</h1><p id="status">Loading...</p>
<input id="search" placeholder="Search contracts" aria-label="Search contracts">
<table><thead><tr><th>Contract</th><th>Type</th><th>Bid</th><th>Ask</th><th>Funding %</th><th>Basis %</th><th>Open interest value</th></tr></thead><tbody id="rows"></tbody></table>
<script>
let rows=[];
function render(){
 const q=document.getElementById('search').value.toUpperCase();
 const body=document.getElementById('rows');body.replaceChildren();
 for(const r of rows.filter(r=>r.contract.includes(q)).slice(0,200)){
  const tr=document.createElement('tr');
  for(const v of [r.contract,r.kind,r.bid,r.ask,r.fundingPercent,r.basisPercent,r.openInterestValue]){
   const td=document.createElement('td');
   td.textContent=v===null?'n/a':typeof v==='number'?v.toLocaleString('en-GB',{maximumFractionDigits:6}):v;
   tr.append(td);
  }
  body.append(tr);
 }
}
async function load(){
 try{
  const r=await fetch('/api/contracts');const d=await r.json();if(!r.ok)throw new Error(d.error);
  rows=d.contracts;render();document.getElementById('status').textContent='Updated '+d.updatedAt;
 }catch(e){document.getElementById('status').textContent=e.message;}
}
document.getElementById('search').oninput=render;load();setInterval(load,30000);
</script></body></html>`;

async function serve() {
  const port = num('--port', o.port, 8787, 1024, 65535, true);
  let cache = { at: Date.now(), rows: await listContracts() };
  let pending: Promise<void> | undefined;
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'GET') {
        res.writeHead(405).end();
        return;
      }
      const path = new URL(req.url ?? '/', 'http://127.0.0.1:' + port).pathname;
      if (path === '/') {
        res
          .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          .end(html);
      } else if (path === '/api/contracts') {
        if (Date.now() - cache.at > 15000) {
          pending ??= listContracts()
            .then((rows) => {
              cache = { at: Date.now(), rows };
            })
            .finally(() => {
              pending = undefined;
            });
          await pending;
        }
        res
          .writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
          .end(
            JSON.stringify({
              updatedAt: new Date(cache.at).toISOString(),
              contracts: cache.rows,
            }),
          );
      } else {
        res
          .writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
          .end(JSON.stringify({ error: 'Not found' }));
      }
    } catch (error) {
      res
        .writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
        .end(
          JSON.stringify({
            error: error instanceof Error ? error.message : 'Request failed',
          }),
        );
    }
  });
  server.listen(port, '127.0.0.1', () =>
    console.log('HTX futures dashboard: http://127.0.0.1:' + port),
  );
  const close = () => server.close();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

function positionDirection(p: FuturesV5Position): 'long' | 'short' {
  const side = p.position_side === 'both' ? p.direction : p.position_side;
  if (side === 'long' || side === 'short') return side;
  if (side === 'buy') return 'long';
  if (side === 'sell') return 'short';
  throw new Error('Unknown position direction: ' + side);
}

async function main() {
  if (o.help || command === 'help') return help();
  if (positionals.length > 1)
    throw new Error('Unexpected argument: ' + positionals[1]);
  const writes = [
    'order',
    'batch',
    'trigger',
    'cancel',
    'cancel-trigger',
    'close',
  ];
  if (o.execute && !writes.includes(command))
    throw new Error(
      '--execute is only valid for order and cancellation commands.',
    );
  if (o.out && writes.includes(command))
    throw new Error('--out is only valid for data commands.');

  switch (command) {
    case 'contracts': {
      const r = await listContracts();
      return print(r.slice(0, limit), r.slice(0, limit));
    }
    case 'inverse': {
      const r = await inverse();
      return print(r, r);
    }
    case 'book': {
      const r = await book();
      return print(r, r.estimates);
    }
    case 'funding': {
      const r = await funding();
      return print(r, r.rows);
    }
    case 'candles': {
      const r = await candles();
      return print(r, r);
    }
    case 'liquidations': {
      const r = await liquidations();
      return print(r, r);
    }
    case 'watch':
      return watch();
    case 'serve':
      return serve();
    case 'account': {
      const r = await account();
      if (!o.out && format === 'table') {
        printJson({ positionMode: r.positionMode, balance: r.balance });
        console.table(r.positions);
        return;
      }
      return print(r, r.positions);
    }
    case 'orders': {
      const r = data(
        await auth().getMultiAssetOpenOrders({
          ...(o.contract ? { contract_code: o.contract.toUpperCase() } : {}),
          ...(o.margin
            ? {
                margin_mode: choice('--margin', o.margin, [
                  'cross',
                  'isolated',
                ] as const),
              }
            : {}),
          limit: num('--limit', o.limit, 20, 1, 100, true),
        }),
        'data',
      );
      const rows: Row[] = r.map((x) => ({
        orderId: x.order_id,
        clientId: x.client_order_id ?? null,
        contract: x.contract_code,
        side: x.side,
        type: x.type,
        price: nullable(x.price),
        contracts: Number(x.volume),
        filled: nullable(x.trade_volume),
        state: x.state,
        margin: x.margin_mode,
      }));
      return print(rows, rows);
    }
    case 'conditional': {
      const type = choice('--type', o.type ?? 'trigger', [
        'trigger',
        'tp_sl',
        'trailing_stop',
      ] as const);
      const r = data(
        await auth().getMultiAssetAlgoOpenOrders({
          type,
          ...(o.contract ? { contract_code: o.contract.toUpperCase() } : {}),
          limit: num('--limit', o.limit, 20, 1, 100, true),
        }),
        'data',
      );
      const rows: Row[] = r.map((x) => ({
        algoId: x.algo_id,
        contract: x.contract_code,
        side: x.side,
        type: x.type,
        contracts: nullable(x.volume),
        triggerPrice: nullable(x.trigger_price),
        takeProfit: nullable(x.tp_trigger_price),
        stopLoss: nullable(x.sl_trigger_price),
        state: x.state,
      }));
      return print(rows, rows);
    }
    case 'status': {
      if (Boolean(o['order-id']) === Boolean(o['client-id']))
        throw new Error('Set exactly one of --order-id or --client-id.');
      const r = data(
        await auth().getMultiAssetOrderInfo({
          contract_code: (o.contract ?? 'BTC-USDT').toUpperCase(),
          margin_mode: choice('--margin', o.margin ?? 'cross', [
            'cross',
            'isolated',
          ] as const),
          ...(o['order-id']
            ? { order_id: o['order-id'] }
            : { client_order_id: o['client-id'] }),
        }),
        'data',
      );
      const row: Row = {
        orderId: r.order_id,
        clientId: r.client_order_id ?? null,
        contract: r.contract_code,
        side: r.side,
        type: r.type,
        price: nullable(r.price),
        contracts: Number(r.volume),
        filled: nullable(r.trade_volume),
        averagePrice: nullable(r.trade_avg_price),
        state: r.state,
      };
      return print(row, [row]);
    }
    case 'fills': {
      const r = data(
        await auth().getMultiAssetFills({
          ...accountRange(),
          ...(o.contract ? { contract_code: o.contract.toUpperCase() } : {}),
        }),
        'data',
      );
      const rows: Row[] = r.map((x) => ({
        time: time(x.created_time),
        tradeId: x.trade_id ?? null,
        orderId: x.order_id ?? null,
        contract: x.contract_code ?? null,
        side: x.side ?? null,
        role: x.role ?? null,
        price: nullable(x.trade_price),
        contracts: nullable(x.trade_volume),
        value: nullable(x.trade_turnover),
      }));
      return print(rows, rows);
    }
    case 'bills': {
      const r = data(
        await auth().getMultiAssetBills({
          ...accountRange(),
          ...(o.contract ? { contract_code: o.contract.toUpperCase() } : {}),
          ...(o.type ? { type: o.type } : {}),
        }),
        'data',
      );
      const rows: Row[] = r.map((x) => ({
        id: x.id,
        time: time(x.created_time),
        contract: x.contract_code,
        margin: x.margin_mode,
        type: x.type,
        currency: x.currency,
        amount: Number(x.amount),
      }));
      return print(rows, rows);
    }
    case 'order': {
      const p = await prepare(cliOrder(), await positionMode());
      if (!o.execute) return printJson({ preview: true, ...p });
      printJson({ sending: p.request });
      return printJson(
        data(await auth().submitMultiAssetOrder(p.request), 'data'),
      );
    }
    case 'batch': {
      const mode = await positionMode();
      const prepared = [];
      for (const input of readBatch())
        prepared.push(await prepare(input, mode));
      const requests = prepared.map((p) => p.request);
      if (
        new Set(requests.map((r) => r.client_order_id)).size !== requests.length
      )
        throw new Error('Batch client IDs must be unique.');
      if (!o.execute) return printJson({ preview: true, orders: prepared });
      printJson({ sending: requests });
      const r = data(
        await auth().submitMultiAssetBatchOrders(requests),
        'data',
      );
      printJson(r);
      if (r.some((x) => x.code !== 200 && x.code !== 0)) process.exitCode = 1;
      return;
    }
    case 'trigger': {
      const c = await getContract();
      const side = choice('--side', o.side ?? '', ['buy', 'sell'] as const);
      const mode = await positionMode();
      const ps = sides(mode, o['position-side']);
      if (mode === 'dual_side') {
        const opening =
          (side === 'buy' && ps === 'long') ||
          (side === 'sell' && ps === 'short');
        if (Boolean(o.reduce) === opening)
          throw new Error(
            'The conditional order direction does not match --position-side and --reduce.',
          );
      }
      const trigger = num(
        '--trigger-price',
        o['trigger-price'],
        undefined,
        Number.EPSILON,
      );
      const request: FuturesV5SubmitAlgoOrderReq = {
        contract_code: c.contract_code,
        type: 'trigger',
        position_side: ps,
        side,
        margin_mode: marginMode(o.margin, c),
        volume: String(size(c, cliOrder(), trigger)),
        trigger_price: roundPrice(trigger, c.price_tick, side),
        trigger_price_type: choice('--trigger', o.trigger ?? 'last', [
          'last',
          'mark',
          'index',
        ] as const),
        algo_client_order_id: clientId(o['client-id']),
      };
      if (o.price !== undefined)
        request.price = roundPrice(
          num('--price', o.price, undefined, Number.EPSILON),
          c.price_tick,
          side,
        );
      else request.order_price_type = 'optimal_20';
      if (o.reduce) request.reduce_only = true;
      if (!o.execute) return printJson({ preview: true, request });
      printJson({ sending: request });
      return printJson(
        data(await auth().submitMultiAssetAlgoOrder(request), 'data'),
      );
    }
    case 'cancel': {
      if (Boolean(o['order-id']) === Boolean(o['client-id']))
        throw new Error('Set exactly one of --order-id or --client-id.');
      const request = {
        contract_code: (o.contract ?? 'BTC-USDT').toUpperCase(),
        ...(o['order-id']
          ? { order_id: o['order-id'] }
          : { client_order_id: o['client-id'] }),
      };
      if (!o.execute) return printJson({ preview: true, cancel: request });
      return printJson(
        data(await auth().cancelMultiAssetOrder(request), 'data'),
      );
    }
    case 'cancel-trigger': {
      const request = {
        contract_code: (o.contract ?? 'BTC-USDT').toUpperCase(),
        algo_id: required('--algo-id', o['algo-id']),
      };
      if (!o.execute) return printJson({ preview: true, cancel: request });
      const r = data(
        await auth().cancelMultiAssetAlgoOrders([request]),
        'data',
      );
      printJson(r);
      if (r.some((x) => x.code !== 200 && x.code !== 0)) process.exitCode = 1;
      return;
    }
    case 'close': {
      const c = await getContract();
      const margin = marginMode(o.margin, c);
      const mode = await positionMode();
      const positions = data(
        await auth().getMultiAssetPositions({ contract_code: c.contract_code }),
        'data',
      ).filter(
        (p) =>
          p.contract_code === c.contract_code &&
          p.margin_mode === margin &&
          Number(p.volume) !== 0,
      );
      const selected = positions.filter(
        (p) =>
          !o['position-side'] ||
          p.position_side === o['position-side'] ||
          positionDirection(p) === o['position-side'],
      );
      if (selected.length !== 1)
        throw new Error(
          'Expected one matching position, found ' +
            selected.length +
            '. Use --position-side long or short to select between positions.',
        );
      const p = selected[0];
      const request: FuturesV5ClosePositionReq = {
        contract_code: c.contract_code,
        margin_mode: margin,
        position_side:
          mode === 'single_side'
            ? 'both'
            : choice('position side', p.position_side, [
                'long',
                'short',
              ] as const),
      };
      if (!o.execute)
        return printJson({
          preview: true,
          close: request,
          direction: positionDirection(p),
          contracts: Number(p.volume),
        });
      return printJson(
        data(await auth().closeMultiAssetPosition(request), 'data'),
      );
    }
    default:
      throw new Error('Unknown command: ' + command + '. Use --help.');
  }
}

main().catch((error: unknown) => {
  if (error instanceof Error) console.error(error.message);
  else if (error && typeof error === 'object') {
    const e = error as {
      code?: unknown;
      message?: unknown;
      body?: { code?: unknown; msg?: unknown; err_msg?: unknown };
    };
    console.error(
      'HTX request failed:',
      e.body?.code ?? e.code ?? '',
      e.body?.msg ?? e.body?.err_msg ?? e.message ?? '',
    );
  } else console.error(error);
  if (o.execute)
    console.error(
      'Check open orders and fills before sending another request. The program does not repeat orders automatically.',
    );
  process.exitCode = 1;
});
