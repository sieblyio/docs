import { createWriteStream } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import {
  DefaultLogger,
  RestClient,
  WebsocketClient,
  type BboEvent,
  type Candle,
  type FastAssetCtxsEvent,
  type OrderBookResponse,
  type PerpAssetContext,
  type ResolvedAsset,
  type SpotAssetContext,
  type Trade,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';

const INTERVALS = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
} as const;
type Interval = keyof typeof INTERVALS;

const { values } = parseArgs({
  options: {
    markets: { type: 'string', default: 'BTC,ETH,HYPE/USDC' },
    interval: { type: 'string', default: '1m' },
    port: { type: 'string', default: '8787' },
    seconds: { type: 'string', default: '0' },
    record: { type: 'string' },
    testnet: { type: 'boolean', default: false },
  },
});

interface Market {
  name: string;
  coin: string;
  kind: ResolvedAsset['kind'];
  topics: WebsocketSubscription[];
  book: OrderBookResponse | null;
  quote: BboEvent | null;
  context: PerpAssetContext | SpotAssetContext | null;
  trades: Trade[];
  seenTrades: Set<string>;
  candles: Map<number, Candle>;
  streamedCandles: Map<number, number>;
  lastUpdate: number | null;
  buyVolume: number;
  sellVolume: number;
}

function integer(name: string, value: string, min: number, max: number) {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`--${name} must be an integer from ${min} to ${max}.`);
  }
  return n;
}

