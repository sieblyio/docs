import { writeFile } from 'node:fs/promises';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient } from '@siebly/htx-api';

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
type Numeric = string | number | null | undefined;

interface Ticker {
  asset: string;
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
  price: number;
  change24hPercent: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24h: number | null;
  quoteVolume24h: number | null;
}

interface RawTicker {
  symbol: string;
  price: Numeric;
  change?: Numeric;
  open?: Numeric;
  high?: Numeric;
  low?: Numeric;
  volume?: Numeric;
  quoteVolume?: Numeric;
}

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function extraNumber(record: object, key: string): number | null {
  const entry = Object.entries(record).find(([name]) => name === key);
  const value: unknown = entry?.[1];
  return typeof value === 'string' || typeof value === 'number'
    ? num(value)
    : null;
}

function times(value: Numeric, factor: number): number | null {
  const n = num(value);
  return n === null ? null : n * factor;
}

function check(ok: boolean, message: unknown): void {
  if (!ok)
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
}

const kraken = new KrakenClient();
let krakenPairs: Promise<Record<string, SpotAssetPair>> | undefined;

function getKrakenPairs() {
  if (!krakenPairs) {
    krakenPairs = kraken
      .getAssetPairs()
      .then((res) => {
        check(!res.error?.length, res.error);
        return res.result;
      })
      .catch((error: unknown) => {
        krakenPairs = undefined;
        throw error;
      });
  }
  return krakenPairs;
}

function krakenAsset(asset: string): string {
  if (asset === 'BTC') return 'XBT';
  if (asset === 'DOGE') return 'XDG';
  return asset;
}

