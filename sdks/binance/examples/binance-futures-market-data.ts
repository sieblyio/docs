import { writeFile } from 'node:fs/promises';
import {
  CoinMClient,
  USDMClient,
  type FundingRateHistory,
  type FuturesSymbolFilter,
  type Kline,
  type KlineInterval,
  type MarkPrice,
  type numberInString,
} from 'binance';

type Product = 'usdm' | 'coinm';

const intervalMs: Partial<Record<KlineInterval, number>> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

function tradingRules(filters: FuturesSymbolFilter[]) {
  const rules: {
    tickSize: numberInString | null;
    minPrice: numberInString | null;
    quantityStep: numberInString | null;
    minQuantity: numberInString | null;
    maxQuantity: numberInString | null;
    minNotional: numberInString | null;
  } = {
    tickSize: null,
    minPrice: null,
    quantityStep: null,
    minQuantity: null,
    maxQuantity: null,
    minNotional: null,
  };
  for (const filter of filters) {
    if (filter.filterType === 'PRICE_FILTER') {
      rules.tickSize = filter.tickSize;
      rules.minPrice = filter.minPrice;
    } else if (filter.filterType === 'LOT_SIZE') {
      rules.quantityStep = filter.stepSize;
      rules.minQuantity = filter.minQty;
      rules.maxQuantity = filter.maxQty;
    } else if (filter.filterType === 'MIN_NOTIONAL') {
      rules.minNotional = filter.notional;
    }
  }
  return rules;
}

function positive(value: string, name: string, max: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new Error(name + ' must be an integer from 1 to ' + max);
  }
  return n;
}

export class BinanceFuturesMarketData {
  readonly client: USDMClient | CoinMClient;
  readonly product: Product;

  constructor(product: Product, demoTrading = false) {
    this.product = product;
    const options = { demoTrading, testnet: false };
    this.client =
      product === 'usdm'
        ? new USDMClient(options, { timeout: 10_000 })
        : new CoinMClient(options, { timeout: 10_000 });
  }

  async contracts() {
    if (this.client instanceof USDMClient) {
      const info = await this.client.getExchangeInfo();
      return info.symbols
        .filter((s) => s.status === 'TRADING')
        .map((s) => ({
          product: this.product,
          symbol: s.symbol,
          pair: s.pair,
          contractType: s.contractType,
          baseAsset: s.baseAsset,
          quoteAsset: s.quoteAsset,
          marginAsset: s.marginAsset,
          quantityUnit: s.baseAsset,
          contractSize: null as number | null,
          deliveryTime:
            s.contractType.endsWith('PERPETUAL')
              ? null
              : new Date(s.deliveryDate).toISOString(),
          rules: tradingRules(s.filters),
        }));
    }
    if (this.client instanceof CoinMClient) {
      const info = await this.client.getExchangeInfo();
      return info.symbols
        .filter((s) => s.contractStatus === 'TRADING')
        .map((s) => ({
          product: this.product,
          symbol: s.symbol,
          pair: s.pair,
          contractType: s.contractType,
          baseAsset: s.baseAsset,
          quoteAsset: s.quoteAsset,
          marginAsset: s.marginAsset,
          quantityUnit: 'contracts',
          contractSize: s.contractSize as number | null,
          deliveryTime:
            s.contractType.endsWith('PERPETUAL')
              ? null
              : new Date(s.deliveryDate).toISOString(),
          rules: tradingRules(s.filters),
        }));
    }
    throw new Error('Unsupported futures product');
  }

