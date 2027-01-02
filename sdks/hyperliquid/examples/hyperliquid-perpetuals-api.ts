import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import {
  RestClient,
  WebsocketClient,
  type GetCandlesRequest,
  type OrderBookResponse,
  type SubmitLimitOrderRequest,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';

const usage = [
  'Usage: node hyperliquid-perpetuals-api.mts <command> [options]',
  'Commands: markets, snapshot, funding, candles, account, stream, serve, order, cancel',
  'Options: --coin BTC --dex main --search TEXT --sort volume|interest|change|funding',
  '         --limit 20 --include-delisted --interval 1h --hours 24',
  '         --format json|csv --out FILE --testnet --seconds 60 --port 8787',
  '         --side buy|sell --price PRICE --size SIZE --reduce-only --order-id ID --send',
].join('\n');

type Value = string | number | boolean | null;
type Row = Record<string, Value>;

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error('Missing ' + name + '.');
  return value;
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}

function num(value: string | null | undefined): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function cleanDecimal(value: string): string {
  return value.includes('.')
    ? value.replace(/0+$/, '').replace(/\.$/, '')
    : value;
}

function csv(rows: Row[]): string {
  if (!rows.length) return '';
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (v: Value | undefined): string => {
    if (v === null || v === undefined) return '';
    let text = String(v);
    if (typeof v === 'string' && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return (
    [
      columns.map(cell).join(','),
      ...rows.map((r) => columns.map((c) => cell(r[c])).join(',')),
    ].join('\n') + '\n'
  );
}

interface PerpetualMarket {
  coin: string;
  dex: string;
  assetId: number;
  sizeDecimals: number;
  maxLeverage: number;
  marginTableId: number;
  isolatedOnly: boolean;
  delisted: boolean;
}

function bookView(book: OrderBookResponse, depth = 10) {
  const [bids, asks] = book.levels;
  const bid = bids[0] ? Number(bids[0].px) : null;
  const ask = asks[0] ? Number(asks[0].px) : null;
  const levels = (entries: OrderBookResponse['levels'][number]) => {
    let cumulativeSize = 0;
    let cumulativeValue = 0;
    return entries.slice(0, depth).map((level) => {
      const price = Number(level.px);
      const size = Number(level.sz);
      cumulativeSize += size;
      cumulativeValue += price * size;
      return { price, size, orders: level.n, cumulativeSize, cumulativeValue };
    });
  };
  return {
    coin: book.coin,
    time: new Date(book.time).toISOString(),
    bestBid: bid,
    bestAsk: ask,
    spread: bid !== null && ask !== null ? ask - bid : null,
    spreadBasisPoints:
      bid !== null && ask !== null && bid + ask > 0
        ? ((ask - bid) / ((ask + bid) / 2)) * 10_000
        : null,
    bids: levels(bids),
    asks: levels(asks),
  };
}

export class HyperliquidPerpetuals {
  readonly client: RestClient;
  constructor(client: RestClient) {
    this.client = client;
  }

  async dexes() {
    const dexes = await this.client.getPerpDexs();
    return dexes.map((dex, index) => ({
      index,
      name: dex?.name ?? '',
      fullName: dex?.fullName ?? 'Hyperliquid',
    }));
  }

  async marketData(selectedDex: string) {
    const dexes = await this.dexes();
    const chosen =
      selectedDex === '*'
        ? dexes
        : dexes.filter(
            (d) =>
              d.name.toLowerCase() ===
              (selectedDex === 'main' ? '' : selectedDex.toLowerCase()),
          );
    if (!chosen.length)
      throw new Error('Unknown perpetual DEX: ' + selectedDex + '.');
    const spot = await this.client.getSpotMetadata();
    const tokens = new Map(spot.tokens.map((t) => [t.index, t.name]));
    const result = [];
    for (const dex of chosen) {
      const [meta, contexts] = await this.client.getPerpAssetContexts(
        dex.name ? { dex: dex.name } : undefined,
      );
      if (meta.universe.length !== contexts.length) {
        throw new Error(
          'Metadata and asset contexts do not match for ' + dex.fullName + '.',
        );
      }
      for (const [index, asset] of meta.universe.entries()) {
        const context = contexts[index];
        if (!context)
          throw new Error('Missing context for ' + asset.name + '.');
        const market: PerpetualMarket = {
          coin: asset.name,
          dex: dex.name,
          assetId:
            dex.index === 0 ? index : 100_000 + dex.index * 10_000 + index,
          sizeDecimals: asset.szDecimals,
          maxLeverage: asset.maxLeverage,
          marginTableId: asset.marginTableId,
          isolatedOnly:
            asset.marginMode === 'noCross' ||
            asset.marginMode === 'strictIsolated' ||
            asset.onlyIsolated === true,
          delisted: asset.isDelisted === true,
        };
        const mark = asset.isDelisted ? null : num(context.markPx);
        const oracle = asset.isDelisted ? null : num(context.oraclePx);
        const previous = num(context.prevDayPx);
        const interest = asset.isDelisted ? null : num(context.openInterest);
        const funding = asset.isDelisted ? null : num(context.funding);
        const row = {
          ...market,
          collateral:
            tokens.get(meta.collateralToken) ?? String(meta.collateralToken),
          markPrice: mark,
          midPrice: num(context.midPx),
          oraclePrice: oracle,
          basisPercent:
            mark !== null && oracle ? ((mark - oracle) / oracle) * 100 : null,
          change24hPercent:
            mark !== null && previous
              ? ((mark - previous) / previous) * 100
              : null,
          fundingRate: funding,
          annualisedFundingPercent:
            funding === null ? null : funding * 24 * 365 * 100,
          openInterest: interest,
          openInterestValue:
            interest !== null && mark !== null ? interest * mark : null,
          dailyVolume: num(context.dayNtlVlm),
        };
        result.push({ market, row, context, meta });
      }
    }
    return result;
  }

  async resolve(input: string, selectedDex: string) {
    const data = await this.marketData(
      selectedDex === 'main' && input.includes(':') ? '*' : selectedDex,
    );
    const exact = data.find((d) => d.market.coin === input);
    const matches = exact
      ? [exact]
      : data.filter((d) => d.market.coin.toLowerCase() === input.toLowerCase());
    const found = matches[0];
    if (!found || matches.length !== 1) {
      throw new Error(
        'Unknown or ambiguous perpetual market: ' +
          input +
          '. Use the coin name from markets.',
      );
    }
    return found;
  }

  async funding(coin: string, hours: number): Promise<Row[]> {
    const endTime = Date.now();
    let startTime = endTime - hours * 3_600_000;
    const entries = new Map<
      number,
      Awaited<ReturnType<RestClient['getFundingHistory']>>[number]
    >();
    for (let page = 0; page < 100; page++) {
      const data = await this.client.getFundingHistory({
        coin,
        startTime,
        endTime,
      });
      let latest = startTime;
      for (const item of data) {
        if (item.time >= startTime && item.time <= endTime) {
          entries.set(item.time, item);
          latest = Math.max(latest, item.time);
        }
      }
      if (data.length < 500) break;
      if (latest <= startTime)
        throw new Error('Funding pagination did not advance.');
      startTime = latest + 1;
      if (page === 99)
        throw new Error('Too many funding pages. Reduce --hours.');
    }
    let cumulative = 0;
    return [...entries.values()]
      .sort((a, b) => a.time - b.time)
      .map((item) => {
        cumulative += Number(item.fundingRate);
        return {
          coin,
          time: new Date(item.time).toISOString(),
          fundingRate: Number(item.fundingRate),
          premium: Number(item.premium),
          cumulativeFundingRate: cumulative,
        };
      });
  }

  async candles(
    coin: string,
    interval: GetCandlesRequest['interval'],
    hours: number,
  ): Promise<Row[]> {
    const endTime = Date.now();
    const data = await this.client.getCandles({
      coin,
      interval,
      startTime: endTime - hours * 3_600_000,
      endTime,
    });
    return [...new Map(data.map((c) => [c.t, c])).values()]
      .sort((a, b) => a.t - b.t)
      .map((c) => ({
        coin,
        time: new Date(c.t).toISOString(),
        open: Number(c.o),
        high: Number(c.h),
        low: Number(c.l),
        close: Number(c.c),
        volume: Number(c.v),
        trades: c.n,
        closed: c.T < endTime,
      }));
  }

  async snapshot(input: string, dex: string) {
    const { market, row, meta, context } = await this.resolve(input, dex);
    const [book, trades, predicted] = await Promise.all([
      this.client.getOrderBook({ coin: market.coin }),
      this.client.getRecentTrades({ coin: market.coin }),
      market.dex ? Promise.resolve([]) : this.client.getPredictedFundingRates(),
    ]);
    const margin =
      meta.marginTables.find(([id]) => id === market.marginTableId)?.[1] ??
      null;
    return {
      ...row,
      premium: num(context.premium),
      marginTiers: margin?.marginTiers ?? null,
      orderBook: bookView(book),
      recentTrades: trades
        .slice()
        .sort((a, b) => b.time - a.time)
        .slice(0, 10)
        .map((t) => ({
          time: new Date(t.time).toISOString(),
          side: t.side === 'B' ? 'buy' : 'sell',
          price: t.px,
          size: t.sz,
          tradeId: t.tid,
        })),
      predictedFunding: (
        predicted.find(([coin]) => coin === market.coin)?.[1] ?? []
      ).map(([venue, quote]) => ({
        venue,
        fundingRate: quote ? num(quote.fundingRate) : null,
        intervalHours: quote?.fundingIntervalHours ?? null,
        hourlyRate:
          quote?.fundingIntervalHours && quote.fundingIntervalHours > 0
            ? Number(quote.fundingRate) / quote.fundingIntervalHours
            : null,
      })),
    };
  }

  async account(user: string, selectedDex: string) {
    const dexes = (await this.dexes()).filter(
      (d) =>
        selectedDex === '*' ||
        d.name.toLowerCase() ===
          (selectedDex === 'main' ? '' : selectedDex.toLowerCase()),
    );
    if (!dexes.length)
      throw new Error('Unknown perpetual DEX: ' + selectedDex + '.');
    const result = [];
    for (const dex of dexes) {
      const params = dex.name ? { user, dex: dex.name } : { user };
      const [state, orders] = await Promise.all([
        this.client.getPerpAccountSummary(params),
        this.client.getFrontendOpenOrders(params),
      ]);
      result.push({
        dex: dex.name || 'main',
        time: new Date(state.time).toISOString(),
        accountValue: state.marginSummary.accountValue,
        marginUsed: state.marginSummary.totalMarginUsed,
        positionValue: state.marginSummary.totalNtlPos,
        withdrawable: state.withdrawable,
        crossMaintenanceMargin: state.crossMaintenanceMarginUsed,
        positions: state.assetPositions.map(({ position: p }) => ({
          coin: p.coin,
          side: Number(p.szi) < 0 ? 'short' : 'long',
          size: Math.abs(Number(p.szi)),
          entryPrice: num(p.entryPx),
          liquidationPrice: num(p.liquidationPx),
          positionValue: Number(p.positionValue),
          unrealisedPnl: Number(p.unrealizedPnl),
          marginUsed: Number(p.marginUsed),
          leverage: p.leverage.value,
          marginMode: p.leverage.type,
          fundingSinceOpen: Number(p.cumFunding.sinceOpen),
        })),
        openOrders: orders.map((o) => ({
          coin: o.coin,
          orderId: o.oid,
          side: o.side === 'B' ? 'buy' : 'sell',
          price: o.limitPx,
          remainingSize: o.sz,
          type: o.orderType,
          reduceOnly: o.reduceOnly,
        })),
      });
    }
    return { user, accounts: result };
  }

  async prepareOrder(
    market: PerpetualMarket,
    side: string,
    priceText: string,
    sizeText: string,
    reduceOnly: boolean,
  ): Promise<SubmitLimitOrderRequest> {
    if (market.delisted) throw new Error(market.coin + ' is delisted.');
    if (side !== 'buy' && side !== 'sell')
      throw new Error('--side must be buy or sell.');
    const decimal = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
    if (!decimal.test(priceText) || !decimal.test(sizeText)) {
      throw new Error('--price and --size must be positive decimal numbers.');
    }
    const price = Number(priceText);
    const size = Number(sizeText);
    const sizeScale = 10 ** market.sizeDecimals;
    const roundedSize = Number(
      (Math.floor(size * sizeScale + 1e-8) / sizeScale).toFixed(
        market.sizeDecimals,
      ),
    );
    if (
      !(price > 0) ||
      !Number.isFinite(price) ||
      !(roundedSize > 0) ||
      !Number.isSafeInteger(Math.floor(size * sizeScale))
    ) {
      throw new Error(
        'Price and rounded size must be positive finite numbers within range.',
      );
    }
    // Perpetual prices allow five significant figures and up to 6 - szDecimals decimals.
    const magnitude = Math.floor(Math.log10(price));
    const decimals = Math.max(
      0,
      Math.min(Math.max(0, 6 - market.sizeDecimals), 4 - magnitude),
    );
    const scale = 10 ** decimals;
    const raw = price * scale;
    const rounded =
      side === 'buy' ? Math.floor(raw + 1e-8) : Math.ceil(raw - 1e-8);
    let roundedPrice = Number((rounded / scale).toFixed(decimals));
    if (Number.isInteger(price)) roundedPrice = price;
    if (!(roundedPrice > 0))
      throw new Error('Price is too small for this market.');
    const asset = await this.client.resolveAsset(market.coin);
    if (
      (asset.kind !== 'perp' && asset.kind !== 'hip3') ||
      asset.assetId !== market.assetId
    ) {
      throw new Error(
        'Could not resolve ' +
          market.coin +
          ' as the expected perpetual market.',
      );
    }
    return {
      symbol: asset.canonicalName,
      side,
      price: cleanDecimal(roundedPrice.toFixed(decimals)),
      size: cleanDecimal(roundedSize.toFixed(market.sizeDecimals)),
      postOnly: true,
      reduceOnly,
      clientOrderId: '0x' + randomUUID().replaceAll('-', ''),
    };
  }
}

const intervals = [
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '8h',
  '12h',
  '1d',
  '3d',
  '1w',
  '1M',
] as const satisfies readonly GetCandlesRequest['interval'][];
function isInterval(value: string): value is (typeof intervals)[number] {
  return intervals.some((i) => i === value);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      coin: { type: 'string', default: 'BTC' },
      dex: { type: 'string', default: 'main' },
      search: { type: 'string' },
      sort: { type: 'string', default: 'volume' },
      limit: { type: 'string', default: '20' },
      'include-delisted': { type: 'boolean', default: false },
      interval: { type: 'string', default: '1h' },
      hours: { type: 'string', default: '24' },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      testnet: { type: 'boolean', default: false },
      seconds: { type: 'string', default: '60' },
      port: { type: 'string', default: '8787' },
      side: { type: 'string' },
      price: { type: 'string' },
      size: { type: 'string' },
      'reduce-only': { type: 'boolean', default: false },
      'order-id': { type: 'string' },
      send: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 1) throw new Error(usage);
  const commands = [
    'markets',
    'snapshot',
    'funding',
    'candles',
    'account',
    'stream',
    'serve',
    'order',
    'cancel',
  ];
  if (!commands.includes(command)) throw new Error(usage);
  const tabular = ['markets', 'funding', 'candles'];
  if (values.format !== 'json' && values.format !== 'csv')
    throw new Error('--format must be json or csv.');
  if (values.format === 'csv' && !tabular.includes(command)) {
    throw new Error('CSV is available for markets, funding and candles.');
  }
  if (values.send && command !== 'order' && command !== 'cancel') {
    throw new Error('--send applies only to order and cancel.');
  }
  const sorts = {
    volume: 'dailyVolume',
    interest: 'openInterestValue',
    change: 'change24hPercent',
    funding: 'fundingRate',
  } as const;
  const isSort = (s: string): s is keyof typeof sorts =>
    Object.hasOwn(sorts, s);
  if (!isSort(values.sort))
    throw new Error('--sort must be volume, interest, change or funding.');
  const sortKey = sorts[values.sort];
  const interval = values.interval;
  if (!isInterval(interval)) throw new Error('Unsupported candle interval.');
  const testnet = values.testnet;
  const limit = integer(values.limit, '--limit', 1, 5000);
  const hours = integer(values.hours, '--hours', 1, 8760);
  const seconds = integer(values.seconds, '--seconds', 1, 86400);
  const port = integer(values.port, '--port', 1, 65535);
  const dex = values.dex.trim();
  if (!dex) throw new Error('--dex cannot be empty.');
  const user = process.env.HYPERLIQUID_ACCOUNT_ADDRESS || undefined;
  if (user && !/^0x[0-9a-fA-F]{40}$/.test(user)) {
    throw new Error(
      'HYPERLIQUID_ACCOUNT_ADDRESS must be a 0x account address.',
    );
  }
  const client = new RestClient(
    { testnet, accountAddress: user },
    { timeout: 15_000 },
  );
  const perps = new HyperliquidPerpetuals(client);

  async function output(data: unknown) {
    const text = JSON.stringify(data, null, 2) + '\n';
    await save(text);
  }
  async function save(text: string) {
    if (values.out) {
      await mkdir(dirname(values.out), { recursive: true });
      await writeFile(values.out, text, { mode: 0o600 });
      console.error('Saved ' + values.out);
    } else {
      process.stdout.write(text);
    }
  }
  async function rows(data: Row[]) {
    if (values.format === 'csv') await save(csv(data));
    else await output(data);
  }

  if (command === 'markets') {
    const search = values.search?.toLowerCase();
    const data = (await perps.marketData(dex))
      .map((d) => d.row)
      .filter((r) => values['include-delisted'] || !r.delisted)
      .filter((r) => !search || r.coin.toLowerCase().includes(search))
      .sort((a, b) => (b[sortKey] ?? -Infinity) - (a[sortKey] ?? -Infinity))
      .slice(0, limit);
    await rows(data);
    return;
  }
  if (command === 'account') {
    await output(
      await perps.account(required(user, 'HYPERLIQUID_ACCOUNT_ADDRESS'), dex),
    );
    return;
  }
  if (command === 'snapshot') {
    await output(await perps.snapshot(values.coin, dex));
    return;
  }

  const { market } = await perps.resolve(values.coin, dex);
  if (command === 'funding') {
    await rows(await perps.funding(market.coin, hours));
    return;
  }
  if (command === 'candles') {
    await rows(await perps.candles(market.coin, interval, hours));
    return;
  }
  if (command === 'order' || command === 'cancel') {
    const signer = () =>
      new RestClient(
        {
          testnet,
          accountAddress: required(user, 'HYPERLIQUID_ACCOUNT_ADDRESS'),
          privateKey: required(
            process.env.HYPERLIQUID_API_WALLET_KEY,
            'HYPERLIQUID_API_WALLET_KEY',
          ),
        },
        { timeout: 15_000 },
      );
    if (command === 'order') {
      const order = await perps.prepareOrder(
        market,
        required(values.side, '--side'),
        required(values.price, '--price'),
        required(values.size, '--size'),
        values['reduce-only'],
      );
      if (order.reduceOnly && user) {
        const state = await client.getPerpAccountSummary(
          market.dex ? { user, dex: market.dex } : { user },
        );
        const position = state.assetPositions.find(
          (p) => p.position.coin === market.coin,
        )?.position;
        const current = Number(position?.szi ?? 0);
        if (
          current === 0 ||
          (current > 0 && order.side !== 'sell') ||
          (current < 0 && order.side !== 'buy') ||
          Number(order.size) > Math.abs(current)
        ) {
          throw new Error(
            'The reduce-only order must reduce the current position without reversing it.',
          );
        }
      }
      if (!values.send) {
        await output({
          dryRun: true,
          network: testnet ? 'Testnet' : 'Mainnet',
          assetId: market.assetId,
          order,
          positionChecked: Boolean(order.reduceOnly && user),
        });
        return;
      }
      const authenticated = signer();
      console.error('Client order ID:', order.clientOrderId);
      const result = await authenticated.submitLimitOrder(order);
      if (result.status !== 'ok')
        throw new Error('Order request failed: ' + JSON.stringify(result));
      const status = result.response.data.statuses[0];
      if (!status || 'error' in status)
        throw new Error('Order rejected: ' + JSON.stringify(result));
      await output(status);
      return;
    }
    const orderId = integer(
      required(values['order-id'], '--order-id'),
      '--order-id',
      0,
      Number.MAX_SAFE_INTEGER,
    );
    if (!values.send) {
      await output({
        dryRun: true,
        coin: market.coin,
        cancel: orderId,
        network: testnet ? 'Testnet' : 'Mainnet',
      });
      return;
    }
    const result = await signer().cancelOrders({
      cancels: [{ a: market.coin, o: orderId }],
    });
    if (
      result.status !== 'ok' ||
      result.response.data.statuses[0] !== 'success'
    ) {
      throw new Error(
        'Cancellation was not confirmed: ' + JSON.stringify(result),
      );
    }
    await output({ cancelled: orderId, coin: market.coin });
    return;
  }

  if (values.out)
    throw new Error('--out is available for export commands only.');
  const first = await perps.snapshot(market.coin, market.dex || 'main');
  const latest = new Map<string, unknown>([
    ['market', first],
    ['orderBook', first.orderBook],
  ]);
  const listeners = new Set<ServerResponse>();
  const seen = new Set<string>();
  const ws = new WebsocketClient({ testnet });
  let stopped = false;

  function emit(channel: string, data: unknown) {
    if (stopped) return;
    if (channel !== 'trades') latest.set(channel, data);
    if (command === 'stream') {
      console.log(
        JSON.stringify({ receivedAt: new Date().toISOString(), channel, data }),
      );
      return;
    }
    const event =
      'event: ' + channel + '\ndata: ' + JSON.stringify(data) + '\n\n';
    for (const listener of listeners) {
      if (listener.writableLength > 1_000_000) {
        listener.destroy();
        listeners.delete(listener);
      } else listener.write(event);
    }
  }

  ws.on('message', (event) => {
    switch (event.channel) {
      case 'l2Book':
        if (event.data.coin === market.coin)
          emit('orderBook', bookView(event.data));
        break;
      case 'trades': {
        const fresh = event.data.filter((t) => {
          if (t.coin !== market.coin) return false;
          const key = t.time + ':' + t.tid;
          if (seen.has(key)) return false;
          seen.add(key);
          if (seen.size > 10_000) {
            const oldest = seen.values().next().value;
            if (oldest !== undefined) seen.delete(oldest);
          }
          return true;
        });
        if (fresh.length) emit('trades', fresh);
        break;
      }
      case 'activeAssetCtx':
        if (event.data.coin === market.coin) emit('context', event.data.ctx);
        break;
      case 'candle':
        if (event.data.s === market.coin) emit('candle', event.data);
        break;
    }
  });
  ws.on('reconnecting', () => emit('connection', { status: 'reconnecting' }));
  ws.on('reconnected', () => {
    emit('connection', { status: 'reconnected' });
    void client
      .getOrderBook({ coin: market.coin })
      .then((b) => emit('orderBook', bookView(b)))
      .catch((e: unknown) => console.error('Order book refresh failed:', e));
  });
  ws.on('exception', (error) => console.error('WebSocket exception:', error));

  const server =
    command === 'serve'
      ? createServer((request, response) => {
          const host = request.headers.host;
          if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
            response.writeHead(403).end('Forbidden');
            return;
          }
          if (request.method !== 'GET') {
            response.writeHead(405).end('Method not allowed');
            return;
          }
          const url = new URL(request.url ?? '/', 'http://127.0.0.1:' + port);
          if (url.pathname === '/') {
            response
              .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
              .end(dashboard);
          } else if (url.pathname === '/api/snapshot') {
            response
              .writeHead(200, {
                'Content-Type': 'application/json',
                'Cache-Control': 'no-store',
              })
              .end(JSON.stringify(Object.fromEntries(latest)));
          } else if (url.pathname === '/events') {
            response.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-store',
              Connection: 'keep-alive',
            });
            for (const [channel, data] of latest) {
              response.write(
                'event: ' +
                  channel +
                  '\ndata: ' +
                  JSON.stringify(data) +
                  '\n\n',
              );
            }
            listeners.add(response);
            request.on('close', () => listeners.delete(response));
          } else {
            response.writeHead(404).end('Not found');
          }
        })
      : undefined;

  await new Promise<void>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (timer) clearTimeout(timer);
      ws.closeAll();
      for (const listener of listeners) listener.end();
      listeners.clear();
      server?.closeAllConnections();
      if (server?.listening) server.close();
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      resolve();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const start = async () => {
      if (server) {
        await new Promise<void>((ok, fail) => {
          server.once('error', fail);
          server.listen(port, '127.0.0.1', () => {
            server.removeListener('error', fail);
            ok();
          });
        });
        console.error(
          'Hyperliquid perpetual dashboard: http://127.0.0.1:' + port,
        );
      } else timer = setTimeout(stop, seconds * 1000);
      const subscriptions: WebsocketSubscription[] = [
        { type: 'l2Book', coin: market.coin },
        { type: 'trades', coin: market.coin },
        { type: 'activeAssetCtx', coin: market.coin },
        { type: 'candle', coin: market.coin, interval },
      ];
      await ws.subscribe(subscriptions);
    };
    start().catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exitCode = 1;
      stop();
    });
  });
}

