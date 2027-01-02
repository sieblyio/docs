import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type ResolvedAsset,
  type SubmitLimitOrderRequest,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';

const intervals = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '8h': 28_800_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
} as const;
type Interval = keyof typeof intervals;
export type Signal = 'long' | 'short' | 'none';

export interface Config {
  coins: string[];
  interval: Interval;
  fast: number;
  slow: number;
  notional: number;
  maxExposure: number;
  stop: number;
  slippage: number;
  testnet: boolean;
  execute: boolean;
}

interface Position {
  size: number;
  entry: number;
}

interface PendingOrder {
  request: SubmitLimitOrderRequest;
  clientOrderId: string;
  time: number;
}

interface MarketState {
  lastCandle: number;
  simulated: Position;
  pending?: PendingOrder;
}

interface BotEvent {
  time: string;
  coin: string;
  kind: string;
  detail: string;
  price?: number;
  size?: number;
  clientOrderId?: string;
}

interface State {
  scope: string;
  markets: Record<string, MarketState>;
  events: BotEvent[];
}

const flat = (): Position => ({ size: 0, entry: 0 });

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function decimal(value: number): string {
  return value.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
}

// #region precision
export function orderPrice(
  price: number,
  side: 'buy' | 'sell',
  szDecimals: number,
): string {
  if (!Number.isFinite(price) || price <= 0)
    throw new Error('Invalid order price.');
  const maxDecimals = Math.max(0, 6 - szDecimals);
  for (let digits = maxDecimals; digits >= 0; digits -= 1) {
    const scale = 10 ** digits;
    const scaled = Number((price * scale).toFixed(6));
    const rounded = side === 'buy' ? Math.floor(scaled) : Math.ceil(scaled);
    const candidate = rounded / scale;
    if (candidate <= 0) continue;
    const text = decimal(candidate);
    const significant = text.replace('.', '').replace(/^0+/, '').length;
    if (Number.isInteger(candidate) || significant <= 5) return text;
  }
  const fallback = side === 'buy' ? Math.floor(price) : Math.ceil(price);
  if (fallback <= 0) throw new Error('Order price is too small.');
  return String(fallback);
}

export function orderSize(size: number, szDecimals: number): string {
  const scale = 10 ** szDecimals;
  return decimal(
    Math.max(0, Math.floor(Number((size * scale).toFixed(6)))) / scale,
  );
}
// #endregion precision

// #region signals
export function normaliseCandles(
  candles: Candle[],
  now = Date.now(),
): Candle[] {
  const unique = new Map<number, Candle>();
  for (const candle of candles) {
    if (candle.T >= now) continue;
    const o = Number(candle.o);
    const c = Number(candle.c);
    if (!(o > 0) || !(c > 0) || !Number.isFinite(o + c)) {
      throw new Error('Hyperliquid returned an invalid candle.');
    }
    unique.set(candle.t, candle);
  }
  return [...unique.values()].sort((a, b) => a.t - b.t);
}

function average(candles: Candle[], end: number, period: number): number {
  let sum = 0;
  for (let i = end - period + 1; i <= end; i += 1) {
    const candle = candles[i];
    if (!candle) throw new Error('Not enough candles for the moving average.');
    sum += Number(candle.c);
  }
  return sum / period;
}

export function signalAt(
  candles: Candle[],
  end: number,
  config: Pick<Config, 'fast' | 'slow'>,
): Signal {
  if (end < config.slow) return 'none';
  const previous =
    average(candles, end - 1, config.fast) -
    average(candles, end - 1, config.slow);
  const current =
    average(candles, end, config.fast) - average(candles, end, config.slow);
  if (previous <= 0 && current > 0) return 'long';
  if (previous >= 0 && current < 0) return 'short';
  return 'none';
}

function shouldStop(position: Position, close: number, stop: number): boolean {
  if (position.size === 0 || stop === 0 || position.entry <= 0) return false;
  const change = (close - position.entry) / position.entry;
  return (position.size > 0 ? change : -change) <= -stop;
}
// #endregion signals

export interface BacktestTrade {
  coin: string;
  time: string;
  action: 'open' | 'close';
  side: 'buy' | 'sell';
  size: number;
  price: number;
  reason: string;
  closedPnl: number;
}