  async snapshot(symbol: string) {
    const contract = (await this.contracts()).find((c) => c.symbol === symbol);
    if (!contract) {
      throw new Error(
        symbol + ' is not a trading ' + this.product + ' contract',
      );
    }
    const [marks, book, ticker, interest] = await Promise.all([
      this.client.getMarkPrice({ symbol }),
      this.client.getOrderBook({ symbol, limit: 5 }),
      this.client.get24hrChangeStatistics({ symbol }),
      this.client.getOpenInterest({ symbol }),
    ]);
    const mark: MarkPrice | undefined = Array.isArray(marks)
      ? marks.find((m) => m.symbol === symbol)
      : marks;
    if (!mark) throw new Error('No mark price returned for ' + symbol);
    const stats = Array.isArray(ticker)
      ? ticker.find((t) => 'symbol' in t && t.symbol === symbol)
      : ticker;
    if (!stats || !('lastPrice' in stats)) {
      throw new Error('No 24 hour statistics returned for ' + symbol);
    }
    const size = contract.contractSize;
    const markPrice = Number(mark.markPrice);
    return {
      contract,
      retrievedAt: new Date().toISOString(),
      lastPrice: stats.lastPrice,
      high24h: stats.highPrice,
      low24h: stats.lowPrice,
      volume24h: stats.volume,
      markPrice: mark.markPrice,
      indexPrice: mark.indexPrice,
      markPriceMinusIndexPrice: markPrice - Number(mark.indexPrice),
      // Delivery contracts do not settle periodic funding.
      funding:
        contract.contractType.endsWith('PERPETUAL')
          ? {
              lastFundingRate: mark.lastFundingRate,
              nextFundingTime:
                mark.nextFundingTime > 0
                  ? new Date(mark.nextFundingTime).toISOString()
                  : null,
            }
          : null,
      openInterest: {
        contractsOrUnits: interest.openInterest,
        unit: contract.quantityUnit,
        baseAssetAmount:
          size === null
            ? Number(interest.openInterest)
            : (Number(interest.openInterest) * size) / markPrice,
        time: new Date(interest.time).toISOString(),
      },
      orderBook: {
        lastUpdateId: book.lastUpdateId,
        bids: book.bids,
        asks: book.asks,
      },
    };
  }

  async candles(
    symbol: string,
    interval: KlineInterval,
    startTime: number,
    endTime: number,
    kind: 'last' | 'mark' = 'last',
  ) {
    if (!intervalMs[interval])
      throw new Error('Unsupported interval ' + interval);
    if (startTime >= endTime)
      throw new Error('Start time must precede end time');
    const rows = new Map<number, Kline>();
    let cursor = startTime;
    let complete = true;
    const maxPages = 20;
    for (let page = 0; cursor <= endTime; page++) {
      if (page === maxPages) {
        complete = false;
        break;
      }
      const params = {
        symbol,
        interval,
        startTime: cursor,
        endTime,
        limit: 500,
      };
      const selected =
        kind === 'last'
          ? await this.client.getKlines(params)
          : await this.client.getMarkPriceKlines(params);
      if (!selected.length) break;
      for (const row of selected) {
        // Exclude candles that have not closed within the requested range.
        if (row[0] >= startTime && row[6] <= endTime) rows.set(row[0], row);
      }
      const next = selected[selected.length - 1][0] + 1;
      if (next <= cursor) throw new Error('Candle pagination did not advance');
      cursor = next;
      if (selected.length < 500) break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return {
      complete,
      candles: [...rows.values()]
        .sort((a, b) => a[0] - b[0])
        .map((k) => ({
          openTime: new Date(k[0]).toISOString(),
          open: k[1],
          high: k[2],
          low: k[3],
          close: k[4],
          volume: kind === 'last' ? k[5] : null,
          closeTime: new Date(k[6]).toISOString(),
          trades: kind === 'last' ? k[8] : null,
        })),
    };
  }

  async funding(symbol: string, startTime: number, endTime: number) {
    const rows: FundingRateHistory[] = [];
    const seen = new Set<string>();
    let cursor = startTime;
    let complete = true;
    while (cursor <= endTime) {
      if (rows.length >= 20_000) {
        complete = false;
        break;
      }
      const batch = await this.client.getFundingRateHistory({
        symbol,
        startTime: cursor,
        endTime,
        limit: 1000,
      });
      if (!batch.length) break;
      for (const row of batch) {
        const key = [row.symbol, row.fundingTime, row.rateType ?? ''].join(':');
        if (!seen.has(key)) {
          seen.add(key);
          rows.push(row);
        }
      }
      if (batch.length < 1000) break;
      const last = batch[batch.length - 1].fundingTime;
      if (last < cursor || last === cursor) {
        throw new Error('Funding pagination did not advance');
      }
      // Overlap the final timestamp in case another record shares it.
      cursor = last;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    rows.sort((a, b) => a.fundingTime - b.fundingTime);
    return {
      complete,
      records: rows.map((r) => ({
        time: new Date(r.fundingTime).toISOString(),
        symbol: r.symbol,
        fundingRate: r.fundingRate,
        markPrice: r.markPrice ?? null,
        rateType: r.rateType ?? null,
      })),
      sumOfFundingRates: rows.reduce(
        (sum, r) => sum + Number(r.fundingRate),
        0,
      ),
    };
  }
}

function csv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]);
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [
      keys.join(','),
      ...rows.map((r) => keys.map((k) => cell(r[k])).join(',')),
    ].join('\n') + '\n'
  );
}

