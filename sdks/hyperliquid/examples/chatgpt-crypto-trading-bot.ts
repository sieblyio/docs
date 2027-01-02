import { randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod/v4';
import {
  RestClient as HyperliquidClient,
  type Candle,
  type FundingHistory,
  type OrderBookLevel,
  type OrderBookResponse,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import { CBAdvancedTradeClient } from 'coinbase-api';
import { SpotClient as KrakenClient } from '@siebly/kraken-api';
import { SpotClient as HtxClient } from '@siebly/htx-api';

const MAX_SPREAD = 0.005;

interface Level {
  price: number;
  size: number;
}
interface Book {
  exchange: Exchange;
  market: string;
  quote: 'USDC' | 'USDT' | 'USD';
  bids: Level[];
  asks: Level[];
  retrievedAt: number;
}
type LevelInput = ReadonlyArray<ReadonlyArray<string | number>>;

function tuples(rows: LevelInput): Level[] {
  return rows.map(([price, size]) => ({
    price: Number(price),
    size: Number(size),
  }));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const exchanges = [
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
export type Exchange = (typeof exchanges)[number];

function isExchange(value: unknown): value is Exchange {
  return exchanges.some((exchange) => exchange === value);
}

function createClients() {
  return {
    binance: new BinanceClient(),
    bybit: new BybitClient(),
    okx: new OkxClient(),
    bitget: new BitgetClient(),
    kucoin: new KucoinClient(),
    gateio: new GateClient(),
    coinbase: new CBAdvancedTradeClient(),
    kraken: new KrakenClient(),
    htx: new HtxClient(),
  };
}

function createMarkets(
  coin: string,
  hyperliquid: HyperliquidClient,
  clients: ReturnType<typeof createClients>,
) {
  const { binance, bybit, okx, bitget, kucoin, gateio, coinbase, kraken, htx } =
    clients;

  function book(
    exchange: Exchange,
    market: string,
    quote: Book['quote'],
    bids: Level[],
    asks: Level[],
  ): Book {
    const valid = (level: Level) =>
      Number.isFinite(level.price) &&
      level.price > 0 &&
      Number.isFinite(level.size) &&
      level.size > 0;
    const result: Book = {
      exchange,
      market,
      quote,
      bids: bids.filter(valid).sort((a, b) => b.price - a.price),
      asks: asks.filter(valid).sort((a, b) => a.price - b.price),
      retrievedAt: Date.now(),
    };
    if (!result.bids[0] || !result.asks[0]) {
      throw new Error(
        'Incomplete order book on ' + exchange + ' for ' + market,
      );
    }
    if (result.bids[0].price >= result.asks[0].price) {
      throw new Error('Crossed order book on ' + exchange + ' for ' + market);
    }
    return result;
  }

  const readers: Record<Exchange, () => Promise<Book>> = {
    async hyperliquid() {
      const data: OrderBookResponse | null = await hyperliquid.getOrderBook({
        coin,
      });
      if (!data) throw new Error('No Hyperliquid order book for ' + coin);
      const [bids, asks] = data.levels;
      const map = (level: OrderBookLevel): Level => ({
        price: Number(level.px),
        size: Number(level.sz),
      });
      return book('hyperliquid', coin, 'USDC', bids.map(map), asks.map(map));
    },
    async binance() {
      const symbol = coin + 'USDT';
      const data = await binance.getOrderBook({ symbol, limit: 20 });
      return book(
        'binance',
        symbol,
        'USDT',
        tuples(data.bids),
        tuples(data.asks),
      );
    },
    async bybit() {
      const symbol = coin + 'USDT';
      const data = await bybit.getOrderbook({
        category: 'spot',
        symbol,
        limit: 20,
      });
      if (data.retCode !== 0) throw new Error(data.retMsg);
      return book(
        'bybit',
        symbol,
        'USDT',
        tuples(data.result.b),
        tuples(data.result.a),
      );
    },
    async okx() {
      const instId = coin + '-USDT';
      const [data] = await okx.getOrderBook({ instId, sz: '20' });
      if (!data) throw new Error('No OKX order book for ' + instId);
      return book('okx', instId, 'USDT', tuples(data.bids), tuples(data.asks));
    },
    async bitget() {
      const symbol = coin + 'USDT';
      const data = await bitget.getSpotOrderBookDepth({
        symbol,
        type: 'step0',
        limit: '20',
      });
      return book(
        'bitget',
        symbol,
        'USDT',
        tuples(data.data.bids),
        tuples(data.data.asks),
      );
    },
    async kucoin() {
      const symbol = coin + '-USDT';
      const data = await kucoin.getOrderBookLevel20({ symbol });
      if (!data.data) throw new Error('No KuCoin order book for ' + symbol);
      return book(
        'kucoin',
        symbol,
        'USDT',
        tuples(data.data.bids),
        tuples(data.data.asks),
      );
    },
    async gateio() {
      const currency_pair = coin + '_USDT';
      const data = await gateio.getSpotOrderBook({ currency_pair, limit: 20 });
      return book(
        'gateio',
        currency_pair,
        'USDT',
        tuples(data.bids),
        tuples(data.asks),
      );
    },
    async coinbase() {
      const product_id = coin + '-USD';
      const data = await coinbase.getPublicProductBook({
        product_id,
        limit: 20,
      });
      const map = (level: { price: string; size: string }): Level => ({
        price: Number(level.price),
        size: Number(level.size),
      });
      return book(
        'coinbase',
        product_id,
        'USD',
        data.pricebook.bids.map(map),
        data.pricebook.asks.map(map),
      );
    },
    async kraken() {
      const pair = (coin === 'BTC' ? 'XBT' : coin) + 'USD';
      const data = await kraken.getOrderBook({ pair, count: 20 });
      const entry = Object.entries(data.result ?? {})[0];
      if (!entry) throw new Error('No Kraken order book for ' + pair);
      const [market, depth] = entry;
      return book(
        'kraken',
        market,
        'USD',
        tuples(depth.bids),
        tuples(depth.asks),
      );
    },
    async htx() {
      const symbol = coin.toLowerCase() + 'usdt';
      const data = await htx.getMarketDepth({
        symbol,
        type: 'step0',
        depth: 20,
      });
      return book(
        'htx',
        symbol,
        'USDT',
        tuples(data.tick.bids),
        tuples(data.tick.asks),
      );
    },
  };
  return readers;
}

function quoteSummary(book: Book) {
  const bid = book.bids[0];
  const ask = book.asks[0];
  if (!bid || !ask) throw new Error('Empty order book on ' + book.exchange);
  const mid = (bid.price + ask.price) / 2;
  return {
    exchange: book.exchange,
    market: book.market,
    quote: book.quote,
    bid: bid.price,
    ask: ask.price,
    mid,
    spread: (ask.price - bid.price) / mid,
    retrievedAt: new Date(book.retrievedAt).toISOString(),
  };
}

const coins = ['BTC', 'ETH', 'SOL'] as const;
type Coin = (typeof coins)[number];
const coinSchema = z.enum(coins);
const exchangeSchema = z.enum(exchanges);
const quoteSchema = z.enum(['USDC', 'USDT', 'USD']);

function quoteFor(exchange: Exchange): z.infer<typeof quoteSchema> {
  if (exchange === 'hyperliquid') return 'USDC';
  if (exchange === 'coinbase' || exchange === 'kraken') return 'USD';
  return 'USDT';
}

function codeOf(error: unknown): string | undefined {
  return isObject(error) && typeof error.code === 'string'
    ? error.code
    : undefined;
}

async function timed<T>(promise: Promise<T>, ms = 12_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('The exchange request timed out.')),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const orderSchema = z.strictObject({
  exchange: exchangeSchema,
  coin: coinSchema,
  side: z.enum(['buy', 'sell']),
  amount: z
    .number()
    .positive()
    .describe(
      'For a buy, the amount of quote currency to spend. For a sell, the quantity of the coin to sell.',
    ),
  requestId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .describe(
      'A unique identifier for this trade. Reuse it only when retrying the same request.',
    ),
  reason: z.string().min(1).max(500),
});
type PaperOrder = z.infer<typeof orderSchema>;

const fillSchema = z.object({
  quantity: z.number().positive(),
  value: z.number().positive(),
  averagePrice: z.number().positive(),
  quote: quoteSchema,
  market: z.string(),
});
type Fill = z.infer<typeof fillSchema>;

const tradeSchema = z.object({
  order: orderSchema,
  fill: fillSchema,
  realisedPnl: z.number(),
  time: z.string(),
});
type Trade = z.infer<typeof tradeSchema>;

const positionSchema = z.object({
  quantity: z.number().nonnegative(),
  cost: z.number().nonnegative(),
});
const accountSchema = z.object({
  cash: z.number().nonnegative(),
  quote: quoteSchema,
  realisedPnl: z.number(),
  positions: z.partialRecord(coinSchema, positionSchema),
});
type Account = z.infer<typeof accountSchema>;

const stateSchema = z.object({
  version: z.literal(1),
  network: z.enum(['mainnet', 'testnet']),
  accounts: z.record(exchangeSchema, accountSchema),
  trades: z.array(tradeSchema),
});
type State = z.infer<typeof stateSchema>;

const INITIAL_CASH = 10_000;
const DAILY_BUY_LIMIT = 1_000;

export interface Config {
  stateFile: string;
  testnet?: boolean;
  paper?: boolean;
  maxOrder?: number;
}

function initialState(testnet: boolean): State {
  const make = (exchange: Exchange): Account => ({
    cash: INITIAL_CASH,
    quote: quoteFor(exchange),
    realisedPnl: 0,
    positions: {},
  });
  return {
    version: 1,
    network: testnet ? 'testnet' : 'mainnet',
    accounts: {
      hyperliquid: make('hyperliquid'),
      binance: make('binance'),
      bybit: make('bybit'),
      okx: make('okx'),
      bitget: make('bitget'),
      kucoin: make('kucoin'),
      gateio: make('gateio'),
      coinbase: make('coinbase'),
      kraken: make('kraken'),
      htx: make('htx'),
    },
    trades: [],
  };
}

function buyFill(order: PaperOrder, data: Book): Fill {
  let remaining = order.amount;
  let quantity = 0;
  for (const level of data.asks) {
    const spent = Math.min(remaining, level.price * level.size);
    quantity += spent / level.price;
    remaining -= spent;
    if (remaining <= 1e-8) break;
  }
  if (remaining > 1e-8)
    throw new Error(
      'The returned asks do not have enough depth for this paper trade.',
    );
  return {
    quantity,
    value: order.amount,
    averagePrice: order.amount / quantity,
    quote: data.quote,
    market: data.market,
  };
}

function sellFill(quantity: number, data: Book): Fill {
  let remaining = quantity;
  let value = 0;
  for (const level of data.bids) {
    const sold = Math.min(remaining, level.size);
    value += sold * level.price;
    remaining -= sold;
    if (remaining <= 1e-12) break;
  }
  if (remaining > 1e-12)
    throw new Error(
      'The returned bids do not have enough depth for this paper trade.',
    );
  return {
    quantity,
    value,
    averagePrice: value / quantity,
    quote: data.quote,
    market: data.market,
  };
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; [key: string]: unknown };
  write: boolean;
  run: (input: unknown) => Promise<unknown>;
}

function defineTool<S extends z.ZodObject>(
  name: string,
  description: string,
  schema: S,
  run: (args: z.infer<S>) => Promise<unknown>,
  write = false,
): Tool {
  const json: Record<string, unknown> = { ...z.toJSONSchema(schema) };
  delete json.$schema;
  json.required ??= [];
  return {
    name,
    description,
    inputSchema: { ...json, type: 'object' },
    write,
    async run(input) {
      return run(schema.parse(input));
    },
  };
}

const empty = z.strictObject({});
const round = (n: number): number => Number(n.toFixed(8));

export function createApp(config: Config) {
  const testnet = config.testnet ?? false;
  const paper = config.paper ?? false;
  const maxOrder = config.maxOrder ?? 100;
  const stateFile = resolve(config.stateFile);
  const hyperliquid = new HyperliquidClient({ testnet });
  const clients = createClients();

  async function getBook(exchange: Exchange, coin: Coin): Promise<Book> {
    return timed(createMarkets(coin, hyperliquid, clients)[exchange]());
  }

  async function compare(coin: Coin, selected: Exchange[] = [...exchanges]) {
    const results = await Promise.all(
      selected.map(async (exchange) => {
        try {
          const data = await getBook(exchange, coin);
          return { ok: true as const, ...quoteSummary(data) };
        } catch (error) {
          return { ok: false as const, exchange, error: errorText(error) };
        }
      }),
    );
    return {
      coin,
      hyperliquidNetwork: testnet ? 'testnet' : 'mainnet',
      partial: results.some((r) => !r.ok),
      markets: results,
    };
  }

  async function load(): Promise<State> {
    let content: string;
    try {
      content = await readFile(stateFile, 'utf8');
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return initialState(testnet);
      throw error;
    }
    const state = stateSchema.parse(JSON.parse(content));
    if (state.network !== (testnet ? 'testnet' : 'mainnet')) {
      throw new Error(
        'The state file belongs to another Hyperliquid network. Use a different --state file.',
      );
    }
    for (const exchange of exchanges) {
      if (state.accounts[exchange].quote !== quoteFor(exchange)) {
        throw new Error(
          'The state file has an unexpected quote currency for ' +
            exchange +
            '.',
        );
      }
    }
    return state;
  }

  async function locked<T>(fn: () => Promise<T>): Promise<T> {
    await mkdir(dirname(stateFile), { recursive: true });
    const path = stateFile + '.lock';
    let acquired = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const handle = await open(path, 'wx', 0o600);
        try {
          await handle.writeFile(String(process.pid));
        } finally {
          await handle.close();
        }
        acquired = true;
        break;
      } catch (error) {
        if (codeOf(error) !== 'EEXIST') throw error;
        await sleep(100);
      }
    }
    if (!acquired) {
      throw new Error(
        'The paper account is locked. If no process is using it, remove ' +
          path +
          '.',
      );
    }
    try {
      return await fn();
    } finally {
      await unlink(path);
    }
  }

  function previous(state: State, order: PaperOrder): Trade | undefined {
    const found = state.trades.find(
      (t) => t.order.requestId === order.requestId,
    );
    if (!found) return undefined;
    const a = found.order;
    if (
      a.exchange !== order.exchange ||
      a.coin !== order.coin ||
      a.side !== order.side ||
      a.amount !== order.amount ||
      a.reason !== order.reason
    ) {
      throw new Error(
        'This requestId was already used for a different paper trade.',
      );
    }
    return found;
  }

  async function plan(state: State, order: PaperOrder): Promise<Trade> {
    if (state.trades.length >= 2000) {
      throw new Error(
        'This paper account has reached 2,000 trades. Start another account with --state.',
      );
    }
    const data = await getBook(order.exchange, order.coin);
    const now = Date.now();
    if (now - data.retrievedAt > 15_000)
      throw new Error('The order book is too old for a paper trade.');
    const summary = quoteSummary(data);
    if (summary.spread > MAX_SPREAD) {
      throw new Error(
        'The spread is wider than 0.5%. No paper trade was recorded.',
      );
    }
    const account = state.accounts[order.exchange];
    const position = account.positions[order.coin] ?? { quantity: 0, cost: 0 };
    let fill: Fill;
    let realisedPnl = 0;
    if (order.side === 'buy') {
      fill = buyFill(order, data);
      if (fill.value > account.cash + 1e-8)
        throw new Error('Insufficient virtual cash on ' + order.exchange + '.');
      const today = new Date(now).toISOString().slice(0, 10);
      const bought = state.trades
        .filter(
          (t) =>
            t.order.exchange === order.exchange &&
            t.order.side === 'buy' &&
            t.time.startsWith(today),
        )
        .reduce((sum, t) => sum + t.fill.value, 0);
      if (bought + fill.value > DAILY_BUY_LIMIT + 1e-8) {
        throw new Error(
          'The daily paper buy limit is 1,000 units of quote currency per exchange.',
        );
      }
    } else {
      if (order.amount > position.quantity + 1e-12) {
        throw new Error(
          'Insufficient virtual ' + order.coin + ' on ' + order.exchange + '.',
        );
      }
      const quantity = Math.min(order.amount, position.quantity);
      fill = sellFill(quantity, data);
      realisedPnl = fill.value - position.cost * (quantity / position.quantity);
    }
    if (fill.value > maxOrder + 1e-8) {
      throw new Error(
        'The paper trade exceeds the limit of ' +
          maxOrder +
          ' ' +
          data.quote +
          '.',
      );
    }
    return { order, fill, realisedPnl, time: new Date(now).toISOString() };
  }

  async function preview(input: unknown) {
    const order = orderSchema.parse(input);
    const state = await load();
    const found = previous(state, order);
    if (found) return { status: 'already recorded', trade: found };
    return { status: 'preview', trade: await plan(state, order) };
  }

  async function execute(input: unknown) {
    if (!paper)
      throw new Error(
        'Paper trades are disabled. Start the program with --paper to enable them.',
      );
    const order = orderSchema.parse(input);
    return locked(async () => {
      const state = await load();
      const found = previous(state, order);
      if (found) return { status: 'already recorded', trade: found };
      const trade = await plan(state, order);
      const account = state.accounts[order.exchange];
      const position = account.positions[order.coin] ?? {
        quantity: 0,
        cost: 0,
      };
      if (order.side === 'buy') {
        account.cash = Math.max(0, account.cash - trade.fill.value);
        account.positions[order.coin] = {
          quantity: position.quantity + trade.fill.quantity,
          cost: position.cost + trade.fill.value,
        };
      } else {
        account.cash += trade.fill.value;
        account.realisedPnl += trade.realisedPnl;
        const remaining = position.quantity - trade.fill.quantity;
        if (remaining <= 1e-12) {
          delete account.positions[order.coin];
        } else {
          account.positions[order.coin] = {
            quantity: remaining,
            cost: position.cost * (remaining / position.quantity),
          };
        }
      }
      state.trades.push(trade);
      const temp = stateFile + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(state, null, 2) + '\n', {
          mode: 0o600,
          flag: 'wx',
        });
        await rename(temp, stateFile);
      } catch (error) {
        await unlink(temp).catch(() => undefined);
        throw error;
      }
      return { status: 'recorded', trade };
    });
  }

  async function portfolio(exchange: Exchange | null, value = true) {
    const state = await load();
    const selected = exchange ? [exchange] : [...exchanges];
    const accounts = await Promise.all(
      selected.map(async (name) => {
        const account = state.accounts[name];
        const positions = await Promise.all(
          coins.flatMap((coin) => {
            const p = account.positions[coin];
            if (!p) return [];
            return [
              (async () => {
                let liquidationValue: number | null = null;
                let error: string | null = null;
                if (value) {
                  try {
                    liquidationValue = sellFill(
                      p.quantity,
                      await getBook(name, coin),
                    ).value;
                  } catch (e) {
                    error = errorText(e);
                  }
                }
                return {
                  coin,
                  quantity: p.quantity,
                  cost: round(p.cost),
                  liquidationValue:
                    liquidationValue === null ? null : round(liquidationValue),
                  error,
                };
              })(),
            ];
          }),
        );
        const complete =
          value && positions.every((p) => p.liquidationValue !== null);
        return {
          exchange: name,
          quote: account.quote,
          cash: round(account.cash),
          realisedPnl: round(account.realisedPnl),
          positions,
          equity: complete
            ? round(
                account.cash +
                  positions.reduce(
                    (sum, p) => sum + (p.liquidationValue ?? 0),
                    0,
                  ),
              )
            : null,
        };
      }),
    );
    return { network: state.network, accounts };
  }

  const tools: Tool[] = [
    defineTool(
      'list_markets',
      'List the exchanges, supported coins, market symbols and quote currencies.',
      empty,
      async () => ({
        coins,
        hyperliquidNetwork: testnet ? 'testnet' : 'mainnet',
        paperTradesEnabled: paper,
        maxOrder,
        exchanges: exchanges.map((exchange) => ({
          exchange,
          marketType: exchange === 'hyperliquid' ? 'perpetual' : 'spot',
          quote: quoteFor(exchange),
        })),
      }),
    ),
    defineTool(
      'compare_crypto_prices',
      'Compare current bids, asks and spreads for BTC, ETH or SOL. Set exchanges to null to read all 10 exchanges. Each spread is a fraction.',
      z.strictObject({
        coin: coinSchema,
        exchanges: z.array(exchangeSchema).min(1).max(10).nullable(),
      }),
      async ({ coin, exchanges: selected }) =>
        compare(coin, selected ? [...new Set(selected)] : [...exchanges]),
    ),
    defineTool(
      'get_crypto_order_book',
      'Read the five best bid and ask levels for one coin on one exchange and estimate the price of buying with the given quote amount.',
      z.strictObject({
        exchange: exchangeSchema,
        coin: coinSchema,
        quoteAmount: z
          .number()
          .positive()
          .max(100_000)
          .describe('Amount of the quote currency for an estimated buy.'),
      }),
      async ({ exchange, coin, quoteAmount }) => {
        const data = await getBook(exchange, coin);
        let estimate: Fill | null = null;
        let estimateError: string | null = null;
        try {
          estimate = buyFill(
            {
              exchange,
              coin,
              side: 'buy',
              amount: quoteAmount,
              requestId: 'estimate',
              reason: 'estimate',
            },
            data,
          );
        } catch (error) {
          estimateError = errorText(error);
        }
        return {
          ...quoteSummary(data),
          bids: data.bids.slice(0, 5),
          asks: data.asks.slice(0, 5),
          estimatedBuy: estimate,
          estimateError,
        };
      },
    ),
    defineTool(
      'get_hyperliquid_market_history',
      'Read up to 48 closed Hyperliquid candles for a coin and calculate changes and recent funding for the Hyperliquid perpetual.',
      z.strictObject({
        coin: coinSchema,
        interval: z.enum(['15m', '1h', '4h', '1d']),
        count: z.number().int().min(2).max(48),
      }),
      async ({ coin, interval, count }) => {
        const duration = {
          '15m': 900_000,
          '1h': 3_600_000,
          '4h': 14_400_000,
          '1d': 86_400_000,
        }[interval];
        const now = Date.now();
        const [raw, funding]: [Candle[], FundingHistory[]] = await Promise.all([
          timed(
            hyperliquid.getCandles({
              coin,
              interval,
              startTime: now - (count + 2) * duration,
              endTime: now,
            }),
          ),
          timed(
            hyperliquid.getFundingHistory({
              coin,
              startTime: now - 24 * 3_600_000,
              endTime: now,
            }),
          ),
        ]);
        const closed = raw
          .filter((c) => c.T < now)
          .sort((a, b) => a.t - b.t)
          .slice(-count);
        const first = closed[0];
        const last = closed[closed.length - 1];
        if (!first || !last)
          throw new Error('No closed Hyperliquid candles for ' + coin + '.');
        return {
          coin,
          interval,
          network: testnet ? 'testnet' : 'mainnet',
          change: Number(last.c) / Number(first.o) - 1,
          high: Math.max(...closed.map((c) => Number(c.h))),
          low: Math.min(...closed.map((c) => Number(c.l))),
          volume: closed.reduce((sum, c) => sum + Number(c.v), 0),
          averageClose:
            closed.reduce((sum, c) => sum + Number(c.c), 0) / closed.length,
          fundingSum: funding.reduce(
            (sum, f) => sum + Number(f.fundingRate),
            0,
          ),
          fundingSamples: funding.length,
          candles: closed.map((c) => ({
            openTime: new Date(c.t).toISOString(),
            open: Number(c.o),
            high: Number(c.h),
            low: Number(c.l),
            close: Number(c.c),
            volume: Number(c.v),
          })),
        };
      },
    ),
    defineTool(
      'get_paper_portfolio',
      'Read simulated cash, holdings and equity for separate paper accounts. Set exchange to null for all exchanges.',
      z.strictObject({ exchange: exchangeSchema.nullable() }),
      async ({ exchange }) => portfolio(exchange),
    ),
    defineTool(
      'get_paper_trades',
      'Read the most recent simulated trades, newest first. Set exchange to null for all exchanges.',
      z.strictObject({
        exchange: exchangeSchema.nullable(),
        limit: z.number().int().min(1).max(100),
      }),
      async ({ exchange, limit }) => {
        const state = await load();
        return state.trades
          .filter((t) => !exchange || t.order.exchange === exchange)
          .slice(-limit)
          .reverse();
      },
    ),
    defineTool(
      'preview_paper_trade',
      'Check a simulated trade against a fresh order book and the paper account. This tool does not save the trade.',
      orderSchema,
      preview,
    ),
  ];

  if (paper) {
    tools.push(
      defineTool(
        'place_paper_trade',
        'Record a long-only simulated trade with virtual funds. Only call this tool when the user asks to record a paper trade. It cannot send an order to an exchange.',
        orderSchema,
        execute,
        true,
      ),
    );
  }

  async function exportCsv(path: string): Promise<number> {
    const state = await load();
    const cell = (v: string | number): string => {
      let s = String(v);
      if (typeof v === 'string' && /^[\s]*[=+@-]/.test(s)) s = "'" + s;
      return '"' + s.replaceAll('"', '""') + '"';
    };
    const rows: (string | number)[][] = [
      [
        'time',
        'requestId',
        'exchange',
        'market',
        'coin',
        'side',
        'quantity',
        'averagePrice',
        'value',
        'quote',
        'realisedPnl',
        'reason',
      ],
      ...state.trades.map((t) => [
        t.time,
        t.order.requestId,
        t.order.exchange,
        t.fill.market,
        t.order.coin,
        t.order.side,
        t.fill.quantity,
        t.fill.averagePrice,
        t.fill.value,
        t.fill.quote,
        t.realisedPnl,
        t.order.reason,
      ]),
    ];
    await mkdir(dirname(resolve(path)), { recursive: true });
    await writeFile(
      path,
      rows.map((r) => r.map(cell).join(',')).join('\n') + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    return state.trades.length;
  }

  return {
    tools,
    compare,
    preview,
    execute,
    portfolio,
    load,
    exportCsv,
    paper,
    testnet,
  };
}

