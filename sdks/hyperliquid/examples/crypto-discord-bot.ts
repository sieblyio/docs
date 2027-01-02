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

import { createPublicKey, verify } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const DISCORD_API = 'https://discord.com/api/v10';
const NAMES: Record<Exchange, string> = {
  hyperliquid: 'Hyperliquid',
  binance: 'Binance',
  bybit: 'Bybit',
  okx: 'OKX',
  bitget: 'Bitget',
  kucoin: 'KuCoin',
  gateio: 'Gate.io',
  coinbase: 'Coinbase',
  kraken: 'Kraken',
  htx: 'HTX',
};

class InputError extends Error {}

function isExchange(value: string): value is Exchange {
  return EXCHANGES.some((exchange) => exchange === value);
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function assetsOf(value: string): string[] {
  const assets = [
    ...new Set(
      value
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
  if (
    !assets.length ||
    assets.length > 5 ||
    assets.some((a) => !/^[A-Z0-9]{1,15}$/.test(a))
  )
    throw new InputError(
      'Enter one to five asset symbols, for example BTC,ETH.',
    );
  return assets;
}

function exchangesOf(value: string | undefined): Exchange[] {
  if (!value || value.toLowerCase() === 'all') return [...EXCHANGES];
  const values = [
    ...new Set(
      value
        .toLowerCase()
        .split(',')
        .map((s) => s.trim()),
    ),
  ];
  return values.map((v) => {
    if (!isExchange(v))
      throw new InputError(
        'Unknown exchange: ' +
          v +
          '. Choose from ' +
          EXCHANGES.join(', ') +
          '.',
      );
    return v;
  });
}

interface Snapshot {
  tickers: Ticker[];
  problems: string[];
}

const cache = new Map<string, { expires: number; value: Promise<Snapshot> }>();

async function exchangeSnapshot(
  exchange: Exchange,
  assets: string[],
): Promise<Snapshot> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('request timed out')), 10_000);
    });
    const result = await Promise.race([
      fetchTickers(exchange, assets),
      timeout,
    ]);
    return {
      tickers: result.tickers,
      problems: result.missing.map(
        (asset) => NAMES[exchange] + ': no price for ' + asset,
      ),
    };
  } catch {
    return {
      tickers: [],
      problems: [NAMES[exchange] + ': request failed'],
    };
  } finally {
    clearTimeout(timer);
  }
}

function snapshot(assets: string[], exchanges: Exchange[]): Promise<Snapshot> {
  const parts = exchanges.map((exchange) => {
    const key = exchange + ':' + assets.join(',');
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    const value = exchangeSnapshot(exchange, assets);
    cache.set(key, { expires: Date.now() + 10_000, value });
    void value.then((result) => {
      if (!result.tickers.length && cache.get(key)?.value === value)
        cache.delete(key);
    });
    return value;
  });
  for (const [key, entry] of cache) {
    if (entry.expires <= Date.now()) cache.delete(key);
  }
  return Promise.all(parts).then((results) => ({
    tickers: results.flatMap((r) => r.tickers),
    problems: results.flatMap((r) => r.problems),
  }));
}

function fmt(n: number): string {
  return n.toLocaleString('en-GB', { maximumSignificantDigits: 10 });
}

function message(data: Snapshot): string {
  const lines: string[] = [];
  const assets = [...new Set(data.tickers.map((t) => t.asset))];
  for (const asset of assets) {
    lines.push('**' + asset + '**');
    for (const t of data.tickers.filter((item) => item.asset === asset)) {
      const change =
        t.change24hPercent === null
          ? ''
          : ' (' +
            (t.change24hPercent >= 0 ? '+' : '') +
            t.change24hPercent.toFixed(2) +
            '% 24h)';
      lines.push(
        NAMES[t.exchange] +
          ': ' +
          fmt(t.price) +
          ' ' +
          t.quote +
          ' [' +
          t.market +
          ']' +
          change,
      );
    }
  }
  if (data.problems.length) lines.push(...data.problems);
  lines.push('Retrieved ' + new Date().toISOString());
  return lines.join('\n');
}

function split(text: string, limit = 1900): string[] {
  const output: string[] = [];
  let chunk = '';
  for (const raw of text.split('\n')) {
    const line = raw.slice(0, limit);
    if (chunk && chunk.length + line.length + 1 > limit) {
      output.push(chunk);
      chunk = line;
    } else chunk = chunk ? chunk + '\n' + line : line;
  }
  if (chunk) output.push(chunk);
  return output;
}

