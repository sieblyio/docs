import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  MainClient,
  type NewOrderListParams,
  type NewSpotOrderParams,
  type OrderTimeInForce,
  type OrderType,
  type SymbolExchangeInfo,
} from 'binance';

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    symbol: { type: 'string', default: 'BTCUSDT' },
    side: { type: 'string', default: 'BUY' },
    price: { type: 'string' },
    quantity: { type: 'string' },
    quote: { type: 'string' },
    stop: { type: 'string' },
    'take-profit': { type: 'string' },
    tif: { type: 'string', default: 'GTC' },
    iceberg: { type: 'string' },
    id: { type: 'string' },
    file: { type: 'string' },
    validate: { type: 'boolean', default: false },
    execute: { type: 'boolean', default: false },
    mainnet: { type: 'boolean', default: false },
  },
});

type Decimal = { units: bigint; scale: number };

function parseDecimal(input: string, name = 'value'): Decimal {
  if (!/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,16})?$/.test(input)) {
    throw new Error(name + ' must be a non-negative decimal number.');
  }
  const [whole = '0', fraction = ''] = input.split('.');
  return { units: BigInt(whole + fraction), scale: fraction.length };
}

function align(a: Decimal, b: Decimal): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [
    a.units * BigInt('1' + '0'.repeat(scale - a.scale)),
    b.units * BigInt('1' + '0'.repeat(scale - b.scale)),
    scale,
  ];
}

function format(units: bigint, scale: number): string {
  const digits = units.toString().padStart(scale + 1, '0');
  if (scale === 0) return digits;
  const whole = digits.slice(0, -scale);
  const fraction = digits.slice(-scale).replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole;
}

function compare(a: string, b: string): number {
  const [x, y] = align(parseDecimal(a), parseDecimal(b));
  return x === y ? 0 : x < y ? -1 : 1;
}

function floor(value: string, stepValue: string | number): string {
  const parsed = parseDecimal(value);
  const step = parseDecimal(String(stepValue));
  if (step.units === BigInt(0)) return format(parsed.units, parsed.scale);
  const [x, s, scale] = align(parsed, step);
  return format((x / s) * s, scale);
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error('Missing ' + name + '.');
  return value;
}

function positive(value: string | undefined, name: string): string {
  const result = required(value, name);
  if (parseDecimal(result, name).units === BigInt(0)) {
    throw new Error(name + ' must be greater than zero.');
  }
  return result;
}

function priceFilter(info: SymbolExchangeInfo, value: string): string {
  let result = positive(value, '--price or trigger price');
  for (const f of info.filters) {
    if (f.filterType !== 'PRICE_FILTER') continue;
    result = floor(result, f.tickSize);
    const min = String(f.minPrice);
    const max = String(f.maxPrice);
    if (
      (Number(min) > 0 && compare(result, min) < 0) ||
      (Number(max) > 0 && compare(result, max) > 0)
    ) {
      throw new Error('Price ' + result + ' is outside PRICE_FILTER.');
    }
  }
  return positive(result, 'Rounded price');
}

function quantityFilter(
  info: SymbolExchangeInfo,
  value: string,
  market: boolean,
): string {
  let result = positive(value, '--quantity');
  for (const f of info.filters) {
    if (f.filterType === 'LOT_SIZE' && !market) {
      result = floor(result, f.stepSize);
      checkRange(result, String(f.minQty), String(f.maxQty), f.filterType);
    }
    if (f.filterType === 'MARKET_LOT_SIZE' && market) {
      result = floor(result, f.stepSize);
      checkRange(result, String(f.minQty), String(f.maxQty), f.filterType);
    }
  }
  return positive(result, 'Rounded quantity');
}

function checkRange(value: string, min: string, max: string, name: string) {
  if (
    (Number(min) > 0 && compare(value, min) < 0) ||
    (Number(max) > 0 && compare(value, max) > 0)
  ) {
    throw new Error('Quantity ' + value + ' is outside ' + name + '.');
  }
}