export type App = ReturnType<typeof createApp>;
const prompts = [
  {
    name: 'compare_crypto_markets',
    description: 'Compare BTC, ETH or SOL across 10 exchanges.',
    text: 'Compare BTC across all 10 exchanges. Group the results by quote currency and report spreads and any unavailable exchanges.',
  },
  {
    name: 'review_paper_portfolio',
    description: 'Review simulated balances and recent paper trades.',
    text: 'Read my paper portfolio and the 10 most recent paper trades. Keep each exchange and quote currency separate and summarise the results.',
  },
];

function safeError(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues
      .map((i) => i.path.join('.') + ': ' + i.message)
      .join('; ');
  }
  return errorText(error);
}

export function createMcpServer(app: App): Server {
  const server = new Server(
    { name: 'chatgpt-crypto-trading-bot', version: '1.0.0' },
    {
      capabilities: { tools: {}, prompts: {} },
      instructions:
        'Read public crypto market data and manage a local paper trading account. Keep quote currencies separate. No tool sends orders to an exchange.',
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: app.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: {
        readOnlyHint: !t.write,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = app.tools.find((t) => t.name === request.params.name);
    try {
      if (!tool) throw new Error('Unknown tool: ' + request.params.name);
      const result = await tool.run(request.params.arguments ?? {});
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      return {
        content: [{ type: 'text', text: safeError(error) }],
        isError: true,
      };
    }
  });
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: prompts.map(({ name, description }) => ({ name, description })),
  }));
  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const prompt = prompts.find((p) => p.name === request.params.name);
    if (!prompt) throw new Error('Unknown prompt: ' + request.params.name);
    return {
      description: prompt.description,
      messages: [
        { role: 'user', content: { type: 'text', text: prompt.text } },
      ],
    };
  });
  return server;
}

