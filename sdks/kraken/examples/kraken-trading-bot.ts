import { randomUUID } from 'node:crypto';
import { closeSync, openSync, writeFileSync, renameSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  SpotClient,
  WebsocketClient,
  WS_KEY_MAP,
  type SpotAssetPair,
  type SpotExtendedBalance,
  type SpotSubmitOrderParams,
} from '@siebly/kraken-api';

export interface Instruction {
  pair: string;
  side: 'buy' | 'sell';
  volume: number;
  triggerPrice?: number;
}

export interface Market {
  key: string;
  rules: SpotAssetPair;
  wsSymbol: string;
}

export interface Quote {
  bid: number;
  ask: number;
  at: number;
}

export interface SavedOrder {
  index: number;
  clientOrderId: string;
  orderId?: string;
  pair: string;
  side: 'buy' | 'sell';
  price: string;
  volume: string;
  status: string;
  filledVolume?: string;
}

const SCALE = 100_000_000n;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function decimalUnits(value: string | number): bigint {
  const text = String(value);
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(text);
  if (!match)
    throw new Error('Expected a non-negative decimal with up to 8 places.');
  return BigInt(match[1]!) * SCALE + BigInt((match[2] ?? '').padEnd(8, '0'));
}

function formatUnits(units: bigint, decimals: number): string {
  const whole = units / SCALE;
  const fraction = String(units % SCALE)
    .padStart(8, '0')
    .slice(0, decimals);
  return decimals > 0 ? whole + '.' + fraction : String(whole);
}

export function parseInstructions(value: unknown): Instruction[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 10) {
    throw new Error(
      'The orders file must contain an array of 1 to 10 instructions.',
    );
  }
  return value.map((item: unknown, index) => {
    if (!isRecord(item)) throw new Error('Invalid instruction ' + index);
    const { pair, side, volume, triggerPrice } = item;
    if (typeof pair !== 'string' || !/^[A-Z0-9]+$/.test(pair)) {
      throw new Error('Instruction ' + index + ': use a pair such as XBTUSD.');
    }
    if (side !== 'buy' && side !== 'sell') {
      throw new Error('Instruction ' + index + ': side must be buy or sell.');
    }
    if (typeof volume !== 'number' || !Number.isFinite(volume) || volume <= 0) {
      throw new Error(
        'Instruction ' + index + ': volume must be a positive number.',
      );
    }
    if (decimalUnits(volume) <= 0n) throw new Error('Volume is too small.');
    if (
      triggerPrice !== undefined &&
      (typeof triggerPrice !== 'number' ||
        !Number.isFinite(triggerPrice) ||
        triggerPrice <= 0)
    ) {
      throw new Error(
        'Instruction ' + index + ': triggerPrice must be positive.',
      );
    }
    const instruction: Instruction = { pair, side, volume };
    if (typeof triggerPrice === 'number')
      instruction.triggerPrice = triggerPrice;
    return instruction;
  });
}

export function resultOf<T>(response: { error: string[]; result: T }): T {
  if (response.error.length > 0) {
    throw new Error('Kraken API error: ' + response.error.join('; '));
  }
  return response.result;
}