// #region backtest
export function backtestMarket(
  coin: string,
  candles: Candle[],
  asset: ResolvedAsset,
  config: Config,
): {
  report: Record<string, string | number | boolean>;
  trades: BacktestTrade[];
} {
  const digits = asset.szDecimals ?? 0;
  const trades: BacktestTrade[] = [];
  let position = flat();
  let closedPnl = 0;
  let turnover = 0;
  let peak = 0;
  let maxDrawdown = 0;
  let skipped = 0;
  let gaps = 0;

  function fill(
    side: 'buy' | 'sell',
    size: number,
    reference: number,
    time: number,
    reason: string,
  ): void {
    const price = Number(
      orderPrice(
        reference *
          (side === 'buy' ? 1 + config.slippage : 1 - config.slippage),
        side,
        digits,
      ),
    );
    const action = position.size === 0 ? 'open' : 'close';
    const change =
      action === 'close' ? (price - position.entry) * position.size : 0;
    if (action === 'open')
      position = { size: side === 'buy' ? size : -size, entry: price };
    else position = flat();
    closedPnl += change;
    turnover += price * size;
    trades.push({
      coin,
      time: new Date(time).toISOString(),
      action,
      side,
      size,
      price,
      reason,
      closedPnl: change,
    });
  }

  function transition(
    signal: Signal,
    reference: number,
    time: number,
    stop: boolean,
  ): void {
    const desired = signal === 'long' ? 1 : signal === 'short' ? -1 : 0;
    if (
      position.size !== 0 &&
      (stop || (desired !== 0 && Math.sign(position.size) !== desired))
    ) {
      fill(
        position.size > 0 ? 'sell' : 'buy',
        Math.abs(position.size),
        reference,
        time,
        stop ? 'stop' : 'reversal',
      );
    }
    if (position.size === 0 && desired !== 0) {
      const side = desired > 0 ? 'buy' : 'sell';
      const size = Number(orderSize(config.notional / reference, digits));
      if (size * reference < 10 || size * reference > config.maxExposure) {
        skipped += 1;
        return;
      }
      fill(side, size, reference, time, 'crossover');
    }
  }

  for (let i = 1; i < candles.length; i += 1) {
    const previous = candles[i - 1];
    const current = candles[i];
    if (!previous || !current) continue;
    if (current.t !== previous.t + intervals[config.interval]) gaps += 1;
    // The signal uses the previous closed candle and executes at this candle's open.
    const stop = shouldStop(position, Number(previous.c), config.stop);
    transition(
      signalAt(candles, i - 1, config),
      Number(current.o),
      current.t,
      stop,
    );
    const equity =
      closedPnl + (Number(current.c) - position.entry) * position.size;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  const last = candles.at(-1);
  if (last && position.size !== 0) {
    fill(
      position.size > 0 ? 'sell' : 'buy',
      Math.abs(position.size),
      Number(last.c),
      last.T,
      'end',
    );
  }
  maxDrawdown = Math.max(maxDrawdown, peak - closedPnl);
  return {
    report: {
      coin,
      candles: candles.length,
      from: candles[0] ? new Date(candles[0].t).toISOString() : '',
      to: last ? new Date(last.T).toISOString() : '',
      fills: trades.length,
      skipped,
      gaps,
      turnover: Number(turnover.toFixed(4)),
      closedPnl: Number(closedPnl.toFixed(4)),
      maxDrawdown: Number(maxDrawdown.toFixed(4)),
    },
    trades,
  };
}
// #endregion backtest

function atomicWrite(path: string, content: string): void {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  const temp = path + '.' + process.pid + '.tmp';
  writeFileSync(temp, content, { mode: 0o600 });
  renameSync(temp, path);
}

function csv(trades: BacktestTrade[]): string {
  const header: (keyof BacktestTrade)[] = [
    'coin',
    'time',
    'action',
    'side',
    'size',
    'price',
    'reason',
    'closedPnl',
  ];
  const cell = (value: string | number): string =>
    '"' + String(value).replaceAll('"', '""') + '"';
  return (
    [
      header.join(','),
      ...trades.map((trade) => header.map((key) => cell(trade[key])).join(',')),
    ].join('\n') + '\n'
  );
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[ch] ?? ch;
  });
}

async function loadCandles(
  rest: RestClient,
  coin: string,
  interval: Interval,
  count: number,
  now = Date.now(),
): Promise<Candle[]> {
  const candles = await rest.getCandles({
    coin,
    interval,
    startTime: now - (count + 1) * intervals[interval],
    endTime: now,
  });
  return normaliseCandles(
    candles.filter((c) => c.s === coin && c.i === interval),
    now,
  ).slice(-count);
}

