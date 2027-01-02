import { appendFile, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import {
  DefaultLogger,
  FuturesClient,
  SpotClient,
  WebsocketClient,
  WS_KEY_MAP,
  type SpotGetKlineReq,
  type SpotKline,
  type FuturesKline,
  type WsKey,
} from '@siebly/htx-api';

const periods = [
  '1min',
  '5min',
  '15min',
  '30min',
  '60min',
  '4hour',
  '1day',
] as const satisfies readonly SpotGetKlineReq['period'][];
type Period = (typeof periods)[number];
type Product = 'spot' | 'usdt' | 'coin';
type Channel =
  | 'summary'
  | 'book'
  | 'trades'
  | 'candles'
  | 'index'
  | 'mark'
  | 'premium';

interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  baseVolume: number;
  contracts: number | null;
  quoteTurnover: number | null;
  trades: number;
}
interface Trade {
  time: number;
  price: number;
  amount: number;
  side: string;
  spotId: string | null;
}
interface Book {
  version: number;
  bids: [number, number][];
  asks: [number, number][];
}
interface Market {
  id: string;
  product: Product;
  symbol: string;
  key: WsKey;
  contractSize: number | null;
  summary: Record<string, number> | null;
  book: Book | null;
  candles: Map<number, Candle>;
  liveTrades: Trade[];
  historyTrades: Trade[];
  references: Record<string, number>;
  funding: { rate: number; nextTime: string | null } | null;
  generation: number;
  loading: boolean;
  historyAt: number;
  historyLoaded: boolean;
  error: string | null;
  updatedAt: number;
}

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function num(v: unknown): number {
  if (
    (typeof v !== 'number' && typeof v !== 'string') ||
    v === '' ||
    !Number.isFinite(Number(v))
  ) {
    throw new Error('Unexpected numeric value in HTX data');
  }
  return Number(v);
}
function err(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (record(e) && typeof e.message === 'string') return e.message;
  return String(e);
}
function parseMarket(input: string) {
  const [product, raw, extra] = input.split(':');
  if (!raw || extra !== undefined)
    throw new Error('Use spot:btcusdt, usdt:BTC-USDT or coin:BTC-USD');
  if (product === 'spot' && /^[a-z0-9]+$/i.test(raw)) {
    const symbol = raw.toLowerCase();
    return {
      id: product + ':' + symbol,
      product,
      symbol,
      key: WS_KEY_MAP.spotPublic,
    } as const;
  }
  if (product === 'usdt' && /^[A-Z0-9]+-USDT$/i.test(raw)) {
    const symbol = raw.toUpperCase();
    return {
      id: product + ':' + symbol,
      product,
      symbol,
      key: WS_KEY_MAP.linearSwapPublic,
    } as const;
  }
  if (product === 'coin' && /^[A-Z0-9]+-USD$/i.test(raw)) {
    const symbol = raw.toUpperCase();
    return {
      id: product + ':' + symbol,
      product,
      symbol,
      key: WS_KEY_MAP.coinSwapPublic,
    } as const;
  }
  throw new Error('Use spot:btcusdt, usdt:BTC-USDT or coin:BTC-USD');
}
function levels(v: unknown): [number, number][] {
  if (!Array.isArray(v)) throw new Error('Unexpected HTX order book');
  return v.slice(0, 10).map((row: unknown) => {
    if (!Array.isArray(row)) throw new Error('Unexpected HTX order book level');
    return [num(row[0]), num(row[1])];
  });
}
function candle(v: unknown, product: Product): Candle {
  if (!record(v)) throw new Error('Unexpected HTX candle');
  return {
    time: new Date(num(v.id) * 1000).toISOString(),
    open: num(v.open),
    high: num(v.high),
    low: num(v.low),
    close: num(v.close),
    baseVolume: num(v.amount),
    contracts: product === 'spot' ? null : num(v.vol),
    quoteTurnover:
      product === 'spot'
        ? num(v.vol)
        : v.trade_turnover === undefined
          ? null
          : num(v.trade_turnover),
    trades: num(v.count),
  };
}
function trades(v: unknown, product: Product): Trade[] {
  if (!Array.isArray(v)) throw new Error('Unexpected HTX trades');
  return v.map((t: unknown) => {
    if (!record(t)) throw new Error('Unexpected HTX trade');
    const id = t['trade-id'] ?? t.tradeId;
    return {
      time: num(t.ts),
      price: num(t.price),
      // Futures amount is the number of contracts; quantity is the base amount.
      amount: num(product === 'spot' ? t.amount : t.quantity),
      side: String(t.direction ?? ''),
      spotId: product === 'spot' && id !== undefined ? String(id) : null,
    };
  });
}