export async function loadMarkets(
  client: SpotClient,
  instructions: Instruction[],
): Promise<Map<string, Market>> {
  const pairs = [...new Set(instructions.map((i) => i.pair))];
  const data = resultOf(await client.getAssetPairs({ pair: pairs.join(',') }));
  const markets = new Map<string, Market>();
  for (const pair of pairs) {
    const found = Object.entries(data).find(
      ([key, rules]) =>
        key === pair ||
        rules.altname === pair ||
        (pair === 'BTCUSD' && rules.altname === 'XBTUSD'),
    );
    if (!found) throw new Error('Kraken returned no rules for ' + pair);
    const [key, rules] = found;
    if (rules.status !== undefined && rules.status !== 'online') {
      throw new Error(pair + ' is ' + rules.status);
    }
    if (!rules.wsname) throw new Error('No WebSocket symbol for ' + pair);
    markets.set(pair, {
      key,
      rules,
      wsSymbol: rules.wsname
        .replace(/^XBT\//, 'BTC/')
        .replace(/^XDG\//, 'DOGE/'),
    });
  }
  return markets;
}

export function marketFor(markets: Map<string, Market>, pair: string): Market {
  const market = markets.get(pair);
  if (!market) throw new Error('Missing market ' + pair);
  return market;
}

export async function restQuotes(
  client: SpotClient,
  markets: Map<string, Market>,
): Promise<Map<string, Quote>> {
  const keys = [...new Set([...markets.values()].map((m) => m.key))];
  const data = resultOf(await client.getTicker({ pair: keys.join(',') }));
  const quotes = new Map<string, Quote>();
  for (const [pair, market] of markets) {
    const ticker = data[market.key];
    const bid = Number(ticker?.b[0]);
    const ask = Number(ticker?.a[0]);
    if (!(bid > 0) || !(ask > 0) || !Number.isFinite(bid + ask)) {
      throw new Error('No bid or ask for ' + pair);
    }
    quotes.set(market.key, { bid, ask, at: Date.now() });
  }
  return quotes;
}

export function triggered(instruction: Instruction, quote: Quote): boolean {
  if (instruction.triggerPrice === undefined) return true;
  return instruction.side === 'buy'
    ? quote.ask <= instruction.triggerPrice
    : quote.bid >= instruction.triggerPrice;
}

export function buildOrder(
  instruction: Instruction,
  market: Market,
  quote: Quote,
  maxValue: number,
): SpotSubmitOrderParams {
  const { rules } = market;
  if (
    rules.lot_decimals < 0 ||
    rules.lot_decimals > 8 ||
    rules.pair_decimals < 0 ||
    rules.pair_decimals > 8
  ) {
    throw new Error('Unsupported precision for ' + instruction.pair);
  }
  const lot = 10n ** BigInt(8 - rules.lot_decimals);
  const tick = rules.tick_size
    ? decimalUnits(Number(rules.tick_size).toFixed(8))
    : 10n ** BigInt(8 - rules.pair_decimals);
  if (tick <= 0n) throw new Error('Invalid tick size.');

  const rawVolume = decimalUnits(instruction.volume);
  const volume = (rawVolume / lot) * lot;
  const rawPrice = decimalUnits(
    (instruction.side === 'buy' ? quote.bid : quote.ask).toFixed(8),
  );
  let price = (rawPrice / tick) * tick;
  if (instruction.side === 'sell' && price < rawPrice) price += tick;

  const priceNumber = Number(price) / Number(SCALE);
  const volumeNumber = Number(volume) / Number(SCALE);
  const value = priceNumber * volumeNumber;
  if (volumeNumber < Number(rules.ordermin) || volume === 0n) {
    throw new Error(
      instruction.pair + ': minimum order volume is ' + rules.ordermin,
    );
  }
  if (value < Number(rules.costmin ?? 0)) {
    throw new Error(
      instruction.pair + ': minimum order value is ' + rules.costmin,
    );
  }
  if (value > maxValue) {
    throw new Error(
      instruction.pair +
        ': order value ' +
        value.toFixed(2) +
        ' exceeds the limit of ' +
        maxValue +
        ' ' +
        rules.quote,
    );
  }

  const order: SpotSubmitOrderParams = {
    pair: market.key,
    type: instruction.side,
    ordertype: 'limit',
    price: formatUnits(price, rules.pair_decimals),
    volume: formatUnits(volume, rules.lot_decimals),
    oflags: 'post',
    timeinforce: 'GTC',
    cl_ord_id: randomUUID().replaceAll('-', ''),
    validate: true,
  };
  return order;
}

export function checkBalances(
  balances: SpotExtendedBalance,
  requirements: Map<string, number>,
): void {
  for (const [asset, required] of requirements) {
    const balance = balances[asset];
    const available = balance
      ? Number(balance.balance) +
        Number(balance.credit ?? 0) -
        Number(balance.credit_used ?? 0) -
        Number(balance.hold_trade ?? 0)
      : 0;
    if (!Number.isFinite(available) || available < required) {
      throw new Error(
        'Insufficient available ' +
          asset +
          ': need ' +
          required +
          ', have ' +
          available,
      );
    }
  }
}

export function requirement(
  order: SpotSubmitOrderParams,
  market: Market,
): [string, number] {
  return order.type === 'buy'
    ? [market.rules.quote, Number(order.price) * Number(order.volume)]
    : [market.rules.base, Number(order.volume)];
}

function authenticated(): SpotClient {
  const apiKey = process.env.KRAKEN_API_KEY;
  const apiSecret = process.env.KRAKEN_API_SECRET;
  if (!apiKey || !apiSecret) {
    throw new Error('Set KRAKEN_API_KEY and KRAKEN_API_SECRET.');
  }
  return new SpotClient({ apiKey, apiSecret });
}

function save(path: string, orders: SavedOrder[]): void {
  const temp = path + '.' + process.pid + '.tmp';
  writeFileSync(temp, JSON.stringify(orders, null, 2) + '\n', { mode: 0o600 });
  renameSync(temp, path);
}

async function loadState(path: string): Promise<SavedOrder[] | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return undefined;
    throw error;
  }
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error('Invalid state file ' + path);
  return data.map((item: unknown) => {
    if (
      !isRecord(item) ||
      typeof item.index !== 'number' ||
      typeof item.clientOrderId !== 'string' ||
      typeof item.pair !== 'string' ||
      (item.side !== 'buy' && item.side !== 'sell') ||
      typeof item.price !== 'string' ||
      typeof item.volume !== 'string' ||
      typeof item.status !== 'string' ||
      (item.orderId !== undefined && typeof item.orderId !== 'string') ||
      (item.filledVolume !== undefined && typeof item.filledVolume !== 'string')
    ) {
      throw new Error('Invalid order in state file ' + path);
    }
    const saved: SavedOrder = {
      index: item.index,
      clientOrderId: item.clientOrderId,
      pair: item.pair,
      side: item.side,
      price: item.price,
      volume: item.volume,
      status: item.status,
    };
    if (typeof item.orderId === 'string') saved.orderId = item.orderId;
    if (typeof item.filledVolume === 'string')
      saved.filledVolume = item.filledVolume;
    return saved;
  });
}