function send(
  res: ServerResponse,
  status: number,
  message: string,
  extra: Record<string, string> = {},
) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...extra });
  res.end(JSON.stringify({ error: message }));
}

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 64 * 1024)
      throw new RequestError(413, 'Request body is too large.');
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new RequestError(400, 'Request body must be JSON.');
  }
}

function tokenMatches(header: string | undefined, token: string): boolean {
  const hash = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(hash(header ?? ''), hash('Bearer ' + token));
}

export function createHttpServer(
  app: App,
  token: string,
  allowedHosts: string[] = [],
) {
  if (token.length < 32)
    throw new Error('MCP_TOKEN must contain at least 32 characters.');
  let active = 0;
  return createServer(async (req, res) => {
    const address = req.socket.localPort;
    const host = (req.headers.host ?? '').toLowerCase();
    const local = ['127.0.0.1:' + address, 'localhost:' + address];
    if (
      ![...local, ...allowedHosts.map((h) => h.toLowerCase())].includes(host)
    ) {
      send(res, 403, 'Host is not allowed.');
      return;
    }
    if (req.headers.origin !== undefined) {
      send(res, 403, 'Browser origins are not allowed.');
      return;
    }
    if (req.url !== '/mcp') {
      send(res, 404, 'Use /mcp.');
      return;
    }
    if (!tokenMatches(req.headers.authorization, token)) {
      send(res, 401, 'A valid bearer token is required.', {
        'WWW-Authenticate': 'Bearer',
      });
      return;
    }
    if (req.method !== 'POST') {
      send(res, 405, 'Use POST.', { Allow: 'POST' });
      return;
    }
    if (active >= 8) {
      send(res, 503, 'Too many concurrent requests.');
      return;
    }
    active++;
    let mcp: Server | undefined;
    try {
      const body = await readBody(req);
      mcp = createMcpServer(app);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      const closed = new Promise<void>((done) => {
        res.once('close', done);
      });
      try {
        await mcp.connect(transport);
        await transport.handleRequest(req, res, body);
        await closed;
      } finally {
        await mcp.close();
      }
    } catch (error) {
      if (!res.headersSent) {
        send(
          res,
          error instanceof RequestError ? error.status : 500,
          error instanceof RequestError
            ? error.message
            : 'The MCP request failed.',
        );
      } else if (!res.writableEnded) {
        res.end();
      }
    } finally {
      active--;
    }
  });
}