export class HtxMarketStream {
  private readonly spot = new SpotClient({}, { timeout: 10_000 });
  private readonly futures = new FuturesClient({}, { timeout: 10_000 });
  readonly ws = new WebsocketClient(
    {},
    { ...DefaultLogger, info: () => {}, error: () => {} },
  );
  private readonly markets = new Map<string, Market>();
  private readonly period: Period;
  private readonly recorder: ((entry: object) => void) | undefined;
  private closed = false;

  constructor(period: Period, recorder?: (entry: object) => void) {
    this.period = period;
    this.recorder = recorder;
    this.ws.on('message', (event: unknown) => {
      if (this.closed) return;
      try {
        for (const item of Array.isArray(event) ? event : [event]) {
          this.onMessage(item);
        }
      } catch (e) {
        console.error('Invalid HTX message:', err(e));
      }
    });
    this.ws.on('response', (event: unknown) => {
      if (this.closed) return;
      for (const item of Array.isArray(event) ? event : [event]) {
        if (
          record(item) &&
          (item.status === 'error' || item.errCode || item['err-code'])
        ) {
          console.error(
            'HTX subscription error:',
            item['err-msg'] ?? item.errMsg ?? item['err-code'] ?? item.errCode,
          );
          process.exitCode = 1;
        }
      }
    });
    this.ws.on('exception', (event: unknown) => {
      if (!this.closed) console.error('HTX WebSocket exception:', err(event));
    });
    const disconnect = ({ wsKey }: { wsKey: WsKey }) => {
      if (this.closed) return;
      for (const market of this.markets.values()) {
        if (market.key === wsKey) {
          market.book = null;
          market.summary = null;
          market.generation++;
          market.loading = false;
          market.historyLoaded = false;
        }
        if (
          market.product !== 'spot' &&
          wsKey === WS_KEY_MAP.derivativesIndex
        ) {
          market.references = {};
        }
      }
    };
    this.ws.on('reconnecting', disconnect);
    this.ws.on('close', disconnect);
    this.ws.on('reconnected', ({ wsKey }) => {
      if (this.closed) return;
      for (const market of this.markets.values()) {
        if (market.key === wsKey) void this.loadHistory(market, true);
      }
    });
  }

  private topics(m: Market): { channel: Channel; topic: string; key: WsKey }[] {
    const prefix = 'market.' + m.symbol + '.';
    const result: { channel: Channel; topic: string; key: WsKey }[] = [
      {
        channel: 'summary',
        topic: prefix + (m.product === 'spot' ? 'ticker' : 'detail'),
        key: m.key,
      },
      { channel: 'book', topic: prefix + 'depth.step0', key: m.key },
      { channel: 'trades', topic: prefix + 'trade.detail', key: m.key },
      {
        channel: 'candles',
        topic: prefix + 'kline.' + this.period,
        key: m.key,
      },
    ];
    if (m.product !== 'spot') {
      result.push(
        {
          channel: 'index',
          topic: prefix + 'index.' + this.period,
          key: WS_KEY_MAP.derivativesIndex,
        },
        {
          channel: 'mark',
          topic: prefix + 'mark_price.' + this.period,
          key: WS_KEY_MAP.derivativesIndex,
        },
      );
      if (m.product === 'usdt') {
        result.push({
          channel: 'premium',
          topic: prefix + 'premium_index.' + this.period,
          key: WS_KEY_MAP.derivativesIndex,
        });
      }
    }
    return result;
  }