async function main() {
  const [command = 'snapshot', productArg = 'usdm', symbolArg, ...args] =
    process.argv.slice(2);
  if (productArg !== 'usdm' && productArg !== 'coinm') {
    throw new Error('Product must be usdm or coinm');
  }
  const product: Product = productArg;
  const symbol = (
    symbolArg ?? (product === 'usdm' ? 'BTCUSDT' : 'BTCUSD_PERP')
  ).toUpperCase();
  const data = new BinanceFuturesMarketData(
    product,
    process.env.BINANCE_DEMO === '1',
  );
  let result: unknown;
  let incomplete = false;

  if (command === 'contracts') {
    const all = await data.contracts();
    result = symbolArg
      ? all.filter((c) => c.pair === symbol || c.symbol === symbol)
      : all;
  } else if (command === 'snapshot') {
    result = await data.snapshot(symbol);
  } else if (command === 'open-interest') {
    if (!(data.client instanceof USDMClient)) {
      throw new Error('This open interest history command supports usdm');
    }
    result = await data.client.getOpenInterestStatistics({
      symbol,
      period: '1h',
      limit: 24,
    });
  } else if (command === 'candles' || command === 'mark-candles') {
    const interval = (args[0] ?? '1h') as KlineInterval;
    const step = intervalMs[interval];
    if (!step) throw new Error('Use 1m, 5m, 15m, 1h, 4h or 1d');
    const count = positive(args[1] ?? '24', 'Candle count', 10_000);
    const now = await data.client.getServerTime();
    const endExclusive = Math.floor(now / step) * step;
    const page = await data.candles(
      symbol,
      interval,
      endExclusive - count * step,
      endExclusive - 1,
      command === 'candles' ? 'last' : 'mark',
    );
    incomplete = !page.complete;
    result = page;
    if (args[2]) {
      await writeFile(args[2], csv(page.candles));
      console.error('Saved ' + page.candles.length + ' candles to ' + args[2]);
      if (incomplete) process.exitCode = 2;
      return;
    }
  } else if (command === 'funding') {
    const days = positive(args[0] ?? '7', 'Days', 365);
    const now = await data.client.getServerTime();
    const history = await data.funding(symbol, now - days * 86_400_000, now);
    incomplete = !history.complete;
    result = history;
  } else {
    throw new Error(
      'Commands: contracts, snapshot, open-interest, candles, mark-candles, funding',
    );
  }
  console.log(JSON.stringify(result, null, 2));
  if (incomplete) process.exitCode = 2;
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (error: unknown) => {
    if (error && typeof error === 'object') {
      const code = 'code' in error ? error.code : '';
      const message = 'message' in error ? error.message : 'Unknown error';
      console.error('Binance Futures request failed:', code ?? '', message);
    } else {
      console.error('Binance Futures request failed:', error);
    }
    process.exit(1);
  },
);