type JsonRecord = Record<string, unknown>;
function record(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function discord(
  url: string,
  method: 'POST' | 'PATCH' | 'PUT',
  body: unknown,
  token?: string,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: 'Bot ' + token } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
    } catch {
      throw new Error('Discord request failed or timed out.');
    }
    if (response.ok) {
      await response.arrayBuffer();
      return;
    }
    if (response.status === 429 && attempt < 2) {
      let retry = Number(response.headers.get('retry-after') ?? '1');
      try {
        const data: unknown = await response.json();
        if (record(data) && typeof data.retry_after === 'number')
          retry = data.retry_after;
      } catch {
        // Use the response header when the body is not JSON.
      }
      if (!Number.isFinite(retry) || retry < 0 || retry > 60)
        throw new Error('Discord rate limit exceeded. Try again later.');
      await sleep(Math.max(100, retry * 1000));
      continue;
    }
    await response.arrayBuffer();
    throw new Error('Discord returned HTTP ' + response.status + '.');
  }
}

function webhookUrl(): string {
  const value = required('DISCORD_WEBHOOK_URL');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('DISCORD_WEBHOOK_URL must be a Discord webhook URL.');
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'discord.com' ||
    !/^\/api\/(v\d+\/)?webhooks\/\d+\/[\w-]+$/.test(url.pathname)
  )
    throw new Error(
      'DISCORD_WEBHOOK_URL must be a https://discord.com/api/webhooks/... URL.',
    );
  url.searchParams.set('wait', 'true');
  return url.toString();
}

async function postWebhook(url: string, text: string): Promise<void> {
  for (const content of split(text))
    await discord(url, 'POST', { content, allowed_mentions: { parse: [] } });
}

const definitions = [
  {
    name: 'crypto',
    description: 'Get crypto prices from one exchange',
    options: [
      {
        type: 3,
        name: 'assets',
        description: 'Up to five symbols separated by commas, such as BTC,ETH',
        required: true,
        max_length: 100,
      },
      {
        type: 3,
        name: 'exchange',
        description: 'Exchange (default: Hyperliquid)',
        required: false,
        choices: EXCHANGES.map((e) => ({ name: NAMES[e], value: e })),
      },
    ],
  },
  {
    name: 'compare',
    description: 'Compare a crypto price across 10 exchanges',
    options: [
      {
        type: 3,
        name: 'asset',
        description: 'Asset symbol, such as BTC',
        required: true,
        max_length: 15,
      },
    ],
  },
];

function snowflake(name: string): string {
  const value = required(name);
  if (!/^\d+$/.test(value))
    throw new Error(name + ' must be a numeric Discord ID.');
  return value;
}

async function register(): Promise<void> {
  const app = snowflake('DISCORD_APPLICATION_ID');
  const guild = snowflake('DISCORD_GUILD_ID');
  await discord(
    DISCORD_API + '/applications/' + app + '/guilds/' + guild + '/commands',
    'PUT',
    definitions,
    required('DISCORD_BOT_TOKEN'),
  );
  console.log(
    'Registered /crypto and /compare in Discord server ' + guild + '.',
  );
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 64 * 1024) throw new InputError('Request body is too large.');
    parts.push(buffer);
  }
  return Buffer.concat(parts);
}

function option(options: unknown, name: string): string | undefined {
  if (!Array.isArray(options)) return undefined;
  for (const item of options) {
    if (record(item) && item.name === name && typeof item.value === 'string')
      return item.value;
  }
  return undefined;
}