  async add(input: string) {
    if (this.closed) throw new Error('The stream is closed');
    const parsed = parseMarket(input);
    if (this.markets.has(parsed.id)) return;
    if (this.markets.size >= 10)
      throw new Error('This service supports up to 10 markets');
    let contractSize: number | null = null;
    if (parsed.product === 'spot') {
      const r = await this.spot.getMarketSymbolsSettings({
        symbols: parsed.symbol,
      });
      const info = r.data?.find((item) => item.symbol === parsed.symbol);
      if (r.status !== 'ok' || !info)
        throw new Error('Unknown HTX market: ' + parsed.id);
      if (info.state !== 'online')
        throw new Error(parsed.id + ' is ' + info.state);
    } else {
      const r =
        parsed.product === 'usdt'
          ? await this.futures.getLinearSwapContractInfo({
              contract_code: parsed.symbol,
            })
          : await this.futures.getCoinMPerpContractInfo({
              contract_code: parsed.symbol,
            });
      const info = r.data?.find((item) => item.contract_code === parsed.symbol);
      if (r.status !== 'ok' || !info)
        throw new Error('Unknown HTX market: ' + parsed.id);
      contractSize = num(info.contract_size);
    }
    if (this.closed || this.markets.has(parsed.id)) return;
    const m: Market = {
      ...parsed,
      contractSize,
      summary: null,
      book: null,
      candles: new Map(),
      liveTrades: [],
      historyTrades: [],
      references: {},
      funding: null,
      generation: 0,
      loading: false,
      historyAt: 0,
      historyLoaded: false,
      error: null,
      updatedAt: 0,
    };
    this.markets.set(m.id, m);
    try {
      for (const t of this.topics(m)) this.ws.subscribe(t.topic, t.key);
    } catch (e) {
      this.remove(m.id);
      throw e;
    }
    void this.loadHistory(m, false);
  }

  remove(input: string) {
    const m = this.markets.get(parseMarket(input).id);
    if (!m) return;
    this.markets.delete(m.id);
    for (const t of this.topics(m)) this.ws.unsubscribe(t.topic, t.key);
  }

  private trim(m: Market) {
    const keys = [...m.candles.keys()].sort((a, b) => a - b);
    for (const k of keys.slice(0, Math.max(0, keys.length - 300))) {
      m.candles.delete(k);
    }
  }

  private async loadHistory(m: Market, recovered: boolean) {
    if (m.loading || this.closed) return;
    m.loading = true;
    const generation = ++m.generation;
    m.historyAt = Date.now();
    const before = new Map(m.candles);
    try {
      let rows: (SpotKline | FuturesKline)[];
      let recent: Trade[];
      if (m.product === 'spot') {
        const [k, t] = await Promise.all([
          this.spot.getKlines({
            symbol: m.symbol,
            period: this.period,
            size: 100,
          }),
          this.spot.getHistoryTrades({ symbol: m.symbol, size: 10 }),
        ]);
        if (k.status !== 'ok' || t.status !== 'ok')
          throw new Error('HTX Spot history request failed');
        rows = k.data;
        recent = t.data.flatMap((group) => trades(group.data, m.product));
      } else if (m.product === 'usdt') {
        const [k, t, f] = await Promise.all([
          this.futures.getLinearSwapKlines({
            contract_code: m.symbol,
            period: this.period,
            size: 100,
          }),
          this.futures.getLinearSwapLastTrade({ contract_code: m.symbol }),
          this.futures.getLinearSwapFundingRate({ contract_code: m.symbol }),
        ]);
        if (k.status !== 'ok' || t.status !== 'ok' || f.status !== 'ok') {
          throw new Error('HTX USDT swap history request failed');
        }
        rows = k.data;
        recent = trades(t.tick.data, m.product);
        if (
          !this.closed &&
          this.markets.get(m.id) === m &&
          generation === m.generation
        ) {
          m.funding = {
            rate: num(f.data.funding_rate),
            nextTime: f.data.funding_time
              ? new Date(num(f.data.funding_time)).toISOString()
              : null,
          };
        }
      } else {
        const [k, t, f] = await Promise.all([
          this.futures.getCoinMPerpKlines({
            contract_code: m.symbol,
            period: this.period,
            size: 100,
          }),
          this.futures.getCoinMPerpLastTrade({ contract_code: m.symbol }),
          this.futures.getCoinMPerpFundingRate({ contract_code: m.symbol }),
        ]);
        if (k.status !== 'ok' || t.status !== 'ok' || f.status !== 'ok') {
          throw new Error('HTX coin swap history request failed');
        }
        rows = k.data;
        recent = trades(t.tick.data, m.product);
        if (
          !this.closed &&
          this.markets.get(m.id) === m &&
          generation === m.generation
        ) {
          m.funding = {
            rate: num(f.data.funding_rate),
            nextTime: f.data.funding_time
              ? new Date(num(f.data.funding_time)).toISOString()
              : null,
          };
        }
      }
      if (
        this.closed ||
        this.markets.get(m.id) !== m ||
        generation !== m.generation
      )
        return;
      for (const row of rows) {
        const c = candle(row, m.product);
        const time = Date.parse(c.time);
        const current = m.candles.get(time);
        if (current === before.get(time)) m.candles.set(time, c);
      }
      this.trim(m);
      if (!m.historyLoaded || recovered || m.historyTrades.length === 0) {
        const firstLive = m.liveTrades[0]?.time ?? Infinity;
        const earlier = recent
          .sort((a, b) => a.time - b.time)
          .filter((t) => t.time < firstLive);
        if (recovered) {
          // Keep the trades already received and fill in later REST trades.
          const lastLive = m.liveTrades.at(-1)?.time ?? -Infinity;
          const recoveredTrades = recent
            .sort((a, b) => a.time - b.time)
            .filter((t) => t.time > lastLive);
          m.liveTrades = [...m.liveTrades, ...recoveredTrades].slice(-100);
        } else {
          m.historyTrades = earlier.slice(-100);
        }
      }
      m.historyLoaded = true;
      m.error = null;
    } catch (e) {
      if (generation !== m.generation || this.closed) return;
      m.error = err(e);
      console.error(m.id + ': history request failed:', m.error);
    } finally {
      if (generation === m.generation) m.loading = false;
    }
  }