const network = v.mainnet ? 'mainnet' : 'testnet';
const newId = () => randomUUID();
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

interface JournalEntry {
  id: string;
  network: string;
  symbol: string;
  kind: 'order' | 'oco';
  request?: unknown;
}

function record(
  kind: JournalEntry['kind'],
  symbol: string,
  id: string,
  request?: unknown,
): string {
  const file = path.resolve(
    v.file !== undefined &&
      !['replace', 'reduce'].includes(positionals[0] ?? '')
      ? v.file
      : 'binance-order-' + id + '.json',
  );
  mkdirSync(path.dirname(file), { recursive: true });
  const entry: JournalEntry = { id, network, symbol, kind, request };
  // Exclusive creation prevents accidental reuse of an existing journal file.
  writeFileSync(file, JSON.stringify(entry, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  console.error('Saved request identifiers to ' + file);
  return file;
}

async function main() {
  const command = positionals[0];
  const commands = [
    'rules',
    'limit',
    'post-only',
    'market',
    'stop-loss',
    'take-profit',
    'iceberg',
    'oco',
    'scaled',
    'status',
    'cancel',
    'replace',
    'reduce',
    'open',
    'cancel-all',
  ];
  if (!command || !commands.includes(command) || positionals.length !== 1) {
    throw new Error(
      'Usage: binance-spot-order-manager.mts <' +
        commands.join('|') +
        '> [--symbol BTCUSDT] [--side BUY|SELL] [--price N] [--quantity N] [--execute]',
    );
  }
  let symbol = v.symbol!.toUpperCase();
  let saved: JournalEntry | undefined;
  if (['status', 'cancel', 'replace', 'reduce'].includes(command)) {
    const file = required(v.file, '--file <journal>');
    saved = JSON.parse(readFileSync(file, 'utf8')) as JournalEntry;
    if (saved.network !== network) {
      throw new Error(
        'The journal belongs to ' + saved.network + '. Use the same network.',
      );
    }
    if (!saved.id || !saved.symbol || !['order', 'oco'].includes(saved.kind)) {
      throw new Error('Invalid order journal.');
    }
    symbol = saved.symbol;
  }

  const publicClient = new MainClient(
    { testnet: !v.mainnet },
    { timeout: 10_000 },
  );
  let privateClient: MainClient | undefined;
  function signed(): MainClient {
    if (!privateClient) {
      privateClient = new MainClient(
        {
          testnet: !v.mainnet,
          api_key: required(process.env.BINANCE_API_KEY, 'BINANCE_API_KEY'),
          api_secret: required(
            process.env.BINANCE_API_SECRET,
            'BINANCE_API_SECRET',
          ),
        },
        { timeout: 10_000 },
      );
    }
    return privateClient;
  }

  if (saved) {
    const c = signed();
    if (command === 'status') {
      print(
        saved.kind === 'oco'
          ? await c.getOCO({ origClientOrderId: saved.id })
          : await c.getOrder({ symbol, origClientOrderId: saved.id }),
      );
      return;
    }
    if (saved.kind === 'oco') {
      if (command !== 'cancel')
        throw new Error('OCO lists support status and cancel.');
      if (!v.execute) {
        print({
          network,
          preview: true,
          action: 'cancel OCO',
          symbol,
          id: saved.id,
        });
        return;
      }
      print(await c.cancelOCO({ symbol, listClientOrderId: saved.id }));
      return;
    }
    const current = await c.getOrder({ symbol, origClientOrderId: saved.id });
    if (!['NEW', 'PARTIALLY_FILLED', 'PENDING_NEW'].includes(current.status)) {
      throw new Error('Order is ' + current.status + ' and cannot be changed.');
    }
    if (command === 'cancel') {
      if (!v.execute) {
        print({ network, preview: true, action: command, current });
        return;
      }
      print(await c.cancelOrder({ symbol, orderId: current.orderId }));
      return;
    }
  }

  if (command === 'open') {
    print(await signed().getOpenOrders({ symbol }));
    return;
  }
  if (command === 'cancel-all') {
    if (!v.execute) {
      print({
        network,
        preview: true,
        action: command,
        orders: await signed().getOpenOrders({ symbol }),
      });
      return;
    }
    print(await signed().cancelAllSymbolOrders({ symbol }));
    return;
  }

  const exchange = await publicClient.getExchangeInfo({ symbol });
  const info = exchange.symbols.find((item) => item.symbol === symbol);
  if (!info) throw new Error('Unknown symbol on ' + network + ': ' + symbol);
  if (command === 'rules') {
    print({
      network,
      symbol,
      status: info.status,
      orderTypes: info.orderTypes,
      ocoAllowed: info.ocoAllowed,
      cancelReplaceAllowed: info.cancelReplaceAllowed,
      filters: info.filters,
    });
    return;
  }
  if (info.status !== 'TRADING' || !info.isSpotTradingAllowed) {
    throw new Error(symbol + ' is not open for Spot trading.');
  }

  if (saved && command === 'reduce') {
    if (!info.amendAllowed)
      throw new Error(symbol + ' does not allow order amendments.');
    const c = signed();
    const current = await c.getOrder({ symbol, origClientOrderId: saved.id });
    const quantity = quantityFilter(
      info,
      positive(v.quantity, '--quantity'),
      false,
    );
    if (
      compare(quantity, String(current.origQty)) >= 0 ||
      compare(quantity, String(current.executedQty)) <= 0
    ) {
      throw new Error(
        'The new quantity must be smaller than the original and larger than the executed quantity.',
      );
    }
    if (!v.execute) {
      print({ network, preview: true, action: command, symbol, quantity });
      return;
    }
    const id = newId();
    record('order', symbol, id, { previousId: saved.id, quantity });
    print(
      await c.amendOrderKeepPriority({
        symbol,
        orderId: current.orderId,
        newClientOrderId: id,
        newQty: quantity,
      }),
    );
    return;
  }

  const side = v.side!.toUpperCase();
  if (side !== 'BUY' && side !== 'SELL')
    throw new Error('--side must be BUY or SELL.');

  async function checkNotional(quantity: string, price?: string) {
    let reference = price === undefined ? undefined : Number(price);
    if (reference === undefined) {
      const ticker = await publicClient.getSymbolPriceTicker({ symbol });
      if (Array.isArray(ticker)) throw new Error('Expected one price ticker.');
      reference = Number(ticker.price);
    }
    checkValue(Number(quantity) * reference, price === undefined);
  }

  function checkValue(value: number, market: boolean) {
    for (const f of info!.filters) {
      if (f.filterType === 'NOTIONAL') {
        if ((!market || f.applyMinToMarket) && value < Number(f.minNotional)) {
          throw new Error(
            'Order value is below the minimum of ' + f.minNotional + '.',
          );
        }
        if ((!market || f.applyMaxToMarket) && value > Number(f.maxNotional)) {
          throw new Error(
            'Order value is above the maximum of ' + f.maxNotional + '.',
          );
        }
      } else if (f.filterType === 'MIN_NOTIONAL') {
        if ((!market || f.applyToMarket) && value < Number(f.minNotional)) {
          throw new Error(
            'Order value is below the minimum of ' + f.minNotional + '.',
          );
        }
      }
    }
  }

  function supported(type: OrderType) {
    if (!info!.orderTypes.includes(type)) {
      throw new Error(type + ' is not supported for ' + symbol + '.');
    }
  }

  let tif: OrderTimeInForce;
  const requestedTif = v.tif!.toUpperCase();
  if (
    requestedTif !== 'GTC' &&
    requestedTif !== 'IOC' &&
    requestedTif !== 'FOK'
  ) {
    throw new Error('--tif must be GTC, IOC or FOK.');
  }
  tif = requestedTif;

  if (command === 'oco') {
    if (!info.ocoAllowed)
      throw new Error(symbol + ' does not allow OCO orders.');
    if (side !== 'SELL')
      throw new Error(
        'This OCO example sells the base asset. Use --side SELL.',
      );
    supported('LIMIT_MAKER');
    supported('STOP_LOSS_LIMIT');
    const quantity = quantityFilter(
      info,
      positive(v.quantity, '--quantity'),
      false,
    );
    const takeProfit = priceFilter(
      info,
      required(v['take-profit'], '--take-profit'),
    );
    const stop = priceFilter(info, required(v.stop, '--stop'));
    const stopLimit = priceFilter(info, required(v.price, '--price'));
    const ticker = await publicClient.getSymbolPriceTicker({ symbol });
    if (Array.isArray(ticker)) throw new Error('Expected one price ticker.');
    const last = Number(ticker.price);
    if (
      !(
        Number(takeProfit) > last &&
        Number(stop) < last &&
        Number(stopLimit) <= Number(stop)
      )
    ) {
      throw new Error(
        'Use a take-profit price above the market, a stop below it, and a stop-limit price at or below the stop.',
      );
    }
    await checkNotional(quantity, takeProfit);
    await checkNotional(quantity, stopLimit);
    const order: NewOrderListParams<'RESULT'> = {
      symbol,
      side: 'SELL',
      quantity: Number(quantity),
      listClientOrderId: saveId(),
      aboveType: 'LIMIT_MAKER',
      abovePrice: Number(takeProfit),
      aboveClientOrderId: newId(),
      belowType: 'STOP_LOSS_LIMIT',
      belowStopPrice: Number(stop),
      belowPrice: Number(stopLimit),
      belowTimeInForce: 'GTC',
      belowClientOrderId: newId(),
      newOrderRespType: 'RESULT',
    };
    if (!v.execute) {
      print({ network, preview: true, order });
      return;
    }
    record('oco', symbol, order.listClientOrderId!, order);
    print(await signed().submitNewOrderList<'RESULT'>(order));
    return;
  }

  async function prepare(): Promise<
    NewSpotOrderParams<OrderType, 'FULL'> | NewSpotOrderParams
  > {
    const base = {
      symbol,
      side: side as 'BUY' | 'SELL',
      newClientOrderId: saveId(),
      newOrderRespType: 'FULL' as const,
    };
    if (command === 'market') {
      if (v.quote !== undefined) {
        if (v.quantity !== undefined)
          throw new Error('Use either --quote or --quantity, not both.');
        if (!info!.quoteOrderQtyMarketAllowed) {
          throw new Error(
            symbol + ' does not allow market orders by quote amount.',
          );
        }
        const quoteOrderQty = positive(v.quote, '--quote');
        const decimals = quoteOrderQty.split('.')[1]?.length ?? 0;
        if (decimals > info!.quoteAssetPrecision) {
          throw new Error(
            '--quote exceeds the quote asset precision of ' +
              info!.quoteAssetPrecision +
              '.',
          );
        }
        checkValue(Number(quoteOrderQty), true);
        supported('MARKET');
        return { ...base, type: 'MARKET', quoteOrderQty };
      }
      supported('MARKET');
      const quantity = quantityFilter(
        info!,
        positive(v.quantity, '--quantity'),
        true,
      );
      await checkNotional(quantity);
      return { ...base, type: 'MARKET', quantity };
    }
    if (v.quote !== undefined)
      throw new Error('--quote is only available for market orders.');

    let type: OrderType = 'LIMIT';
    if (command === 'post-only') type = 'LIMIT_MAKER';
    if (command === 'stop-loss') type = 'STOP_LOSS_LIMIT';
    if (command === 'take-profit') type = 'TAKE_PROFIT_LIMIT';
    supported(type);
    const price = priceFilter(info!, required(v.price, '--price'));
    const quantity = quantityFilter(
      info!,
      positive(v.quantity, '--quantity'),
      false,
    );
    await checkNotional(quantity, price);
    const order: NewSpotOrderParams<OrderType, 'FULL'> = {
      ...base,
      type,
      price,
      quantity,
    };
    if (type !== 'LIMIT_MAKER') order.timeInForce = tif;
    if (type === 'STOP_LOSS_LIMIT' || type === 'TAKE_PROFIT_LIMIT') {
      order.stopPrice = priceFilter(info!, required(v.stop, '--stop'));
    }
    if (command === 'iceberg') {
      if (!info!.icebergAllowed)
        throw new Error(symbol + ' does not allow iceberg orders.');
      const iceberg = quantityFilter(
        info!,
        positive(v.iceberg, '--iceberg'),
        false,
      );
      if (compare(iceberg, quantity) > 0) {
        throw new Error('--iceberg cannot be larger than --quantity.');
      }
      if (tif !== 'GTC') throw new Error('Iceberg orders require --tif GTC.');
      order.icebergQty = iceberg;
    }
    return order;
  }

  if (command === 'scaled') {
    if (v.execute && v.file)
      throw new Error(
        'Omit --file for scaled orders; each order gets its own journal.',
      );
    const start = priceFilter(info, required(v.price, '--price'));
    const end = priceFilter(info, required(v.stop, '--stop'));
    const total = quantityFilter(
      info,
      positive(v.quantity, '--quantity'),
      false,
    );
    if (compare(start, end) === 0)
      throw new Error('--price and --stop must be different.');
    const count = 4;
    const quantity = quantityFilter(
      info,
      (Number(total) / count).toFixed(12),
      false,
    );
    const orders: NewSpotOrderParams<'LIMIT', 'FULL'>[] = [];
    for (let i = 0; i < count; i++) {
      const raw =
        Number(start) + ((Number(end) - Number(start)) * i) / (count - 1);
      const price = priceFilter(info, raw.toFixed(12));
      await checkNotional(quantity, price);
      orders.push({
        symbol,
        side,
        type: 'LIMIT',
        timeInForce: 'GTC',
        price,
        quantity,
        newClientOrderId: newId(),
        newOrderRespType: 'FULL',
      });
    }
    if (new Set(orders.map((o) => o.price)).size !== count) {
      throw new Error(
        'The price range is too narrow for four different prices.',
      );
    }
    if (!v.execute) {
      print({ network, preview: true, orders });
      return;
    }
    const c = signed();
    for (const order of orders) {
      record('order', symbol, order.newClientOrderId!, order);
      // Stop at the first error; earlier orders remain on the exchange.
      print(await c.submitNewOrder(order));
    }
    return;
  }

  const order = await prepare();
  if (command === 'replace') {
    if (!saved) throw new Error('Missing order journal.');
    if (!info.cancelReplaceAllowed)
      throw new Error(symbol + ' does not allow cancel and replace.');
    const c = signed();
    const current = await c.getOrder({ symbol, origClientOrderId: saved.id });
    if (current.side !== side) {
      throw new Error('Use --side ' + current.side + ' to replace this order.');
    }
    const replacement = {
      ...order,
      cancelReplaceMode: 'STOP_ON_FAILURE' as const,
      cancelOrderId: current.orderId,
      cancelNewClientOrderId: newId(),
    };
    if (!v.execute) {
      print({ network, preview: true, replacement });
      return;
    }
    record('order', symbol, replacement.newClientOrderId!, replacement);
    print(await c.replaceOrder(replacement));
    return;
  }

  if (v.validate) {
    print({
      network,
      tested: order,
      result: await signed().testNewOrder(order),
    });
    return;
  }
  if (!v.execute) {
    print({ network, preview: true, order });
    return;
  }
  const c = signed();
  record('order', symbol, order.newClientOrderId!, order);
  try {
    print(await c.submitNewOrder(order));
  } catch (error) {
    console.error(
      'Check the saved client order ID with the status command before submitting another order: ' +
        order.newClientOrderId,
    );
    throw error;
  }
}

function saveId(): string {
  if (v.id === undefined) return newId();
  if (!/^[A-Za-z0-9_-]{1,36}$/.test(v.id)) {
    throw new Error(
      '--id must contain 1 to 36 letters, digits, underscores or hyphens.',
    );
  }
  return v.id;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