async function main() {
  const interval = values.interval as Interval;
  if (!Object.hasOwn(INTERVALS, interval)) {
    throw new Error(
      '--interval must be one of ' + Object.keys(INTERVALS).join(', '),
    );
  }
  const port = integer('port', values.port!, 0, 65535);
  const seconds = integer('seconds', values.seconds!, 0, 604800);
  const testnet = values.testnet || process.env.HYPERLIQUID_TESTNET === 'true';
  const rest = new RestClient({ testnet }, { timeout: 10_000 });
  const ws = new WebsocketClient({ testnet }, { ...DefaultLogger, info() {} });
  const markets = new Map<string, Market>();
  const prices: FastAssetCtxsEvent = {};
  const listeners = new Set<ServerResponse>();
  const counts: Record<string, number> = {};
  let stopped = false;
  let reconnecting = false;
  let reconnects = 0;
  let lastMessage: number | null = null;
  let marketVersion = 0;
  let pending = false;
  const recorder = values.record
    ? createWriteStream(values.record, { flags: 'a', mode: 0o600 })
    : null;
  recorder?.on('error', (error) => {
    console.error('Recording failed:', error.message);
    process.exitCode = 1;
    void stop();
  });

  function summary(m: Market) {
    const price = prices[m.coin];
    const bid = m.quote?.bbo[0] ?? null;
    const ask = m.quote?.bbo[1] ?? null;
    return {
      name: m.name,
      coin: m.coin,
      kind: m.kind,
      markPrice: price?.markPx ?? m.context?.markPx ?? null,
      midPrice:
        price && 'midPx' in price ? price.midPx : m.context?.midPx ?? null,
      bestBid: bid?.px ?? null,
      bestAsk: ask?.px ?? null,
      funding: m.context && 'funding' in m.context ? m.context.funding : null,
      openInterest:
        m.context && 'openInterest' in m.context
          ? m.context.openInterest
          : null,
      candles: m.candles.size,
      recentTrades: m.trades.length,
      recordedBuyVolume: m.buyVolume,
      recordedSellVolume: m.sellVolume,
      lastUpdate: m.lastUpdate ? new Date(m.lastUpdate).toISOString() : null,
      stale:
        reconnecting ||
        m.lastUpdate === null ||
        Date.now() - m.lastUpdate > 30_000,
    };
  }

  function health() {
    return {
      network: testnet ? 'testnet' : 'mainnet',
      connected: ws.isConnected(),
      reconnecting,
      reconnects,
      subscriptions: ws.getActiveTopics().length,
      lastMessage: lastMessage ? new Date(lastMessage).toISOString() : null,
      messages: counts,
    };
  }

  function json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(body));
  }

  const server = createServer((req, res) => {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'Use GET.' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/health') return json(res, 200, health());
    if (url.pathname === '/' || url.pathname === '/markets') {
      return json(res, 200, {
        ...health(),
        markets: [...markets.values()].map(summary),
      });
    }
    if (url.pathname === '/prices') {
      const coins = url.searchParams.get('coins');
      if (!coins) return json(res, 200, prices);
      return json(
        res,
        200,
        Object.fromEntries(
          coins.split(',').map((coin) => {
            const m = findMarket(coin);
            return [coin, prices[m?.coin ?? coin] ?? null];
          }),
        ),
      );
    }
    if (url.pathname === '/market') {
      const m = findMarket(url.searchParams.get('coin') ?? '');
      if (!m) return json(res, 404, { error: 'Market is not subscribed.' });
      return json(res, 200, {
        ...summary(m),
        orderBook: m.book,
        context: m.context,
        tradeHistory: m.trades,
        candleHistory: [...m.candles.values()].sort((a, b) => a.t - b.t),
      });
    }
    if (url.pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(
        'event: snapshot\ndata: ' +
          JSON.stringify({
            ...health(),
            markets: [...markets.values()].map(summary),
          }) +
          '\n\n',
      );
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
      return;
    }
    json(res, 404, { error: 'Not found.' });
  });

  function findMarket(name: string) {
    return (
      markets.get(name) ??
      [...markets.values()].find(
        (m) => m.name.toLowerCase() === name.toLowerCase(),
      )
    );
  }

  function broadcast(event: string, data: unknown) {
    const payload =
      'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
    for (const client of listeners) {
      // Disconnect slow consumers; EventSource reconnects and receives a snapshot.
      if (client.writableLength > 1_000_000) {
        listeners.delete(client);
        client.destroy();
      } else {
        client.write(payload);
      }
    }
  }

  function record(channel: string, data: unknown) {
    if (!recorder || recorder.destroyed) return;
    if (recorder.writableLength > 10_000_000) {
      console.error('Recording cannot keep up with the stream.');
      process.exitCode = 1;
      void stop();
      return;
    }
    recorder.write(
      JSON.stringify({ receivedAt: Date.now(), channel, data }) + '\n',
    );
  }

  function mergeCandle(m: Market, candle: Candle, live: boolean) {
    if (candle.i !== interval) return;
    if (live) {
      m.streamedCandles.set(candle.t, ++marketVersion);
    }
    m.candles.set(candle.t, candle);
    while (m.candles.size > 200) {
      const oldest = Math.min(...m.candles.keys());
      m.candles.delete(oldest);
      m.streamedCandles.delete(oldest);
    }
  }

  async function loadCandles(m: Market) {
    const started = marketVersion;
    const endTime = Date.now();
    const history = await rest.getCandles({
      coin: m.coin,
      interval,
      startTime: endTime - 100 * INTERVALS[interval],
      endTime,
    });
    if (stopped || markets.get(m.coin) !== m) return;
    for (const candle of history) {
      if ((m.streamedCandles.get(candle.t) ?? 0) > started) continue;
      mergeCandle(m, candle, false);
    }
  }

  async function subscribe(input: string) {
    const name = input.trim();
    if (!name) throw new Error('Market name is empty.');
    const asset = await ws.resolveAsset(
      /^\d+$/.test(name) ? Number(name) : name,
    );
    if (stopped) return;
    if (markets.has(asset.canonicalName)) return;
    if (markets.size >= 20)
      throw new Error('This service supports up to 20 markets.');
    const coin = asset.canonicalName;
    const topics: WebsocketSubscription[] = [
      { type: 'bbo', coin },
      { type: 'l2Book', coin },
      { type: 'trades', coin },
      { type: 'candle', coin, interval },
      { type: 'activeAssetCtx', coin },
    ];
    const m: Market = {
      name,
      coin,
      kind: asset.kind,
      topics,
      book: null,
      quote: null,
      context: null,
      trades: [],
      seenTrades: new Set(),
      candles: new Map(),
      streamedCandles: new Map(),
      lastUpdate: null,
      buyVolume: 0,
      sellVolume: 0,
    };
    markets.set(coin, m);
    marketVersion++;
    try {
      await ws.subscribe(topics);
      await loadCandles(m);
    } catch (error) {
      if (stopped) return;
      markets.delete(coin);
      await ws.unsubscribe(topics);
      throw error;
    }
    console.log('Subscribed:', name, '=', coin);
    pending = true;
  }

  async function unsubscribe(name: string) {
    const m = findMarket(name.trim());
    if (!m) throw new Error('Market is not subscribed: ' + name);
    await ws.unsubscribe(m.topics);
    markets.delete(m.coin);
    console.log('Unsubscribed:', m.name);
    pending = true;
  }

  let queue = Promise.resolve();
  function enqueue(task: () => Promise<void>) {
    const next = queue.then(() => (stopped ? undefined : task()));
    queue = next.catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
    });
    return next;
  }

  ws.on('message', (event) => {
    if (stopped) return;
    lastMessage = Date.now();
    counts[event.channel] = (counts[event.channel] ?? 0) + 1;
    if (event.channel === 'fastAssetCtxs') {
      for (const [coin, update] of Object.entries(event.data)) {
        prices[coin] = { ...prices[coin], ...update };
      }
      record(event.channel, event.data);
      pending = true;
      return;
    }
    let coin: string;
    switch (event.channel) {
      case 'bbo':
      case 'l2Book':
      case 'activeAssetCtx':
      case 'activeSpotAssetCtx':
        coin = event.data.coin;
        break;
      case 'candle':
        coin = event.data.s;
        break;
      case 'trades': {
        for (const trade of event.data) {
          const m = markets.get(trade.coin);
          if (!m) continue;
          const key = trade.time + ':' + trade.tid;
          if (m.seenTrades.has(key)) continue;
          m.seenTrades.add(key);
          if (m.seenTrades.size > 5000) {
            const first = m.seenTrades.values().next().value;
            if (first !== undefined) m.seenTrades.delete(first);
          }
          m.trades.push(trade);
          if (m.trades.length > 100) m.trades.shift();
          if (trade.side === 'B') m.buyVolume += Number(trade.sz);
          else m.sellVolume += Number(trade.sz);
          m.lastUpdate = lastMessage;
          record('trade', trade);
        }
        pending = true;
        return;
      }
      default:
        return;
    }
    const m = markets.get(coin);
    if (!m) return;
    switch (event.channel) {
      case 'bbo':
        if (!m.quote || event.data.time >= m.quote.time) m.quote = event.data;
        break;
      case 'l2Book':
        if (!m.book || event.data.time >= m.book.time) m.book = event.data;
        break;
      case 'activeAssetCtx':
      case 'activeSpotAssetCtx':
        m.context = event.data.ctx;
        break;
      case 'candle':
        mergeCandle(m, event.data, true);
        break;
    }
    m.lastUpdate = lastMessage;
    record(event.channel, event.data);
    pending = true;
  });

  ws.on('exception', (error) => console.error('WebSocket exception:', error));
  ws.on('reconnecting', () => {
    if (stopped) return;
    reconnecting = true;
    for (const coin of Object.keys(prices)) delete prices[coin];
    console.log('Connection lost; reconnecting.');
    broadcast('status', health());
  });
  ws.on('reconnected', () => {
    if (stopped) return;
    reconnecting = false;
    reconnects++;
    void enqueue(async () => {
      for (const m of markets.values()) {
        await loadCandles(m).catch((error) => {
          console.error('Could not reload candles for', m.name, String(error));
        });
      }
      pending = true;
    });
    broadcast('status', health());
  });

  const updates = setInterval(() => {
    if (!pending || stopped) return;
    pending = false;
    broadcast('markets', [...markets.values()].map(summary));
  }, 1000);
  const heartbeat = setInterval(() => broadcast('status', health()), 15_000);
  const input = process.stdin.isTTY
    ? createInterface({ input: process.stdin })
    : null;
  input?.on('line', (line) => {
    const [command, ...args] = line.trim().split(/\s+/);
    const name = args.join(' ');
    void enqueue(async () => {
      if (command === 'add' && name) await subscribe(name);
      else if (command === 'remove' && name) await unsubscribe(name);
      else if (command === 'list')
        console.table([...markets.values()].map(summary));
      else if (command === 'quit') await stop();
      else if (command)
        console.log('Commands: add <market>, remove <market>, list, quit');
    }).catch(() => {});
  });

  let timer: NodeJS.Timeout | undefined;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const onSignal = () => {
    void stop();
  };

  async function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(updates);
    clearInterval(heartbeat);
    if (timer) clearTimeout(timer);
    input?.close();
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    ws.closeAll();
    for (const client of listeners) client.end();
    listeners.clear();
    server.close();
    server.closeAllConnections();
    console.table(
      [...markets.values()].map((m) => {
        const v = summary(m);
        return {
          market: v.name,
          markPrice: v.markPrice,
          bestBid: v.bestBid,
          bestAsk: v.bestAsk,
          candles: v.candles,
          trades: v.recentTrades,
        };
      }),
    );
    console.log(JSON.stringify(health()));
    if (recorder && !recorder.destroyed) {
      await new Promise<void>((resolve) => recorder.end(resolve));
    }
    finish();
  }

  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const names = values
      .markets!.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!names.length) throw new Error('Provide at least one market.');
    if (names.length > 20)
      throw new Error('This service supports up to 20 markets.');
    await ws.subscribe({ type: 'fastAssetCtxs' });
    for (const name of names) {
      if (stopped) break;
      await enqueue(() => subscribe(name));
    }
    if (!stopped) {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      const address = server.address();
      if (address && typeof address !== 'string') {
        console.log('Listening on http://127.0.0.1:' + address.port);
      }
      if (input)
        console.log('Commands: add <market>, remove <market>, list, quit');
      if (seconds) timer = setTimeout(onSignal, seconds * 1000);
      await finished;
    }
  } finally {
    await stop();
    await finished;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