  private onMessage(event: unknown) {
    if (!record(event) || typeof event.ch !== 'string' || !record(event.tick))
      return;
    const tick = event.tick;
    for (const m of this.markets.values()) {
      const subscription = this.topics(m).find(
        (t) => t.topic === event.ch && t.key === event.wsKey,
      );
      if (!subscription) continue;
      let data: unknown;
      switch (subscription.channel) {
        case 'summary':
          m.summary = {
            lastPrice: num(tick.close),
            open24h: num(tick.open),
            high24h: num(tick.high),
            low24h: num(tick.low),
            baseVolume24h: num(tick.amount),
          };
          data = m.summary;
          break;
        case 'book': {
          const bids = levels(tick.bids).sort((a, b) => b[0] - a[0]);
          const asks = levels(tick.asks).sort((a, b) => a[0] - b[0]);
          const version = num(
            m.product === 'spot' ? tick.version : tick.mrid ?? tick.version,
          );
          if (m.book && version < m.book.version) return;
          m.book = { version, bids, asks };
          data = m.book;
          break;
        }
        case 'trades': {
          const incoming = trades(tick.data, m.product).filter(
            (t) =>
              t.spotId === null ||
              ![...m.liveTrades, ...m.historyTrades].some(
                (existing) => existing.spotId === t.spotId,
              ),
          );
          m.liveTrades = [...m.liveTrades, ...incoming].slice(-100);
          data = incoming;
          break;
        }
        case 'candles': {
          const c = candle(tick, m.product);
          m.candles.set(Date.parse(c.time), c);
          this.trim(m);
          data = c;
          break;
        }
        case 'index':
        case 'mark':
        case 'premium':
          m.references[subscription.channel] = num(tick.close);
          data = { [subscription.channel]: m.references[subscription.channel] };
          break;
      }
      if (subscription.key === m.key) m.updatedAt = Date.now();
      this.recorder?.({
        time: new Date().toISOString(),
        market: m.id,
        channel: subscription.channel,
        data,
      });
      return;
    }
  }

  maintain() {
    const now = Date.now();
    for (const m of this.markets.values()) {
      if (
        !m.loading &&
        now - m.historyAt > (m.error || !m.historyLoaded ? 5000 : 60_000)
      ) {
        void this.loadHistory(m, false);
      }
    }
  }

  snapshot() {
    const now = Date.now();
    const markets = [...this.markets.values()].map((m) => {
      const bid = m.book?.bids[0];
      const ask = m.book?.asks[0];
      const bidSize = m.book?.bids.reduce((n, row) => n + row[1], 0) ?? 0;
      const askSize = m.book?.asks.reduce((n, row) => n + row[1], 0) ?? 0;
      const recent = [...m.historyTrades, ...m.liveTrades].slice(-100);
      return {
        market: m.id,
        product: m.product,
        symbol: m.symbol,
        contractSize: m.contractSize,
        lastMessageAgeMs: m.updatedAt ? now - m.updatedAt : null,
        summary: m.summary,
        orderBook: m.book
          ? {
              ...m.book,
              spread: bid && ask ? Number((ask[0] - bid[0]).toFixed(10)) : null,
              imbalance:
                bidSize + askSize > 0
                  ? Number(
                      ((bidSize - askSize) / (bidSize + askSize)).toFixed(4),
                    )
                  : null,
            }
          : null,
        references: m.references,
        funding: m.funding,
        historyLoaded: m.historyLoaded,
        error: m.error,
        candles: [...m.candles.entries()]
          .sort((a, b) => a[0] - b[0])
          .map((entry) => entry[1]),
        recentTrades: recent.slice(-20).map((t) => ({
          time: new Date(t.time).toISOString(),
          price: t.price,
          baseAmount: t.amount,
          side: t.side,
        })),
      };
    });
    const comparisons = markets.flatMap((future) => {
      if (future.product !== 'usdt' || !future.summary) return [];
      const spotId = 'spot:' + future.symbol.replace('-', '').toLowerCase();
      const spot = markets.find((m) => m.market === spotId);
      if (
        !spot?.summary ||
        spot.summary.lastPrice === 0 ||
        !spot.summary.lastPrice
      ) {
        return [];
      }
      const futurePrice = future.summary.lastPrice;
      if (futurePrice === undefined) return [];
      const difference = futurePrice - spot.summary.lastPrice;
      return [
        {
          spot: spot.market,
          futures: future.market,
          difference: Number(difference.toFixed(10)),
          basisPoints: Number(
            ((difference / spot.summary.lastPrice) * 10_000).toFixed(2),
          ),
        },
      ];
    });
    return {
      time: new Date(now).toISOString(),
      period: this.period,
      markets,
      comparisons,
    };
  }