// #region execution
export class MultiMarketBot {
  state: State;
  readonly markets = new Map<string, ResolvedAsset>();
  readonly history = new Map<string, Candle[]>();
  readonly prices = new Map<string, number>();
  halted = false;

  constructor(
    readonly config: Config,
    readonly rest: RestClient,
    readonly statePath: string,
    account = '',
  ) {
    const scope = JSON.stringify({
      network: config.testnet ? 'testnet' : 'mainnet',
      execute: config.execute,
      account: account.toLowerCase(),
      coins: [...config.coins].sort(),
      interval: config.interval,
      fast: config.fast,
      slow: config.slow,
      stop: config.stop,
    });
    if (existsSync(statePath)) {
      // State files are written only by this program. Validate the scope before reusing one.
      const saved = JSON.parse(readFileSync(statePath, 'utf8')) as State;
      if (
        saved.scope !== scope ||
        !saved.markets ||
        !Array.isArray(saved.events)
      ) {
        throw new Error(
          'The state file belongs to different bot settings. Use another --state path.',
        );
      }
      this.state = saved;
    } else {
      this.state = { scope, markets: {}, events: [] };
    }
    for (const coin of config.coins) {
      this.state.markets[coin] ??= { lastCandle: 0, simulated: flat() };
    }
  }

  save(): void {
    this.state.events = this.state.events.slice(-200);
    atomicWrite(this.statePath, JSON.stringify(this.state, null, 2) + '\n');
  }

  log(event: Omit<BotEvent, 'time'>): void {
    const entry: BotEvent = { time: new Date().toISOString(), ...event };
    this.state.events.push(entry);
    this.save();
    console.log(JSON.stringify(entry));
  }

  market(coin: string): MarketState {
    const state = this.state.markets[coin];
    if (!state) throw new Error('Unknown market: ' + coin);
    return state;
  }

  async accountPositions(): Promise<Map<string, Position>> {
    const result = new Map<string, Position>();
    if (this.config.execute) {
      const summary = await this.rest.getPerpAccountSummary();
      for (const { position } of summary.assetPositions) {
        const size = Number(position.szi);
        if (size !== 0) {
          result.set(position.coin, {
            size,
            entry: Number(position.entryPx ?? 0),
          });
        }
      }
    } else {
      for (const [coin, market] of Object.entries(this.state.markets)) {
        result.set(coin, { ...market.simulated });
      }
    }
    return result;
  }

  async recover(): Promise<boolean> {
    let ready = true;
    for (const [coin, market] of Object.entries(this.state.markets)) {
      const pending = market.pending;
      if (!pending) continue;
      const found = await this.rest.getOrderStatus({
        oid: pending.clientOrderId,
      });
      if (found.status === 'unknownOid') {
        ready = false;
        console.error(
          coin +
            ': order ' +
            pending.clientOrderId +
            ' is still unknown. The bot will not resend it.',
        );
        continue;
      }
      const status = found.order.status;
      const terminal =
        status === 'filled' ||
        status === 'canceled' ||
        status === 'iocCancelRejected' ||
        status.endsWith('Canceled') ||
        status.endsWith('Rejected');
      if (!terminal) {
        ready = false;
        console.error(
          coin +
            ': order status is ' +
            status +
            '. Check the account before continuing.',
        );
        continue;
      }
      delete market.pending;
      this.halted = true;
      this.log({
        coin,
        kind: 'recovered',
        detail:
          'Order ' +
          status +
          '. Remaining actions for that signal were not sent.',
        clientOrderId: pending.clientOrderId,
      });
    }
    return ready;
  }