const responseSchema = z.object({
  id: z.string(),
  status: z.string(),
  output: z.array(
    z.looseObject({
      type: z.string(),
      name: z.string().optional(),
      call_id: z.string().optional(),
      arguments: z.string().optional(),
      content: z
        .array(
          z.looseObject({
            type: z.string(),
            text: z.string().optional(),
            refusal: z.string().optional(),
          }),
        )
        .optional(),
    }),
  ),
});

export interface BotOptions {
  coin: Coin;
  model: string;
  apiKey: string;
  fetch?: typeof fetch;
}

export async function runBot(app: App, options: BotOptions) {
  const requestId = randomUUID();
  const seen = new Set<Exchange>();
  let proposal: PaperOrder | undefined;

  const proposalSchema = z.strictObject({
    exchange: exchangeSchema,
    side: z.enum(['buy', 'sell']),
    amount: orderSchema.shape.amount,
    reason: orderSchema.shape.reason,
  });
  const propose = defineTool(
    'propose_paper_trade',
    'Propose at most one simulated trade for the selected coin after reading market data from that exchange. The program checks it after you finish.',
    proposalSchema,
    async (args) => {
      if (proposal) throw new Error('Only one proposal is allowed per run.');
      if (!seen.has(args.exchange)) {
        throw new Error(
          'Read market data for the selected coin on ' +
            args.exchange +
            ' before proposing a trade.',
        );
      }
      const order: PaperOrder = { ...args, coin: options.coin, requestId };
      const checked = await app.preview(order);
      proposal = order;
      return checked;
    },
  );
  const tools = [...app.tools.filter((t) => !t.write), propose];
  const definitions = tools.map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: t.inputSchema,
    strict: true,
  }));
  const instructions = [
    'You are running a paper trading bot for ' + options.coin + '.',
    'Use tools to read current market data and the paper portfolio.',
    'You may propose one simulated buy or sell, or finish without a trade.',
    'Do not treat USD, USDT and USDC prices as identical.',
    'Explain your decision using the data returned by the tools.',
  ].join(' ');

  let input: unknown = [
    {
      role: 'user',
      content:
        'Review the current ' +
        options.coin +
        ' markets and decide whether to make a paper trade.',
    },
  ];
  let previousResponse: string | undefined;
  let calls = 0;
  const fetcher = options.fetch ?? fetch;

  for (let turn = 0; turn < 6; turn++) {
    const response = await fetcher('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + options.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: options.model,
        instructions,
        input,
        tools: definitions,
        parallel_tool_calls: false,
        store: true,
        ...(previousResponse ? { previous_response_id: previousResponse } : {}),
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(
        'The OpenAI Responses API returned HTTP ' + response.status + '.',
      );
    }
    const parsed = responseSchema.parse(await response.json());
    if (parsed.status !== 'completed') {
      throw new Error(
        'The OpenAI response ended with status ' +
          parsed.status +
          '. No paper trade was recorded.',
      );
    }
    const requested = parsed.output.filter(
      (item) => item.type === 'function_call',
    );
    if (requested.length === 0) {
      const text = parsed.output
        .filter((item) => item.type === 'message')
        .flatMap((item) => item.content ?? [])
        .map((c) => c.text ?? c.refusal ?? '')
        .filter(Boolean)
        .join('\n');
      let result: unknown = null;
      if (proposal) {
        result = app.paper
          ? await app.execute(proposal)
          : await app.preview(proposal);
      }
      return {
        coin: options.coin,
        mode: app.paper ? 'paper' : 'preview',
        text,
        result,
      };
    }
    const outputs: unknown[] = [];
    for (const call of requested) {
      calls++;
      if (calls > 12)
        throw new Error(
          'The model exceeded 12 tool calls. No paper trade was recorded.',
        );
      if (!call.call_id || !call.name || call.arguments === undefined) {
        throw new Error(
          'The OpenAI response contained an incomplete function call.',
        );
      }
      let output: unknown;
      try {
        const tool = tools.find((t) => t.name === call.name);
        if (!tool) throw new Error('Unknown tool: ' + call.name);
        const args: unknown = JSON.parse(call.arguments);
        output = await tool.run(args);
        if (
          isObject(args) &&
          args.coin === options.coin &&
          (call.name === 'compare_crypto_prices' ||
            call.name === 'get_crypto_order_book')
        ) {
          if (
            call.name === 'get_crypto_order_book' &&
            isExchange(args.exchange)
          ) {
            seen.add(args.exchange);
          } else if (isObject(output) && Array.isArray(output.markets)) {
            for (const market of output.markets) {
              if (
                isObject(market) &&
                market.ok === true &&
                isExchange(market.exchange)
              ) {
                seen.add(market.exchange);
              }
            }
          }
        }
      } catch (error) {
        output = { error: safeError(error) };
      }
      outputs.push({
        type: 'function_call_output',
        call_id: call.call_id,
        output: JSON.stringify(output),
      });
    }
    previousResponse = parsed.id;
    input = outputs;
  }
  throw new Error('The model exceeded six turns. No paper trade was recorded.');
}