  close() {
    this.closed = true;
    this.ws.closeAll();
  }
}

const dashboardLines = [
  '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  '<title>HTX live market data</title>',
  '<style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}td,th{padding:.6rem;border-bottom:1px solid #ddd;text-align:right}td:first-child,th:first-child{text-align:left}</style>',
  '</head><body><h1>HTX live market data</h1><p id="status">Connecting</p>',
  '<table><thead><tr><th>Market</th><th>Last price</th><th>Spread</th><th>Index</th><th>Mark</th><th>Funding</th><th>Candles</th></tr></thead><tbody id="rows"></tbody></table>',
  '<h2>Spot and USDT perpetual comparison</h2><ul id="comparisons"></ul>',
  '<script>',
  "const source=new EventSource('/events');",
  "source.onerror=()=>{document.getElementById('status').textContent='Connection lost; reconnecting';};",
  'source.onmessage=e=>{const data=JSON.parse(e.data);',
  "document.getElementById('status').textContent='Updated '+data.time;",
  "document.getElementById('rows').replaceChildren(...data.markets.map(m=>{const row=document.createElement('tr');",
  "for(const value of [m.market,m.summary?.lastPrice,m.orderBook?.spread,m.references.index,m.references.mark,m.funding?.rate]){const cell=document.createElement('td');cell.textContent=value??'waiting';row.append(cell);}",
  "const cell=document.createElement('td');const link=document.createElement('a');link.href='/api/candles.csv?market='+encodeURIComponent(m.market);link.textContent='CSV';cell.append(link);row.append(cell);return row;}));",
  "document.getElementById('comparisons').replaceChildren(...data.comparisons.map(c=>{const li=document.createElement('li');li.textContent=c.futures+' compared with '+c.spot+': '+c.difference+' ('+c.basisPoints+' basis points)';return li;}));};",
  '</script></body></html>',
];

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      period: { type: 'string', default: '1min' },
      port: { type: 'string', default: '8792' },
      duration: { type: 'string' },
      save: { type: 'string' },
      record: { type: 'string' },
    },
  });
  const period = periods.find((p) => p === values.period);
  if (!period) throw new Error('--period must be one of ' + periods.join(', '));
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('--port must be an integer from 1 to 65535');
  }
  const duration =
    values.duration === undefined ? null : Number(values.duration);
  if (
    duration !== null &&
    (!Number.isInteger(duration) || duration < 1 || duration > 86400)
  ) {
    throw new Error('--duration must be an integer from 1 to 86400');
  }

  const recordPath = values.record;
  if (recordPath) await writeFile(recordPath, '', { flag: 'wx', mode: 0o600 });
  let pending: string[] = [];
  let writes = Promise.resolve();
  let recordingFailed = false;
  const stream = new HtxMarketStream(
    period,
    recordPath
      ? (entry) => {
          if (recordingFailed) return;
          if (pending.length >= 50_000) {
            recordingFailed = true;
            process.exitCode = 1;
            console.error('Recording stopped because the write queue is full');
            return;
          }
          pending.push(JSON.stringify(entry) + '\n');
        }
      : undefined,
  );
  function flush() {
    if (recordPath && pending.length) {
      const chunk = pending.join('');
      pending = [];
      writes = writes
        .then(() => appendFile(recordPath, chunk))
        .catch((e: unknown) => {
          recordingFailed = true;
          process.exitCode = 1;
          console.error('Could not record market data:', err(e));
        });
    }
    return writes;
  }

  const clients = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405).end();
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1:' + port);
    if (url.pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(dashboardLines.join('\n'));
      return;
    }
    const data = stream.snapshot();
    if (url.pathname === '/api/markets') {
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      response.end(JSON.stringify(data));
    } else if (url.pathname === '/events') {
      if (clients.size >= 50) {
        response.writeHead(503).end();
        return;
      }
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      response.write('data: ' + JSON.stringify(data) + '\n\n');
      clients.add(response);
      response.on('close', () => clients.delete(response));
    } else if (url.pathname === '/health') {
      const ready =
        data.markets.length > 0 &&
        data.markets.every(
          (m) =>
            m.orderBook !== null &&
            m.summary !== null &&
            m.historyLoaded &&
            !m.error,
        );
      response.writeHead(ready ? 200 : 503, {
        'Content-Type': 'application/json',
      });
      response.end(JSON.stringify({ ready }));
    } else if (url.pathname === '/api/candles.csv') {
      const m = data.markets.find(
        (item) => item.market === url.searchParams.get('market'),
      );
      if (!m) {
        response.writeHead(404).end('Unknown market');
        return;
      }
      const rows = m.candles.map((c) =>
        [
          m.market,
          c.time,
          c.open,
          c.high,
          c.low,
          c.close,
          c.baseVolume,
          c.contracts,
          c.quoteTurnover,
          c.trades,
        ]
          .map((v) => String(v ?? ''))
          .join(','),
      );
      response.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="htx-candles.csv"',
        'Cache-Control': 'no-store',
      });
      response.end(
        'market,start_time,open,high,low,close,base_volume,contracts,quote_turnover,trades\n' +
          rows.join('\n') +
          '\n',
      );
    } else {
      response.writeHead(404).end();
    }
  });

  const input = createInterface({ input: process.stdin });
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let deadline: NodeJS.Timeout | undefined;
  let ticks = 0;

  async function stop(code = 0) {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearTimeout(deadline);
    input.close();
    process.stdin.pause();
    const final = stream.snapshot();
    stream.close();
    server.close();
    server.closeAllConnections();
    let exitCode = code || Number(process.exitCode ?? 0);
    try {
      await flush();
      if (values.save) {
        await writeFile(values.save, JSON.stringify(final, null, 2) + '\n', {
          mode: 0o600,
        });
      }
    } catch (e) {
      console.error('Could not save snapshot:', err(e));
      exitCode = 1;
    }
    process.exit(exitCode || Number(process.exitCode ?? 0));
  }
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
  server.on('error', (e) => {
    console.error(err(e));
    void stop(1);
  });

  let operations = Promise.resolve();
  input.on('line', (line) => {
    const [command, market] = line.trim().split(/\s+/);
    operations = operations
      .then(async () => {
        if (stopped) return;
        if (command === 'add' && market) await stream.add(market);
        else if (command === 'remove' && market) stream.remove(market);
        else if (command === 'quit') await stop();
        else if (line.trim())
          console.error('Use: add <market>, remove <market> or quit');
      })
      .catch((e: unknown) => console.error(err(e)));
  });

  try {
    const initial = positionals.length
      ? positionals
      : ['spot:btcusdt', 'usdt:BTC-USDT', 'coin:BTC-USD'];
    for (const market of initial) await stream.add(market);
    if (stopped) return;
    server.listen(port, '127.0.0.1', () => {
      console.error('HTX market data: http://127.0.0.1:' + port + '/');
    });
    timer = setInterval(() => {
      ticks++;
      stream.maintain();
      void flush();
      const data = stream.snapshot();
      if (clients.size) {
        const payload = 'data: ' + JSON.stringify(data) + '\n\n';
        for (const client of clients) {
          if (client.writableLength > 1_000_000) client.destroy();
          else client.write(payload);
        }
      }
      if (ticks % 5 === 0) {
        console.table(
          data.markets.map((m) => ({
            market: m.market,
            last: m.summary?.lastPrice ?? null,
            spread: m.orderBook?.spread ?? null,
            candles: m.candles.length,
            historyLoaded: m.historyLoaded,
          })),
        );
      }
    }, 1000);
    if (duration !== null)
      deadline = setTimeout(() => void stop(), duration * 1000);
  } catch (e) {
    console.error(err(e));
    await stop(1);
  }
}

void main().catch((e: unknown) => {
  console.error(err(e));
  process.exitCode = 1;
});