  async submit(
    coin: string,
    position: Position,
    side: 'buy' | 'sell',
    size: string,
    price: string,
    reduceOnly: boolean,
  ): Promise<Position | null> {
    const market = this.market(coin);
    const clientOrderId = '0x' + randomBytes(16).toString('hex');
    const request: SubmitLimitOrderRequest = {
      symbol: coin,
      side,
      size,
      price,
      timeInForce: 'IOC',
      reduceOnly,
      clientOrderId,
    };
    if (!this.config.execute) {
      this.log({
        coin,
        kind: 'simulated',
        detail: side + (reduceOnly ? ' reduce-only close' : ' open'),
        price: Number(price),
        size: Number(size),
        clientOrderId,
      });
      return this.applyFill(coin, position, side, Number(size), Number(price));
    }
    market.pending = { request, clientOrderId, time: Date.now() };
    this.save();
    console.log(
      coin +
        ': sending ' +
        side +
        ' ' +
        size +
        ', client order ID ' +
        clientOrderId,
    );
    let response;
    try {
      response = await this.rest.submitLimitOrder(request);
    } catch (error) {
      this.halted = true;
      this.log({
        coin,
        kind: 'uncertain',
        detail: message(error),
        clientOrderId,
      });
      throw error;
    }
    if (response.status !== 'ok') {
      delete market.pending;
      this.halted = true;
      this.log({
        coin,
        kind: 'rejected',
        detail: JSON.stringify(response.response),
        clientOrderId,
      });
      return null;
    }
    const status = response.response.data.statuses[0];
    if (!status) {
      this.halted = true;
      throw new Error(
        'The exchange returned no order status. Run check before restarting.',
      );
    }
    if ('error' in status) {
      delete market.pending;
      this.halted = true;
      this.log({ coin, kind: 'rejected', detail: status.error, clientOrderId });
      return null;
    }
    if ('resting' in status) {
      this.halted = true;
      this.log({
        coin,
        kind: 'uncertain',
        detail: 'Unexpected resting order ' + status.resting.oid,
        clientOrderId,
      });
      return null;
    }
    const filled = Number(status.filled.totalSz);
    const averagePrice = Number(status.filled.avgPx);
    delete market.pending;
    const next = this.applyFill(coin, position, side, filled, averagePrice);
    this.log({
      coin,
      kind: 'filled',
      detail: side + (reduceOnly ? ' reduce-only close' : ' open'),
      price: averagePrice,
      size: filled,
      clientOrderId,
    });
    if (Math.abs(filled - Number(size)) > 1e-10) {
      this.halted = true;
      this.log({
        coin,
        kind: 'halted',
        detail: 'Partial fill. Check the position before restarting.',
      });
      return null;
    }
    return next;
  }

  applyFill(
    coin: string,
    position: Position,
    side: 'buy' | 'sell',
    size: number,
    price: number,
  ): Position {
    const nextSize = Number(
      decimal(position.size + (side === 'buy' ? size : -size)),
    );
    const next: Position =
      nextSize === 0
        ? flat()
        : {
            size: nextSize,
            entry: position.size === 0 ? price : position.entry,
          };
    if (!this.config.execute) this.market(coin).simulated = next;
    return next;
  }

  async processCandle(
    coin: string,
    candles: Candle[],
    end: number,
  ): Promise<void> {
    const candle = candles[end];
    if (!candle) return;
    const market = this.market(coin);
    if (candle.t <= market.lastCandle) return;
    const signal = signalAt(candles, end, this.config);
    const close = Number(candle.c);
    const positions = await this.accountPositions();
    let position = positions.get(coin) ?? flat();
    const stop = shouldStop(position, close, this.config.stop);

    // Record the candle before sending orders so a restart cannot repeat this signal.
    market.lastCandle = candle.t;
    this.save();
    if (signal === 'none' && !stop) return;
    const desired = signal === 'long' ? 1 : signal === 'short' ? -1 : 0;
    const asset = this.markets.get(coin);
    if (!asset) throw new Error('Missing asset metadata for ' + coin);
    const digits = asset.szDecimals ?? 0;
    this.log({
      coin,
      kind: 'signal',
      detail: stop ? 'stop' + (signal === 'none' ? '' : ', ' + signal) : signal,
      price: close,
    });

    if (
      position.size !== 0 &&
      (stop || (desired !== 0 && Math.sign(position.size) !== desired))
    ) {
      const side = position.size > 0 ? 'sell' : 'buy';
      const price = orderPrice(
        close *
          (side === 'buy'
            ? 1 + this.config.slippage
            : 1 - this.config.slippage),
        side,
        digits,
      );
      const closed = await this.submit(
        coin,
        position,
        side,
        orderSize(Math.abs(position.size), digits),
        price,
        true,
      );
      if (!closed) return;
      position = closed;
      if (position.size !== 0) return;
    }
    if (position.size !== 0 || desired === 0) return;

    const side = desired > 0 ? 'buy' : 'sell';
    const price = orderPrice(
      close *
        (side === 'buy' ? 1 + this.config.slippage : 1 - this.config.slippage),
      side,
      digits,
    );
    const size = orderSize(this.config.notional / Number(price), digits);
    const value = Number(size) * Number(price);
    if (value < 10) {
      this.log({
        coin,
        kind: 'skipped',
        detail: 'Order value is below 10 USDC.',
      });
      return;
    }
    const current = await this.accountPositions();
    let exposure = 0;
    if (this.config.execute) {
      const summary = await this.rest.getPerpAccountSummary();
      for (const { position: p } of summary.assetPositions)
        exposure += Math.abs(Number(p.positionValue));
      const open = await this.rest.getOpenOrders();
      for (const order of open) {
        exposure += Math.abs(Number(order.sz) * Number(order.limitPx));
      }
    } else {
      for (const [name, p] of current) {
        exposure +=
          Math.abs(p.size) * (this.prices.get(name) ?? this.lastPrice(name));
      }
    }
    if (
      !Number.isFinite(exposure) ||
      exposure + value > this.config.maxExposure
    ) {
      this.log({
        coin,
        kind: 'skipped',
        detail: 'Order would exceed --max-exposure.',
      });
      return;
    }
    await this.submit(coin, position, side, size, price, false);
  }