function numeric(
  value: string,
  name: string,
  min: number,
  max: number,
  integer = true,
): number {
  const n = Number(value);
  if (
    !value.trim() ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  ) {
    throw new Error(
      '--' +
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

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      testnet: { type: 'boolean' },
      paper: { type: 'boolean' },
      state: { type: 'string' },
      'max-order': { type: 'string' },
      port: { type: 'string' },
      runs: { type: 'string' },
      interval: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0] ?? 'help';
  if (values.help || command === 'help') {
    const help = [
      'Usage: node chatgpt-crypto-trading-bot.mts <command> [options]',
      '  inspect [BTC|ETH|SOL]   Compare public market data',
      '  stdio                   Start the MCP server on standard input and output',
      '  http --port 8787        Start the authenticated local HTTP MCP server',
      '  bot [BTC|ETH|SOL]       Ask an OpenAI model for a preview',
      '  portfolio               Read the paper portfolio',
      '  export --out trades.csv Export paper trades',
      'Options: --testnet --paper --state FILE --max-order 100 --runs 1 --interval 300',
    ].join('\n');
    console.log(help);
    return;
  }
  const commandOptions: Record<string, string[]> = {
    inspect: ['testnet'],
    stdio: ['testnet', 'paper', 'state', 'max-order'],
    http: ['testnet', 'paper', 'state', 'max-order', 'port'],
    bot: ['testnet', 'paper', 'state', 'max-order', 'runs', 'interval'],
    portfolio: ['testnet', 'state'],
    export: ['testnet', 'state', 'out'],
  };
  if (!Object.hasOwn(commandOptions, command))
    throw new Error('Unknown command: ' + command);
  for (const key of Object.keys(values)) {
    if (!commandOptions[command]?.includes(key)) {
      throw new Error('--' + key + ' is not available for ' + command + '.');
    }
  }
  const hasCoin = command === 'inspect' || command === 'bot';
  if (positionals.length > (hasCoin ? 2 : 1))
    throw new Error('Too many arguments.');
  const coin = coinSchema.parse(positionals[1] ?? 'BTC');
  const testnet = values.testnet ?? false;
  const stateFile =
    values.state ??
    (testnet ? 'paper-account-testnet.json' : 'paper-account.json');
  if (!stateFile.trim()) throw new Error('--state must name a file.');
  const app = createApp({
    stateFile,
    testnet,
    paper: values.paper ?? false,
    maxOrder: numeric(
      values['max-order'] ?? '100',
      'max-order',
      1,
      1000,
      false,
    ),
  });
  await app.load();

  if (command === 'inspect') {
    const result = await app.compare(coin);
    console.log(JSON.stringify(result, null, 2));
    if (result.markets.every((m) => !m.ok)) process.exitCode = 1;
  } else if (command === 'stdio') {
    await createMcpServer(app).connect(new StdioServerTransport());
  } else if (command === 'http') {
    const port = numeric(values.port ?? '8787', 'port', 1, 65535);
    const hosts = (process.env.MCP_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean);
    const server = createHttpServer(app, required('MCP_TOKEN'), hosts);
    server.listen(port, '127.0.0.1', () => {
      console.error(
        'MCP server listening on http://127.0.0.1:' + port + '/mcp',
      );
    });
  } else if (command === 'portfolio') {
    console.log(JSON.stringify(await app.portfolio(null), null, 2));
  } else if (command === 'export') {
    if (!values.out) throw new Error('Add --out with a new CSV file name.');
    const count = await app.exportCsv(values.out);
    console.log('Exported ' + count + ' paper trades to ' + values.out + '.');
  } else if (command === 'bot') {
    const runs = numeric(values.runs ?? '1', 'runs', 1, 100);
    const interval = numeric(values.interval ?? '300', 'interval', 10, 86400);
    const model = required('OPENAI_MODEL');
    const apiKey = required('OPENAI_API_KEY');
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
      for (let run = 1; run <= runs && !controller.signal.aborted; run++) {
        const result = await runBot(app, { coin, model, apiKey });
        console.log(JSON.stringify(result, null, 2));
        if (run < runs && !controller.signal.aborted) {
          try {
            await sleep(interval * 1000, undefined, {
              signal: controller.signal,
            });
          } catch (error) {
            if (!controller.signal.aborted) throw error;
          }
        }
      }
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(safeError(error));
    process.exitCode = 1;
  });
}