export async function refreshOrders(
  client: SpotClient,
  orders: SavedOrder[],
  statePath: string,
): Promise<void> {
  const known = orders.filter((o) => o.orderId);
  if (known.length > 0) {
    const data = resultOf(
      await client.getOrders({ txid: known.map((o) => o.orderId).join(',') }),
    );
    for (const saved of known) {
      const order = saved.orderId ? data[saved.orderId] : undefined;
      if (order) {
        saved.status = order.status;
        saved.filledVolume = order.vol_exec;
      }
    }
  }
  for (const saved of orders.filter((o) => !o.orderId)) {
    const open = resultOf(
      await client.getOpenOrders({ cl_ord_id: saved.clientOrderId }),
    );
    let found = Object.entries(open.open).find(
      ([, order]) => order.cl_ord_id === saved.clientOrderId,
    );
    if (!found) {
      const closed = resultOf(
        await client.getClosedOrders({ cl_ord_id: saved.clientOrderId }),
      );
      found = Object.entries(closed.closed).find(
        ([, order]) => order.cl_ord_id === saved.clientOrderId,
      );
    }
    if (found) {
      saved.orderId = found[0];
      saved.status = found[1].status;
      saved.filledVolume = found[1].vol_exec;
    }
  }
  save(statePath, orders);
}

function terminal(status: string): boolean {
  return ['closed', 'canceled', 'expired'].includes(status);
}

export async function cancelOwnOrders(
  client: SpotClient,
  orders: SavedOrder[],
  statePath: string,
): Promise<void> {
  await refreshOrders(client, orders, statePath);
  for (const saved of orders) {
    if (terminal(saved.status)) continue;
    if (!saved.orderId) {
      throw new Error(
        'Cannot resolve client order ID ' +
          saved.clientOrderId +
          '. Inspect the order history on Kraken before starting another run.',
      );
    }
    resultOf(await client.cancelOrder({ txid: saved.orderId }));
  }
  if (orders.length > 0) await refreshOrders(client, orders, statePath);
}

export interface RunOptions {
  mode: 'watch' | 'live';
  seconds: number;
  maxValue: number;
  statePath: string;
  client: SpotClient;
}