  lastPrice(coin: string): number {
    const last = this.history.get(coin)?.at(-1);
    return this.prices.get(coin) ?? Number(last?.c ?? 0);
  }

  async synchronise(coin: string, initial = false): Promise<void> {
    const count = Math.min(4500, this.config.slow + 100);
    const candles = await loadCandles(
      this.rest,
      coin,
      this.config.interval,
      count,
    );
    const market = this.market(coin);
    const latest = candles.at(-1);
    if (!latest || candles.length <= this.config.slow) {
      throw new Error('Not enough closed candles for ' + coin + '.');
    }
    this.history.set(coin, candles);
    if (!this.prices.has(coin)) this.prices.set(coin, Number(latest.c));
    if (market.lastCandle === 0) {
      market.lastCandle = latest.t;
      this.save();
      return;
    }
    if (latest.t <= market.lastCandle) return;
    const lastIndex = candles.length - 1;
    const previous = this.market(coin).lastCandle;
    if (latest.t !== previous + intervals[this.config.interval] || initial) {
      // Do not execute a backlog of old signals after downtime or a connection gap.
      this.log({
        coin,
        kind: 'resynchronised',
        detail:
          'Skipped older candles; checking only the latest closed candle.',
      });
    }
    if (Date.now() - latest.T > 2 * intervals[this.config.interval]) {
      market.lastCandle = latest.t;
      this.log({
        coin,
        kind: 'skipped',
        detail: 'Latest candle is too old to act on.',
      });
      return;
    }
    await this.processCandle(coin, candles, lastIndex);
  }
}
// #endregion execution