async function serve(): Promise<void> {
  const app = snowflake('DISCORD_APPLICATION_ID');
  const publicKey = required('DISCORD_PUBLIC_KEY');
  if (!/^[0-9a-fA-F]{64}$/.test(publicKey))
    throw new Error('DISCORD_PUBLIC_KEY must be 64 hexadecimal characters.');
  // Ed25519 SubjectPublicKeyInfo DER prefix followed by the 32-byte public key.
  const key = createPublicKey({
    key: Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      Buffer.from(publicKey, 'hex'),
    ]),
    format: 'der',
    type: 'spki',
  });
  const guilds = new Set(
    required('DISCORD_ALLOWED_GUILD_IDS')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  if (!guilds.size || [...guilds].some((g) => !/^\d+$/.test(g)))
    throw new Error(
      'DISCORD_ALLOWED_GUILD_IDS must contain numeric server IDs.',
    );
  const port = Number(process.env.PORT ?? '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('PORT must be an integer from 1 to 65535.');

  const seen = new Map<string, number>();
  let active = 0;

  async function answer(data: JsonRecord, token: string): Promise<void> {
    let content: string;
    try {
      if (data.name === 'crypto') {
        const assets = assetsOf(option(data.options, 'assets') ?? '');
        const exchange = option(data.options, 'exchange') ?? 'hyperliquid';
        content = message(await snapshot(assets, exchangesOf(exchange)));
      } else if (data.name === 'compare') {
        const assets = assetsOf(option(data.options, 'asset') ?? '');
        if (assets.length !== 1)
          throw new InputError('Enter one asset symbol, such as BTC.');
        content = message(await snapshot(assets, [...EXCHANGES]));
      } else {
        content = 'Unknown command.';
      }
    } catch (error) {
      content =
        error instanceof InputError
          ? error.message
          : 'Could not read market data. Try again later.';
    }
    try {
      const base =
        DISCORD_API + '/webhooks/' + app + '/' + encodeURIComponent(token);
      const parts = split(content);
      for (const [index, part] of parts.entries()) {
        await discord(
          index === 0 ? base + '/messages/@original' : base,
          index === 0 ? 'PATCH' : 'POST',
          { content: part, allowed_mentions: { parse: [] } },
        );
      }
    } catch (error) {
      console.error(
        error instanceof Error ? error.message : 'Discord reply failed.',
      );
    } finally {
      active--;
    }
  }

  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      json(res, 200, { ok: true });
      return;
    }
    if (req.method !== 'POST' || req.url !== '/discord/interactions') {
      json(res, 404, { error: 'Not found' });
      return;
    }
    let body: Buffer;
    try {
      body = await readBody(req);
    } catch {
      json(res, 413, { error: 'Invalid or oversized request body' });
      return;
    }
    const signature = req.headers['x-signature-ed25519'];
    const timestamp = req.headers['x-signature-timestamp'];
    if (
      typeof signature !== 'string' ||
      typeof timestamp !== 'string' ||
      !/^[0-9a-fA-F]{128}$/.test(signature) ||
      !/^\d+$/.test(timestamp) ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      !verify(
        null,
        Buffer.concat([Buffer.from(timestamp), body]),
        key,
        Buffer.from(signature, 'hex'),
      )
    ) {
      json(res, 401, { error: 'Invalid request signature' });
      return;
    }

    let interaction: unknown;
    try {
      interaction = JSON.parse(body.toString('utf8'));
    } catch {
      json(res, 400, { error: 'Invalid JSON' });
      return;
    }
    if (!record(interaction)) {
      json(res, 400, { error: 'Invalid interaction' });
      return;
    }
    if (interaction.type === 1) {
      json(res, 200, { type: 1 });
      return;
    }
    if (interaction.application_id !== app) {
      json(res, 401, { error: 'Unexpected application' });
      return;
    }
    if (
      typeof interaction.guild_id !== 'string' ||
      !guilds.has(interaction.guild_id)
    ) {
      json(res, 200, {
        type: 4,
        data: {
          content: 'This bot is not enabled for this conversation.',
          flags: 64,
        },
      });
      return;
    }
    if (
      interaction.type !== 2 ||
      !record(interaction.data) ||
      typeof interaction.id !== 'string' ||
      typeof interaction.token !== 'string'
    ) {
      json(res, 400, { error: 'Unsupported interaction' });
      return;
    }
    const now = Date.now();
    for (const [id, time] of seen) {
      if (now - time > 600_000) seen.delete(id);
    }
    if (seen.has(interaction.id)) {
      json(res, 409, { error: 'Duplicate interaction' });
      return;
    }
    if (active >= 10) {
      json(res, 200, {
        type: 4,
        data: { content: 'The bot is busy. Try again shortly.', flags: 64 },
      });
      return;
    }
    seen.set(interaction.id, now);
    active++;
    const data = interaction.data;
    const token = interaction.token;
    res.once('finish', () => {
      void answer(data, token);
    });
    json(res, 200, { type: 5 });
  });

  const host = process.env.HOST ?? '127.0.0.1';
  server.listen(port, host, () => {
    console.log(
      'Listening on http://' + host + ':' + port + '/discord/interactions',
    );
  });
  const stop = () => {
    server.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

interface AlertRule {
  id: string;
  exchange: Exchange;
  asset: string;
  above?: number;
  below?: number;
}

function rulesOf(value: unknown): AlertRule[] {
  if (!Array.isArray(value) || !value.length || value.length > 50)
    throw new Error('The alerts file must contain an array of 1 to 50 rules.');
  const ids = new Set<string>();
  return value.map((item: unknown, index) => {
    const label = 'Alert rule ' + (index + 1);
    if (
      !record(item) ||
      typeof item.id !== 'string' ||
      !item.id ||
      ids.has(item.id) ||
      typeof item.exchange !== 'string' ||
      !isExchange(item.exchange) ||
      typeof item.asset !== 'string'
    )
      throw new Error(
        label + ' needs a unique id, a valid exchange and an asset.',
      );
    ids.add(item.id);
    const assets = assetsOf(item.asset);
    if (assets.length !== 1) throw new Error(label + ' needs one asset.');
    const hasAbove = item.above !== undefined;
    const hasBelow = item.below !== undefined;
    if (hasAbove === hasBelow)
      throw new Error(label + ' needs either above or below.');
    const threshold = hasAbove ? item.above : item.below;
    if (
      typeof threshold !== 'number' ||
      !Number.isFinite(threshold) ||
      threshold <= 0
    )
      throw new Error(label + ' threshold must be a positive number.');
    return {
      id: item.id,
      exchange: item.exchange,
      asset: assets[0] ?? '',
      ...(hasAbove ? { above: threshold } : { below: threshold }),
    };
  });
}

async function watch(
  file: string,
  interval: number,
  once: boolean,
): Promise<void> {
  const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
  const rules = rulesOf(raw);
  const url = webhookUrl();
  const statePath = file + '.state.json';
  let delivered = new Map<string, string>();
  try {
    const saved: unknown = JSON.parse(await readFile(statePath, 'utf8'));
    if (!record(saved)) throw new Error('Invalid state file: ' + statePath);
    for (const [id, value] of Object.entries(saved)) {
      if (typeof value !== 'string')
        throw new Error('Invalid state file: ' + statePath);
      delivered.set(id, value);
    }
  } catch (error) {
    if (!(record(error) && error.code === 'ENOENT')) throw error;
  }

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const assets = [...new Set(rules.map((r) => r.asset))];
  if (assets.length > 5)
    throw new Error('Alert rules can monitor at most five different assets.');
  const exchanges = [...new Set(rules.map((r) => r.exchange))];

  try {
    while (!controller.signal.aborted) {
      const data = await snapshot(assets, exchanges);
      const relevant = new Set(
        rules.flatMap((rule) => {
          const found = data.tickers.some(
            (t) => t.exchange === rule.exchange && t.asset === rule.asset,
          );
          return found ? [] : [rule.id];
        }),
      );
      for (const id of relevant)
        console.error('No current price for alert rule ' + id + '.');

      for (const rule of rules) {
        if (controller.signal.aborted) break;
        const ticker = data.tickers.find(
          (t) => t.exchange === rule.exchange && t.asset === rule.asset,
        );
        if (!ticker) continue;
        const signature = JSON.stringify(rule);
        if (delivered.get(rule.id) === signature) continue;
        const hit =
          rule.above !== undefined
            ? ticker.price >= rule.above
            : rule.below !== undefined && ticker.price <= rule.below;
        if (!hit) continue;
        const condition =
          rule.above !== undefined
            ? 'at or above ' + fmt(rule.above)
            : 'at or below ' + fmt(rule.below ?? 0);
        try {
          await postWebhook(
            url,
            '**Price alert: ' +
              rule.asset +
              '**\n' +
              NAMES[rule.exchange] +
              ' ' +
              ticker.market +
              ': ' +
              fmt(ticker.price) +
              ' ' +
              ticker.quote +
              '\nRule ' +
              rule.id +
              ': ' +
              condition +
              '\n' +
              new Date().toISOString(),
          );
          delivered = new Map(delivered);
          delivered.set(rule.id, signature);
          await writeFile(
            statePath + '.tmp',
            JSON.stringify(Object.fromEntries(delivered), null, 2) + '\n',
            { mode: 0o600 },
          );
          await rename(statePath + '.tmp', statePath);
        } catch (error) {
          console.error(
            'Could not deliver or save alert ' +
              rule.id +
              ': ' +
              (error instanceof Error ? error.message : String(error)),
          );
          if (once) process.exitCode = 1;
        }
      }
      if (once) {
        if (relevant.size) process.exitCode = 1;
        break;
      }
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

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      assets: { type: 'string', default: 'BTC' },
      exchanges: { type: 'string', default: 'all' },
      file: { type: 'string', default: 'alerts.json' },
      interval: { type: 'string', default: '60' },
      once: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0] ?? 'prices';
  if (positionals.length > 1) throw new Error('Pass only one command.');
  switch (command) {
    case 'prices':
    case 'digest': {
      const url = command === 'digest' ? webhookUrl() : undefined;
      const data = await snapshot(
        assetsOf(values.assets),
        exchangesOf(values.exchanges),
      );
      const text = message(data);
      if (url) {
        await postWebhook(url, text);
        console.log('Sent price digest to Discord.');
      } else console.log(text.replaceAll('**', ''));
      if (!data.tickers.length) process.exitCode = 1;
      return;
    }
    case 'register':
      return register();
    case 'serve':
      return serve();
    case 'watch': {
      const interval = Number(values.interval);
      if (!Number.isInteger(interval) || interval < 15 || interval > 86400)
        throw new Error(
          '--interval must be an integer from 15 to 86400 seconds.',
        );
      return watch(values.file, interval, values.once);
    }
    default:
      throw new Error(
        'Usage: crypto-discord-bot.mts [prices|digest|register|serve|watch]',
      );
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