// One ticker request per exchange, whatever the number of requested assets.
async function requestTickers(
  exchange: Exchange,
  assets: string[],
): Promise<Map<string, RawTicker>> {
  const wanted = new Map<string, string>();
  const symbolFor = (asset: string): string => {
    switch (exchange) {
      case 'hyperliquid':
        return asset;
      case 'okx':
      case 'kucoin':
        return asset + '-USDT';
      case 'gateio':
        return asset + '_USDT';
      case 'coinbase':
        return asset + '-USD';
      case 'kraken':
        return krakenAsset(asset) + '/USD';
      case 'htx':
        return asset.toLowerCase() + 'usdt';
      default:
        return asset + 'USDT';
    }
  };
  for (const asset of assets) wanted.set(symbolFor(asset), asset);

  const result = new Map<string, RawTicker>();
  const add = (symbol: string, raw: Omit<RawTicker, 'symbol'>) => {
    const asset = wanted.get(symbol);
    if (asset !== undefined) result.set(asset, { symbol, ...raw });
  };

  switch (exchange) {
    case 'hyperliquid': {
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await new HyperliquidClient().getPerpAssetContexts();
      meta.universe.forEach((asset, i) => {
        const c = contexts[i];
        if (!c || asset.isDelisted) return;
        const price = c.midPx ?? c.markPx;
        add(asset.name, {
          price,
          open: c.prevDayPx,
          volume: c.dayBaseVlm,
          quoteVolume: c.dayNtlVlm,
        });
      });
      break;
    }
    case 'binance': {
      const tickers = await new BinanceClient().get24hrChangeStatistics({
        type: 'FULL',
      });
      for (const t of tickers) {
        if (!('priceChangePercent' in t)) continue;
        add(t.symbol, {
          price: t.lastPrice,
          change: t.priceChangePercent,
          high: t.highPrice,
          low: t.lowPrice,
          volume: t.volume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case 'bybit': {
      const params: GetTickersParamsV5<'spot'> = { category: 'spot' };
      const res = await new BybitClient().getTickers(params);
      check(res.retCode === 0, res.retMsg);
      for (const t of res.result.list) {
        add(t.symbol, {
          price: t.lastPrice,
          change: times(t.price24hPcnt, 100),
          high: t.highPrice24h,
          low: t.lowPrice24h,
          volume: t.volume24h,
          quoteVolume: t.turnover24h,
        });
      }
      break;
    }
    case 'okx': {
      const tickers = await new OkxClient().getTickers({ instType: 'SPOT' });
      for (const t of tickers) {
        add(t.instId, {
          price: t.last,
          open: t.open24h,
          high: t.high24h,
          low: t.low24h,
          volume: t.vol24h,
          quoteVolume: t.volCcy24h,
        });
      }
      break;
    }
    case 'bitget': {
      const res = await new BitgetClient().getSpotTicker();
      check(res.code === '00000', res.msg);
      for (const t of res.data) {
        add(t.symbol, {
          price: t.lastPr,
          open: t.open,
          high: t.high24h,
          low: t.low24h,
          volume: t.baseVolume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case 'kucoin': {
      const res = await new KucoinClient().getTickers();
      check(res.code === '200000', res.code);
      for (const t of res.data.ticker) {
        add(t.symbol, {
          price: t.last,
          change: times(t.changeRate, 100),
          high: t.high,
          low: t.low,
          volume: t.vol,
          quoteVolume: t.volValue,
        });
      }
      break;
    }
    case 'gateio': {
      const tickers = await new GateClient().getSpotTicker();
      for (const t of tickers) {
        add(t.currency_pair, {
          price: t.last,
          change: t.change_percentage,
          high: t.high_24h,
          low: t.low_24h,
          volume: t.base_volume,
          quoteVolume: t.quote_volume,
        });
      }
      break;
    }
    case 'coinbase': {
      const params: GetAdvTradePublicProductsRequest = {
        product_type: 'SPOT',
        product_ids: [...wanted.keys()],
      };
      const res = await new CoinbaseClient().getPublicProducts(params);
      for (const t of res.products) {
        if (t.quote_currency_id !== 'USD') continue;
        add(t.product_id, {
          price: t.price,
          change: t.price_percentage_change_24h,
          high: extraNumber(t, 'high_24h'),
          low: extraNumber(t, 'low_24h'),
          volume: t.volume_24h,
          quoteVolume: t.approximate_quote_24h_volume,
        });
      }
      break;
    }
    case 'kraken': {
      const [pairs, res] = await Promise.all([
        getKrakenPairs(),
        kraken.getTicker(),
      ]);
      check(!res.error?.length, res.error);
      for (const [key, t] of Object.entries(res.result)) {
        const pair = pairs[key];
        if (!pair?.wsname || !wanted.has(pair.wsname)) continue;
        const asset = wanted.get(pair.wsname);
        if (asset === undefined) continue;
        // Kraken's opening price is the start of the current UTC day,
        // so the Spot ticker does not provide a rolling 24-hour change.
        result.set(asset, {
          symbol: key,
          price: t.c[0],
          high: t.h[1],
          low: t.l[1],
          volume: t.v[1],
          quoteVolume:
            num(t.v[1]) !== null && num(t.p[1]) !== null
              ? Number(t.v[1]) * Number(t.p[1])
              : null,
        });
      }
      break;
    }
    case 'htx': {
      const client = new HtxClient();
      const res = await client.getTickers();
      check(res.status === 'ok', res.status);
      const listed = res.data.filter((t) => wanted.has(t.symbol));
      await Promise.all(
        listed.map(async ({ symbol }) => {
          const detail = await client.get24hMarketSummary({ symbol });
          check(detail.status === 'ok', detail.status);
          const t = detail.tick;
          if (!t) return;
          add(symbol, {
            price: t.close,
            open: t.open,
            high: t.high,
            low: t.low,
            volume: t.amount,
            quoteVolume: t.vol,
          });
        }),
      );
      break;
    }
  }
  return result;
}

async function fetchTickers(exchange: Exchange, assets: string[]) {
  const raw = await requestTickers(exchange, assets);
  const tickers: Ticker[] = [];
  const missing: string[] = [];
  for (const asset of assets) {
    const t = raw.get(asset);
    const price = num(t?.price);
    if (!t || price === null || price <= 0) {
      missing.push(asset);
      continue;
    }
    const open = num(t.open);
    const change =
      t.change !== undefined
        ? num(t.change)
        : open !== null && open > 0
          ? ((price - open) / open) * 100
          : null;
    tickers.push({
      asset,
      exchange,
      symbol: t.symbol,
      quote:
        exchange === 'hyperliquid'
          ? 'USDC'
          : exchange === 'coinbase' || exchange === 'kraken'
            ? 'USD'
            : 'USDT',
      market: exchange === 'hyperliquid' ? 'perpetual' : 'spot',
      price,
      change24hPercent: change,
      high24h: num(t.high),
      low24h: num(t.low),
      volume24h: num(t.volume),
      quoteVolume24h: num(t.quoteVolume),
    });
  }
  return { tickers, missing };
}

import { appendFile, mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type Condition = 'above' | 'below' | 'move' | 'spread';

export interface AlertRule {
  id: string;
  asset: string;
  condition: Condition;
  value: number;
  source: Exchange | 'median';
  cooldownSeconds: number;
}

interface RuleState {
  active: boolean;
  baseline: number | null;
  lastTriggered: number | null;
  pending: boolean;
}

interface State {
  version: 1;
  rulesKey: string;
  rules: Record<string, RuleState>;
}

export interface AlertEvent {
  id: string;
  ruleId: string;
  asset: string;
  condition: Condition;
  source: Exchange | 'median';
  threshold: number;
  observed: number;
  price: number;
  exchangeCount: number;
  time: string;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const high = sorted[mid];
  if (high === undefined) throw new Error('No prices available');
  return sorted.length % 2 ? high : ((sorted[mid - 1] ?? high) + high) / 2;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === 'object' && 'message' in error)
    return String(error.message);
  return typeof error === 'string' ? error : JSON.stringify(error);
}

function isExchange(value: unknown): value is Exchange {
  return (
    typeof value === 'string' &&
    (EXCHANGES as readonly string[]).includes(value)
  );
}

export function parseRules(input: unknown): AlertRule[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 30) {
    throw new Error('Rules must be an array containing 1 to 30 alerts');
  }
  const ids = new Set<string>();
  const rules = input.map((item: unknown, index): AlertRule => {
    if (item === null || typeof item !== 'object' || Array.isArray(item))
      throw new Error('Invalid rule ' + (index + 1));
    const r = item as Record<string, unknown>;
    const allowed = [
      'id',
      'asset',
      'condition',
      'value',
      'source',
      'cooldownSeconds',
    ];
    for (const key of Object.keys(r)) {
      if (!allowed.includes(key))
        throw new Error('Unknown field in rule ' + (index + 1) + ': ' + key);
    }
    if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(r.id))
      throw new Error(
        'Each rule needs an id of 1 to 40 letters, digits, underscores or hyphens',
      );
    if (ids.has(r.id)) throw new Error('Duplicate rule id: ' + r.id);
    ids.add(r.id);
    if (typeof r.asset !== 'string' || !/^[A-Za-z0-9]{1,20}$/.test(r.asset))
      throw new Error('Invalid asset in rule ' + r.id);
    if (
      r.condition !== 'above' &&
      r.condition !== 'below' &&
      r.condition !== 'move' &&
      r.condition !== 'spread'
    ) {
      throw new Error(
        'Condition must be above, below, move or spread in rule ' + r.id,
      );
    }
    if (
      typeof r.value !== 'number' ||
      !Number.isFinite(r.value) ||
      r.value <= 0
    )
      throw new Error('Value must be a positive number in rule ' + r.id);
    const source = r.source ?? 'median';
    if (source !== 'median' && !isExchange(source))
      throw new Error('Unknown source in rule ' + r.id);
    if (r.condition === 'spread' && source !== 'median')
      throw new Error(
        'Spread rules use all exchanges; omit source in rule ' + r.id,
      );
    const cooldown = r.cooldownSeconds ?? 0;
    if (
      typeof cooldown !== 'number' ||
      !Number.isFinite(cooldown) ||
      cooldown < 0 ||
      cooldown > 86_400
    ) {
      throw new Error(
        'cooldownSeconds must be between 0 and 86400 in rule ' + r.id,
      );
    }
    return {
      id: r.id,
      asset: r.asset.toUpperCase(),
      condition: r.condition,
      value: r.value,
      source,
      cooldownSeconds: cooldown,
    };
  });
  if (new Set(rules.map((r) => r.asset)).size > 10)
    throw new Error('Monitor no more than 10 different assets');
  return rules;
}

export function evaluate(
  rule: AlertRule,
  state: RuleState,
  prices: { exchange: Exchange; price: number }[],
  now: number,
): {
  state: RuleState;
  observed: number | null;
  price: number | null;
  trigger: boolean;
} {
  const selected =
    rule.source === 'median'
      ? prices
      : prices.filter((p) => p.exchange === rule.source);
  if (
    selected.length === 0 ||
    (rule.condition === 'spread' && selected.length < 2)
  ) {
    return { state, observed: null, price: null, trigger: false };
  }
  const values = selected.map((p) => p.price);
  const price = median(values);
  const baseline = state.baseline ?? price;
  let observed: number;
  switch (rule.condition) {
    case 'above':
    case 'below':
      observed = price;
      break;
    case 'move':
      observed = ((price - baseline) / baseline) * 100;
      break;
    case 'spread':
      observed = ((Math.max(...values) - Math.min(...values)) / price) * 100;
      break;
  }
  const active =
    rule.condition === 'above'
      ? observed >= rule.value
      : rule.condition === 'below'
        ? observed <= rule.value
        : Math.abs(observed) >= rule.value;
  const cooled =
    state.lastTriggered === null ||
    now - state.lastTriggered >= rule.cooldownSeconds * 1000;
  const pending = active && (!state.active || state.pending);
  const trigger = pending && cooled;
  const next: RuleState = {
    active,
    baseline: trigger && rule.condition === 'move' ? price : baseline,
    lastTriggered: trigger ? now : state.lastTriggered,
    pending: pending && !trigger,
  };
  if (trigger && rule.condition === 'move') next.active = false;
  return { state: next, observed, price, trigger };
}

async function limited<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Request timed out')),
          15_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      '--' + name + ' must be an integer between ' + min + ' and ' + max,
    );
  }
  return n;
}

async function main() {
  const { values } = parseArgs({
    options: {
      rules: { type: 'string', default: 'alerts.json' },
      state: { type: 'string', default: 'alerts-state.json' },
      events: { type: 'string', default: 'alert-events.jsonl' },
      exchanges: { type: 'string', default: EXCHANGES.join(',') },
      interval: { type: 'string', default: '30' },
      count: { type: 'string', default: '1' },
      reset: { type: 'boolean', default: false },
    },
  });
  const files = [values.rules, values.state, values.events].map((f) =>
    path.resolve(f),
  );
  if (new Set(files).size !== files.length)
    throw new Error('Rules, state and events must use different files');
  const rules = parseRules(
    JSON.parse(await readFile(values.rules, 'utf8')) as unknown,
  );
  const interval = integer(values.interval, 'interval', 10, 3600);
  const count = integer(values.count, 'count', 0, 100_000);
  const exchanges: Exchange[] = [];
  for (const name of values.exchanges
    .split(',')
    .map((s) => s.trim().toLowerCase())) {
    if (!isExchange(name)) throw new Error('Unknown exchange: ' + name);
    if (!exchanges.includes(name)) exchanges.push(name);
  }
  for (const rule of rules) {
    if (rule.source !== 'median' && !exchanges.includes(rule.source)) {
      throw new Error(
        'Source ' +
          rule.source +
          ' for rule ' +
          rule.id +
          ' is not included in --exchanges',
      );
    }
    if (rule.condition === 'spread' && exchanges.length < 2)
      throw new Error('Spread rules require at least two exchanges');
  }

  const webhook = process.env.ALERT_WEBHOOK_URL;
  if (webhook) {
    const url = new URL(webhook);
    const local =
      url.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !local)
      throw new Error(
        'ALERT_WEBHOOK_URL must use HTTPS or a local HTTP address',
      );
  }
  const secret = process.env.ALERT_WEBHOOK_SECRET;
  if (webhook && secret !== undefined && secret.length < 16)
    throw new Error('ALERT_WEBHOOK_SECRET must contain at least 16 characters');

  const rulesKey = createHash('sha256')
    .update(JSON.stringify({ rules, exchanges }))
    .digest('hex');
  let state: State = {
    version: 1,
    rulesKey,
    rules: Object.fromEntries(
      rules.map((r) => [
        r.id,
        { active: false, baseline: null, lastTriggered: null, pending: false },
      ]),
    ),
  };
  if (!values.reset) {
    try {
      const saved = JSON.parse(await readFile(values.state, 'utf8')) as State;
      if (saved.version !== 1 || saved.rulesKey !== rulesKey || !saved.rules) {
        throw new Error(
          'Saved state belongs to different rules or exchanges. Use --reset or another --state file.',
        );
      }
      for (const r of rules) {
        const s = saved.rules[r.id];
        if (
          !s ||
          typeof s.active !== 'boolean' ||
          typeof s.pending !== 'boolean' ||
          !(
            s.baseline === null ||
            (typeof s.baseline === 'number' &&
              Number.isFinite(s.baseline) &&
              s.baseline > 0)
          ) ||
          !(
            s.lastTriggered === null ||
            (typeof s.lastTriggered === 'number' &&
              Number.isFinite(s.lastTriggered))
          )
        ) {
          throw new Error(
            'Saved state is invalid. Use --reset to start again.',
          );
        }
      }
      state = saved;
    } catch (error) {
      if (
        !(
          error !== null &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'ENOENT'
        )
      )
        throw error;
    }
  }

  for (const f of [values.state, values.events])
    await mkdir(path.dirname(path.resolve(f)), { recursive: true });
  const assets = [...new Set(rules.map((r) => r.asset))];
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  async function save() {
    const temp = values.state + '.' + process.pid + '.tmp';
    await writeFile(temp, JSON.stringify(state, null, 2) + '\n');
    await rename(temp, values.state);
  }

  try {
    for (
      let poll = 0;
      (count === 0 || poll < count) && !controller.signal.aborted;
      poll++
    ) {
      const results = await Promise.all(
        exchanges.map(async (exchange) => {
          try {
            const data = await limited(fetchTickers(exchange, assets));
            return {
              exchange,
              tickers: data.tickers,
              missing: data.missing,
              error: null as string | null,
            };
          } catch (error) {
            return {
              exchange,
              tickers: [] as Ticker[],
              missing: assets,
              error: errorText(error),
            };
          }
        }),
      );
      const tickers = results.flatMap((r) => r.tickers);
      for (const r of results) {
        if (r.error) console.error(r.exchange + ': ' + r.error);
        else if (r.missing.length)
          console.error(r.exchange + ': no price for ' + r.missing.join(', '));
      }
      if (tickers.length === 0) {
        console.error(
          'No exchange returned prices. Alert state was not changed.',
        );
        process.exitCode = 1;
      } else {
        process.exitCode = 0;
        const now = Date.now();
        const summary = assets.map((asset) => {
          const prices = tickers.filter((t) => t.asset === asset);
          return {
            asset,
            median: prices.length ? median(prices.map((p) => p.price)) : null,
            exchanges: prices.length,
          };
        });
        console.log(new Date(now).toISOString());
        console.table(summary);
        for (const rule of rules) {
          const previous = state.rules[rule.id];
          if (!previous) throw new Error('Missing state for ' + rule.id);
          const prices = tickers.filter((t) => t.asset === rule.asset);
          const result = evaluate(rule, previous, prices, now);
          if (
            result.trigger &&
            result.observed !== null &&
            result.price !== null
          ) {
            const event: AlertEvent = {
              id: randomUUID(),
              ruleId: rule.id,
              asset: rule.asset,
              condition: rule.condition,
              source: rule.source,
              threshold: rule.value,
              observed: result.observed,
              price: result.price,
              exchangeCount: rule.source === 'median' ? prices.length : 1,
              time: new Date(now).toISOString(),
            };
            await appendFile(values.events, JSON.stringify(event) + '\n');
            console.log(JSON.stringify(event));
            state.rules[rule.id] = result.state;
            await save();
            if (webhook) {
              const body = JSON.stringify(event);
              const headers: Record<string, string> = {
                'Content-Type': 'application/json',
                'X-Alert-Id': event.id,
              };
              if (secret !== undefined)
                headers['X-Alert-Signature'] =
                  'sha256=' +
                  createHmac('sha256', secret).update(body).digest('hex');
              try {
                const response = await fetch(webhook, {
                  method: 'POST',
                  headers,
                  body,
                  redirect: 'error',
                  signal: AbortSignal.timeout(10_000),
                });
                if (!response.ok)
                  throw new Error('Webhook returned HTTP ' + response.status);
                await response.body?.cancel();
              } catch (error) {
                console.error(
                  'Webhook delivery failed for ' +
                    event.id +
                    ': ' +
                    errorText(error),
                );
                process.exitCode = 2;
              }
            }
          } else {
            state.rules[rule.id] = result.state;
          }
        }
        await save();
      }
      if (count !== 0 && poll + 1 >= count) break;
      try {
        await sleep(interval * 1000, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