function positive(value: string, name: string, allowZero = false): number {
  const n = Number(value);
  if (
    value.trim() === '' ||
    !Number.isFinite(n) ||
    n < 0 ||
    (!allowZero && n === 0)
  ) {
    throw new Error(
      '--' +
        name +
        ' must be a ' +
        (allowZero ? 'non-negative' : 'positive') +
        ' number.',
    );
  }
  return n;
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      coins: { type: 'string', default: 'BTC,ETH,SOL' },
      interval: { type: 'string', default: '5m' },
      fast: { type: 'string', default: '9' },
      slow: { type: 'string', default: '21' },
      notional: { type: 'string', default: '25' },
      'max-exposure': { type: 'string', default: '100' },
      stop: { type: 'string', default: '0.03' },
      slippage: { type: 'string', default: '0.005' },
      bars: { type: 'string', default: '500' },
      csv: { type: 'string' },
      json: { type: 'string' },
      state: { type: 'string' },
      serve: { type: 'boolean', default: false },
      port: { type: 'string', default: '8787' },
      seconds: { type: 'string' },
      mainnet: { type: 'boolean', default: false },
      execute: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0] ?? 'backtest';
  if (
    positionals.length > 1 ||
    !['backtest', 'run', 'check'].includes(command)
  ) {
    throw new Error('Use backtest, run or check.');
  }
  const intervalName = values.interval;
  if (!Object.prototype.hasOwnProperty.call(intervals, intervalName)) {
    throw new Error(
      'Unsupported --interval. Use ' + Object.keys(intervals).join(', ') + '.',
    );
  }
  const interval = intervalName as Interval;
  const coins = [
    ...new Set(values.coins.split(',').map((c) => c.trim().toUpperCase())),
  ];
  if (coins.some((c) => !/^[A-Z0-9]+$/.test(c)) || coins.length > 10) {
    throw new Error(
      'Use 1 to 10 main Hyperliquid perpetual markets, such as BTC,ETH.',
    );
  }
  const config: Config = {
    coins,
    interval,
    fast: positive(values.fast, 'fast'),
    slow: positive(values.slow, 'slow'),
    notional: positive(values.notional, 'notional'),
    maxExposure: positive(values['max-exposure'], 'max-exposure'),
    stop: positive(values.stop, 'stop', true),
    slippage: positive(values.slippage, 'slippage', true),
    testnet: !values.mainnet,
    execute: values.execute,
  };
  if (
    !Number.isInteger(config.fast) ||
    !Number.isInteger(config.slow) ||
    config.fast >= config.slow ||
    config.slow > 500
  ) {
    throw new Error(
      '--fast and --slow must be integers with fast < slow <= 500.',
    );
  }
  if (config.stop >= 1 || config.slippage > 0.05) {
    throw new Error(
      '--stop must be below 1 and --slippage must be at most 0.05.',
    );
  }
  if (command === 'backtest' && config.execute) {
    throw new Error('Backtests never send orders. Remove --execute.');
  }
  if (command === 'check') config.execute = true;

  const outputPaths = [values.csv, values.json]
    .filter((p): p is string => p !== undefined)
    .map((p) => resolve(p));
  if (new Set(outputPaths).size !== outputPaths.length)
    throw new Error('Use different paths for --csv and --json.');
  for (const path of outputPaths) {
    if (existsSync(path))
      throw new Error('Output file already exists: ' + path);
  }
  const account = process.env.HYPERLIQUID_ACCOUNT_ADDRESS ?? '';
  const privateKey = process.env.HYPERLIQUID_API_WALLET_KEY ?? '';
  if (config.execute) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(account))
      throw new Error(
        'Set HYPERLIQUID_ACCOUNT_ADDRESS to your account address.',
      );
    if (command === 'run' && !privateKey)
      throw new Error('Set HYPERLIQUID_API_WALLET_KEY to send orders.');
  }
  const rest = new RestClient({
    testnet: config.testnet,
    ...(config.execute ? { accountAddress: account } : {}),
    ...(config.execute && command === 'run' ? { privateKey } : {}),
  });

  const assets = new Map<string, ResolvedAsset>();
  if (command !== 'check') {
    for (const coin of coins) {
      const asset = await rest.resolveAsset(coin);
      if (asset.kind !== 'perp')
        throw new Error(coin + ' is not a main perpetual market.');
      assets.set(coin, asset);
    }
  }

  if (command === 'backtest') {
    const bars = positive(values.bars, 'bars');
    if (!Number.isInteger(bars) || bars <= config.slow || bars > 4500) {
      throw new Error(
        '--bars must be an integer greater than --slow and at most 4500.',
      );
    }
    const reports: Record<string, string | number | boolean>[] = [];
    const trades: BacktestTrade[] = [];
    const now = Date.now();
    for (const coin of coins) {
      const asset = assets.get(coin);
      if (!asset) throw new Error('Missing asset: ' + coin);
      const candles = await loadCandles(rest, coin, interval, bars, now);
      const result = backtestMarket(coin, candles, asset, config);
      reports.push(result.report);
      trades.push(...result.trades);
    }
    console.log(
      'Network: ' +
        (config.testnet ? 'Testnet' : 'Mainnet') +
        '. Historical backtest; no orders sent.',
    );
    console.table(reports);
    if (values.csv) writeFileSync(values.csv, csv(trades), { flag: 'wx' });
    if (values.json)
      writeFileSync(
        values.json,
        JSON.stringify({ config, reports, trades }, null, 2) + '\n',
        {
          flag: 'wx',
        },
      );
    return;
  }

  const statePath = resolve(
    values.state ??
      'hyperliquid-bot-' +
        (config.testnet ? 'testnet' : 'mainnet') +
        '-' +
        (config.execute ? 'orders' : 'dry-run') +
        '.json',
  );
  if (command === 'check' && !existsSync(statePath))
    throw new Error('State file does not exist: ' + statePath);
  mkdirSync(dirname(statePath), { recursive: true });
  const lockPath = statePath + '.lock';
  const lock = openSync(lockPath, 'wx', 0o600);
  writeFileSync(lock, String(process.pid));
  closeSync(lock);

  let stream: WebsocketClient | undefined;
  let server: Server | undefined;
  let poll: NodeJS.Timeout | undefined;
  let duration: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();
  let startup = Promise.resolve();
  let stopping = false;
  try {
    const bot = new MultiMarketBot(
      config,
      rest,
      statePath,
      config.execute ? account : '',
    );
    if (command === 'check') {
      const ready = await bot.recover();
      console.log(
        ready
          ? 'No unresolved orders remain. Review the account before restarting.'
          : 'Unresolved orders remain.',
      );
      if (!ready) process.exitCode = 1;
      for (const [coin, market] of Object.entries(bot.state.markets)) {
        if (market.pending)
          console.log(JSON.stringify({ coin, pending: market.pending }));
      }
      return;
    }
    for (const [coin, asset] of assets) bot.markets.set(coin, asset);
    bot.save();
    if (Object.values(bot.state.markets).some((m) => m.pending)) {
      throw new Error(
        'An order result is unresolved. Run the check command with the same settings.',
      );
    }

    await new Promise<void>((done, reject) => {
      const ws = new WebsocketClient({ testnet: config.testnet });
      stream = ws;
      let ready = false;
      const dirty = new Set<string>();

      function enqueue(task: () => Promise<void>): void {
        queue = queue
          .then(async () => {
            if (stopping || bot.halted) return;
            await task();
            if (bot.halted) finish(1);
          })
          .catch((error: unknown) => {
            console.error(message(error));
            finish(1);
          });
      }

      let finished = false;
      const onSignal = () => finish(0);
      function finish(code: number): void {
        if (finished) return;
        finished = true;
        stopping = true;
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
        if (code === 0) done();
        else
          reject(
            new Error(
              'Bot stopped. Review its output and state file before restarting.',
            ),
          );
      }
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);

      function schedule(coin: string): void {
        if (dirty.has(coin)) return;
        dirty.add(coin);
        enqueue(async () => {
          dirty.delete(coin);
          await bot.synchronise(coin);
        });
      }

      ws.on('exception', (event) => console.error('WebSocket error:', event));
      ws.on('reconnecting', () => console.error('WebSocket reconnecting.'));
      ws.on('reconnected', () => {
        if (ready) for (const coin of coins) schedule(coin);
      });
      ws.on('message', (event) => {
        if (stopping || event.channel !== 'candle') return;
        const candle = event.data;
        if (!assets.has(candle.s) || candle.i !== interval) return;
        const price = Number(candle.c);
        if (Number.isFinite(price) && price > 0)
          bot.prices.set(candle.s, price);
        const market = bot.market(candle.s);
        if (ready && candle.t > market.lastCandle + intervals[interval] - 1) {
          // Refresh once for each newly observed interval.
          const key = candle.s + ':' + candle.t;
          if (!seen.has(key)) {
            seen.add(key);
            if (seen.size > 100) {
              const first = seen.values().next().value;
              if (first !== undefined) seen.delete(first);
            }
            schedule(candle.s);
          }
        }
      });
      const seen = new Set<string>();

      startup = (async () => {
        const subscriptions: WebsocketSubscription[] = coins.map((coin) => ({
          type: 'candle',
          coin,
          interval,
        }));
        await ws.subscribe(subscriptions);
        for (const coin of coins) {
          if (stopping) return;
          await bot.synchronise(coin, true);
          if (bot.halted) throw new Error('Bot halted during startup.');
        }
        ready = true;
        if (values.serve) {
          const port = positive(values.port, 'port');
          if (!Number.isInteger(port) || port > 65535)
            throw new Error('Invalid --port.');
          server = createServer((req, res) => {
            const host = req.headers.host;
            if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
              res.writeHead(403).end('Forbidden');
              return;
            }
            if (req.method !== 'GET') {
              res.writeHead(405).end('Method not allowed');
              return;
            }
            const view = {
              network: config.testnet ? 'Testnet' : 'Mainnet',
              mode: config.execute ? 'Sending orders' : 'Dry run',
              halted: bot.halted,
              markets: coins.map((coin) => ({
                coin,
                price: bot.lastPrice(coin),
                lastCandle: bot.market(coin).lastCandle,
                simulatedPosition: config.execute
                  ? null
                  : bot.market(coin).simulated,
                pendingOrder: bot.market(coin).pending?.clientOrderId ?? null,
              })),
              events: bot.state.events.slice(-50).reverse(),
            };
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            if (req.url === '/api/status') {
              res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
              });
              res.end(JSON.stringify(view));
              return;
            }
            if (req.url !== '/') {
              res.writeHead(404).end('Not found');
              return;
            }
            const marketRows = view.markets
              .map(
                (m) =>
                  '<tr><td>' +
                  escapeHtml(m.coin) +
                  '</td><td>' +
                  escapeHtml(m.price) +
                  '</td><td>' +
                  escapeHtml(
                    m.lastCandle ? new Date(m.lastCandle).toISOString() : '',
                  ) +
                  '</td><td>' +
                  escapeHtml(
                    m.simulatedPosition ? m.simulatedPosition.size : '',
                  ) +
                  '</td></tr>',
              )
              .join('');
            const eventRows = view.events
              .map(
                (e) =>
                  '<tr><td>' +
                  escapeHtml(e.time) +
                  '</td><td>' +
                  escapeHtml(e.coin) +
                  '</td><td>' +
                  escapeHtml(e.kind) +
                  '</td><td>' +
                  escapeHtml(e.detail) +
                  '</td></tr>',
              )
              .join('');
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Security-Policy':
                "default-src 'none'; style-src 'unsafe-inline'",
            });
            res.end(
              '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta http-equiv="refresh" content="5">' +
                '<title>Hyperliquid trading bot</title><style>body{font:16px system-ui;margin:2rem}table{border-collapse:collapse;width:100%;margin-bottom:2rem}td,th{border:1px solid #ccc;padding:.4rem;text-align:left}</style>' +
                '<h1>Hyperliquid trading bot</h1><p>' +
                escapeHtml(view.network + ', ' + view.mode) +
                '</p>' +
                '<table><tr><th>Market</th><th>Price</th><th>Last processed candle (UTC)</th><th>Simulated position</th></tr>' +
                marketRows +
                '</table>' +
                '<h2>Recent events</h2><table><tr><th>Time (UTC)</th><th>Market</th><th>Event</th><th>Details</th></tr>' +
                eventRows +
                '</table></html>',
            );
          });
          await new Promise<void>((ok, fail) => {
            if (!server) return fail(new Error('Dashboard server missing.'));
            server.once('error', fail);
            server.listen(port, '127.0.0.1', () => ok());
          });
          console.log('Dashboard: http://127.0.0.1:' + port);
        }
        console.log(
          'Running on ' +
            (config.testnet ? 'Testnet' : 'Mainnet') +
            ': ' +
            coins.join(', ') +
            '. Mode: ' +
            (config.execute ? 'sending orders' : 'dry run') +
            '.',
        );
        if (stopping) return;
        // Retry a closed-candle download up to three times if the stream missed it.
        const attemptsByKey = new Map<string, number>();
        poll = setInterval(() => {
          const now = Date.now();
          for (const coin of coins) {
            const expected =
              Math.floor(now / intervals[interval]) * intervals[interval] -
              intervals[interval];
            if (
              bot.market(coin).lastCandle < expected &&
              now % intervals[interval] > 3000
            ) {
              const key = coin + ':' + expected;
              const attempts = (attemptsByKey.get(key) ?? 0) + 1;
              attemptsByKey.set(key, attempts);
              if (attemptsByKey.size > 100) {
                const first = attemptsByKey.keys().next().value;
                if (first !== undefined) attemptsByKey.delete(first);
              }
              if (attempts <= 3) schedule(coin);
            }
          }
        }, 15_000);
        if (values.seconds !== undefined) {
          const seconds = positive(values.seconds, 'seconds');
          duration = setTimeout(() => finish(0), seconds * 1000);
        }
      })().catch((error: unknown) => {
        console.error(message(error));
        finish(1);
      });
    });
  } finally {
    stopping = true;
    if (poll) clearInterval(poll);
    if (duration) clearTimeout(duration);
    stream?.closeAll();
    await startup;
    await queue;
    if (server) {
      const active = server;
      await new Promise<void>((done) => {
        active.close(() => done());
        active.closeAllConnections();
      });
    }
    unlinkSync(lockPath);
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