export async function runStream(
  instructions: Instruction[],
  markets: Map<string, Market>,
  options: RunOptions,
): Promise<void> {
  const ws = new WebsocketClient({});
  const quotes = new Map<string, Quote>();
  const done = new Set<number>();
  const saved: SavedOrder[] = [];
  let stopping = false;
  let failure: unknown;
  let processing = Promise.resolve();

  const stop = () => {
    stopping = true;
  };

  async function execute(index: number, instruction: Instruction) {
    const market = marketFor(markets, instruction.pair);
    const quote = quotes.get(market.key);
    if (!quote || Date.now() - quote.at > 10_000 || stopping) return;
    if (!triggered(instruction, quote)) return;

    const order = buildOrder(instruction, market, quote, options.maxValue);
    done.add(index);
    if (options.mode === 'watch') {
      console.log('Triggered in watch mode. No order sent.', order);
      return;
    }

    const balances = resultOf(await options.client.getExtendedBalance());
    const [asset, amount] = requirement(order, market);
    checkBalances(balances, new Map([[asset, amount]]));

    // A slow balance request must not cause an order at an outdated price.
    const latest = quotes.get(market.key);
    if (
      !latest ||
      Date.now() - latest.at > 10_000 ||
      !triggered(instruction, latest)
    ) {
      done.delete(index);
      return;
    }
    if (stopping) return;
    const current = buildOrder(instruction, market, latest, options.maxValue);
    current.validate = false;
    const [currentAsset, currentAmount] = requirement(current, market);
    checkBalances(balances, new Map([[currentAsset, currentAmount]]));

    const record: SavedOrder = {
      index,
      clientOrderId: current.cl_ord_id ?? '',
      pair: instruction.pair,
      side: instruction.side,
      price: current.price ?? '',
      volume: current.volume,
      status: 'unknown',
    };
    saved.push(record);
    save(options.statePath, saved);
    const response = resultOf(await options.client.submitOrder(current));
    const orderId = response.txid?.[0];
    if (!orderId) {
      throw new Error(
        'Kraken returned no order ID for ' +
          record.clientOrderId +
          '. Run the status command before retrying.',
      );
    }
    record.orderId = orderId;
    record.status = 'accepted';
    save(options.statePath, saved);
    console.log('Order accepted', record);
  }

  ws.on('message', (message: unknown) => {
    if (
      stopping ||
      !isRecord(message) ||
      message.channel !== 'ticker' ||
      !Array.isArray(message.data)
    ) {
      return;
    }
    for (const ticker of message.data as unknown[]) {
      if (
        !isRecord(ticker) ||
        typeof ticker.symbol !== 'string' ||
        typeof ticker.bid !== 'number' ||
        typeof ticker.ask !== 'number' ||
        !(ticker.bid > 0) ||
        !(ticker.ask > 0)
      ) {
        continue;
      }
      for (const market of markets.values()) {
        if (market.wsSymbol === ticker.symbol) {
          quotes.set(market.key, {
            bid: ticker.bid,
            ask: ticker.ask,
            at: Date.now(),
          });
        }
      }
    }
    processing = processing
      .then(async () => {
        for (const [index, instruction] of instructions.entries()) {
          if (stopping || failure) break;
          if (!done.has(index)) await execute(index, instruction);
        }
      })
      .catch((error: unknown) => {
        failure = error;
        stopping = true;
      });
  });
  ws.on('reconnecting', () => {
    quotes.clear();
    console.error('WebSocket reconnecting.');
  });
  ws.on('exception', (error: unknown) => {
    failure = error;
    stopping = true;
  });

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const deadline = Date.now() + options.seconds * 1000;
  try {
    const symbols = [...new Set([...markets.values()].map((m) => m.wsSymbol))];
    await ws.subscribe(
      { topic: 'ticker', payload: { symbol: symbols } },
      WS_KEY_MAP.spotPublicV2,
    );
    while (
      !stopping &&
      Date.now() < deadline &&
      done.size < instructions.length
    ) {
      await sleep(200);
    }
    await processing;
    console.log({
      triggered: done.size,
      waiting: instructions.length - done.size,
    });
  } finally {
    stopping = true;
    ws.closeAll();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await processing;
  }
  if (failure) {
    throw failure instanceof Error
      ? failure
      : new Error('Kraken WebSocket reported an exception.');
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: 'string' },
      state: { type: 'string', default: 'kraken-bot-state.json' },
      seconds: { type: 'string', default: '60' },
      'max-value': { type: 'string', default: '100' },
    },
  });
  const mode = positionals[0] ?? 'preview';
  const statePath = values.state;
  if (
    !['preview', 'watch', 'validate', 'live', 'status', 'cancel'].includes(mode)
  ) {
    throw new Error('Use preview, watch, validate, live, status or cancel.');
  }

  if (mode === 'status' || mode === 'cancel') {
    const orders = await loadState(statePath);
    if (!orders) throw new Error('No state file at ' + statePath);
    const client = authenticated();
    if (mode === 'cancel') await cancelOwnOrders(client, orders, statePath);
    else if (orders.length > 0) await refreshOrders(client, orders, statePath);
    console.table(orders);
    return;
  }

  const seconds = Number(values.seconds);
  const maxValue = Number(values['max-value']);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 3600) {
    throw new Error('--seconds must be between 1 and 3600.');
  }
  if (!Number.isFinite(maxValue) || maxValue <= 0) {
    throw new Error('--max-value must be positive.');
  }
  const input: unknown = values.file
    ? JSON.parse(await readFile(values.file, 'utf8'))
    : [{ pair: 'XBTUSD', side: 'buy', volume: 0.0001 }];
  const instructions = parseInstructions(input);
  const client =
    mode === 'validate' || mode === 'live' ? authenticated() : new SpotClient();
  const system = resultOf(await client.getSystemStatus());
  if (system.status !== 'online') {
    throw new Error('Kraken system status is ' + system.status);
  }
  const markets = await loadMarkets(client, instructions);

  if (mode === 'watch') {
    await runStream(instructions, markets, {
      mode,
      seconds,
      maxValue,
      statePath,
      client,
    });
    return;
  }

  const quotes = await restQuotes(client, markets);
  const orders = instructions.map((instruction) => {
    const market = marketFor(markets, instruction.pair);
    const quote = quotes.get(market.key);
    if (!quote) throw new Error('Missing quote.');
    return buildOrder(instruction, market, quote, maxValue);
  });

  if (mode === 'preview') {
    console.table(
      orders.map((order, index) => {
        const instruction = instructions[index]!;
        const market = marketFor(markets, instruction.pair);
        const quote = quotes.get(market.key)!;
        return {
          pair: instruction.pair,
          side: order.type,
          volume: order.volume,
          price: order.price,
          value: (Number(order.price) * Number(order.volume)).toFixed(4),
          quote: market.rules.quote,
          bid: quote.bid,
          ask: quote.ask,
          triggered: triggered(instruction, quote),
        };
      }),
    );
    console.log('Preview only. No order sent.');
    return;
  }

  const balances = resultOf(await client.getExtendedBalance());
  const totals = new Map<string, number>();
  orders.forEach((order, index) => {
    const instruction = instructions[index]!;
    const [asset, amount] = requirement(
      order,
      marketFor(markets, instruction.pair),
    );
    totals.set(asset, (totals.get(asset) ?? 0) + amount);
  });
  checkBalances(balances, totals);

  if (mode === 'validate') {
    for (const order of orders) {
      const response = resultOf(
        await client.submitOrder({ ...order, validate: true }),
      );
      console.log('Validation passed.', response.descr.order);
    }
    return;
  }

  const lockPath = statePath + '.lock';
  const lock = openSync(lockPath, 'wx', 0o600);
  try {
    if (await loadState(statePath)) {
      throw new Error(
        'State file ' +
          statePath +
          ' already exists. Check its orders, then choose a new --state file.',
      );
    }
    save(statePath, []);
    try {
      await runStream(instructions, markets, {
        mode: 'live',
        seconds,
        maxValue,
        statePath,
        client,
      });
    } finally {
      const saved = await loadState(statePath);
      if (saved && saved.length > 0) {
        await refreshOrders(client, saved, statePath);
        console.table(saved);
      }
    }
  } finally {
    closeSync(lock);
    await unlink(lockPath);
  }
}

if (
  /^kraken-trading-bot\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? '').split(/[\\/]/).pop() ?? '',
  )
) {
  main().catch((error: unknown) => {
    if (isRecord(error)) {
      const body = error.body;
      console.error({
        message:
          error instanceof Error ? error.message : 'Kraken request failed.',
        code: error.code,
        errors: isRecord(body) ? body.error : undefined,
      });
    } else {
      console.error('Kraken request failed.');
    }
    process.exitCode = 1;
  });
}