const dashboard = `
<!doctype html>
<html lang='en-GB'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>
<title>Hyperliquid perpetual market</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;color:#17202a}dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}dt{color:#52606d}dd{margin:4px 0 0;font-size:20px}section{display:flex;flex-wrap:wrap;gap:32px}table{border-collapse:collapse;min-width:260px}td,th{text-align:right;padding:4px 10px;border-bottom:1px solid #ddd}</style></head>
<body><h1 id='title'>Hyperliquid perpetual market</h1><p id='status'>Connecting</p><dl id='summary'></dl>
<section><div><h2>Bids</h2><table id='bids'></table></div><div><h2>Asks</h2><table id='asks'></table></div></section><script>
const fields=[['markPrice','Mark price'],['oraclePrice','Oracle price'],['midPrice','Mid price'],['basisPercent','Mark vs oracle (%)'],['fundingRate','Funding rate'],['openInterest','Open interest (coins)'],['openInterestValue','Open interest value'],['dailyVolume','24h volume']];
let market={};const fmt=v=>v==null?'n/a':typeof v==='number'?v.toLocaleString('en-GB',{maximumFractionDigits:8}):String(v);
function summary(){document.getElementById('title').textContent='Hyperliquid perpetual: '+market.coin;const list=document.getElementById('summary');list.replaceChildren();for(const [key,label] of fields){const div=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=fmt(market[key]);div.append(dt,dd);list.append(div);}}
function table(id,rows){const t=document.getElementById(id);t.replaceChildren();for(const [i,row] of [['Price','Size','Cumulative size'],...rows.map(r=>[r.price,r.size,r.cumulativeSize])].entries()){const tr=document.createElement('tr');for(const v of row){const cell=document.createElement(i===0?'th':'td');cell.textContent=fmt(v);tr.append(cell);}t.append(tr);}}
const events=new EventSource('/events');
events.addEventListener('market',e=>{market=JSON.parse(e.data);summary();});
events.addEventListener('context',e=>{const c=JSON.parse(e.data);const n=v=>v==null?null:Number(v);market.markPrice=n(c.markPx);market.oraclePrice=n(c.oraclePx);market.midPrice=n(c.midPx);market.fundingRate=n(c.funding);market.openInterest=n(c.openInterest);market.dailyVolume=n(c.dayNtlVlm);market.basisPercent=market.markPrice!==null&&market.oraclePrice?(market.markPrice-market.oraclePrice)/market.oraclePrice*100:null;market.openInterestValue=market.openInterest!==null&&market.markPrice!==null?market.openInterest*market.markPrice:null;summary();});
events.addEventListener('orderBook',e=>{const b=JSON.parse(e.data);table('bids',b.bids);table('asks',b.asks);});
events.addEventListener('connection',e=>{document.getElementById('status').textContent=JSON.parse(e.data).status;});
events.onopen=()=>{document.getElementById('status').textContent='Connected to local server';};
events.onerror=()=>{document.getElementById('status').textContent='Reconnecting to local server';};
</script></body></html>
`;

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
