import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { resolve, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  RestClient as HyperliquidClient,
  WebsocketClient,
  DefaultLogger,
  type ExchangeResponse,
  type OrderResponseData,
  type SubmitLimitOrderRequest,
  type SubmitMarketOrderRequest,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type NewSpotOrderParams } from 'binance';
import { RestClientV5 as BybitClient, type OrderParamsV5 } from 'bybit-api';
import { RestClient as OkxClient, type OrderRequest } from 'okx-api';
import {
  RestClientV3 as BitgetClient,
  type PlaceOrderRequestV3,
} from 'bitget-api';
import {
  SpotClient as KucoinClient,
  type SubmitHFOrderRequest,
} from 'kucoin-api';
import { RestClient as GateClient, type SubmitSpotOrderReq } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  CBExchangeClient as CoinbaseExchangeClient,
  type SubmitAdvTradeOrderRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotSubmitOrderParams,
} from '@siebly/kraken-api';
import {
  SpotClient as HtxClient,
  type SpotV1OrderPlaceReq,
} from '@siebly/htx-api';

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
type OrderType = 'limit' | 'post-only' | 'market';

interface Market {
  exchange: Exchange;
  symbol: string;
  quote: 'USDC' | 'USDT' | 'USD';
  bid: number;
  ask: number;
  tick: number;
  step: number;
  minQuantity: number;
  minValue: number;
  active: boolean;
  sizeDecimals?: number;
}

interface PreparedOrder {
  exchange: Exchange;
  symbol: string;
  quote: Market['quote'];
  side: 'buy' | 'sell';
  type: OrderType;
  quantity: string;
  price: string;
  quoteAmount: string;
  clientOrderId: string;
}

interface OrderState {
  exchange: Exchange;
  symbol: string;
  orderId: string;
  clientOrderId: string;
  side: string;
  price: string;
  quantity: string;
  filledQuantity: string;
  status: string;
}

interface Submitted {
  orderId: string;
  status: string;
}

export type { Market, PreparedOrder, OrderState };

export interface Adapter {
  newClientOrderId?: () => string;
  validate?: (order: PreparedOrder) => Promise<unknown>;
  market(): Promise<Market>;
  request(order: PreparedOrder): unknown;
  submit(order: PreparedOrder): Promise<Submitted>;
  open(): Promise<OrderState[]>;
  status(orderId: string): Promise<OrderState>;
  cancel(orderId: string): Promise<void>;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String(error.message);
  }
  return String(error);
}

function found<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new Error(message);
  return value;
}

function decimal(value: number): string {
  return Number(value.toPrecision(14)).toLocaleString('en-GB', {
    useGrouping: false,
    maximumFractionDigits: 12,
  });
}

function increment(decimals: number | string | undefined): number {
  const n = Number(decimals);
  if (decimals === undefined || !Number.isInteger(n) || n < 0 || n > 12) {
    throw new Error('Missing or invalid market precision.');
  }
  return Number('1e-' + n);
}

type Side = 'buy' | 'sell';

function round(value: number, step: number, side: Side): number {
  if (!Number.isFinite(step) || step <= 0) {
    throw new Error('Missing or invalid market increment.');
  }
  const units = value / step;
  const count =
    side === 'buy' ? Math.floor(units + 1e-8) : Math.ceil(units - 1e-8);
  const decimals = decimal(step).split('.')[1]?.length ?? 0;
  return Number((count * step).toFixed(decimals));
}

export function symbolFor(exchange: Exchange, asset: string): string {
  switch (exchange) {
    case 'hyperliquid':
      return asset;
    case 'binance':
    case 'bybit':
    case 'bitget':
      return asset + 'USDT';
    case 'okx':
    case 'kucoin':
      return asset + '-USDT';
    case 'gateio':
      return asset + '_USDT';
    case 'coinbase':
      return asset + '-USD';
    case 'kraken':
      return (asset === 'BTC' ? 'XBT' : asset) + 'USD';
    case 'htx':
      return asset.toLowerCase() + 'usdt';
  }
}

export const credentialNames: Record<Exchange, string[]> = {
  hyperliquid: ['HYPERLIQUID_ACCOUNT_ADDRESS'],
  binance: ['BINANCE_API_KEY', 'BINANCE_API_SECRET'],
  bybit: ['BYBIT_API_KEY', 'BYBIT_API_SECRET'],
  okx: ['OKX_API_KEY', 'OKX_API_SECRET', 'OKX_API_PASSPHRASE'],
  bitget: ['BITGET_API_KEY', 'BITGET_API_SECRET', 'BITGET_API_PASSPHRASE'],
  kucoin: ['KUCOIN_API_KEY', 'KUCOIN_API_SECRET', 'KUCOIN_API_PASSPHRASE'],
  gateio: ['GATEIO_API_KEY', 'GATEIO_API_SECRET'],
  coinbase: ['COINBASE_API_KEY', 'COINBASE_API_SECRET'],
  kraken: ['KRAKEN_API_KEY', 'KRAKEN_API_SECRET'],
  htx: ['HTX_API_KEY', 'HTX_API_SECRET'],
};

export const testExchanges: readonly Exchange[] = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'gateio',
  'coinbase',
];

type Level = readonly (string | number)[];
function bestBid(levels: readonly Level[]): number {
  return Math.max(
    0,
    ...levels.map((l) => Number(l[0])).filter(Number.isFinite),
  );
}
function bestAsk(levels: readonly Level[]): number {
  const prices = levels
    .map((l) => Number(l[0]))
    .filter((n) => Number.isFinite(n) && n > 0);
  return prices.length ? Math.min(...prices) : 0;
}

function hyperliquidResult(
  result: ExchangeResponse<OrderResponseData>,
): Submitted {
  if (result.status !== 'ok') throw new Error(String(result.response));
  const status = found(
    result.response.data.statuses[0],
    'Hyperliquid returned no order status.',
  );
  if ('error' in status) throw new Error(status.error);
  if ('resting' in status)
    return { orderId: String(status.resting.oid), status: 'resting' };
  return {
    orderId: String(status.filled.oid),
    status: 'filled ' + status.filled.totalSz + ' at ' + status.filled.avgPx,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function createEnvironmentAdapter(
  exchange: Exchange,
  asset: string,
  authenticated: boolean,
  write: boolean,
  test: boolean,
  demo = false,
): Adapter {
  if (demo && (!test || (exchange !== 'binance' && exchange !== 'bybit'))) {
    throw new Error('--demo is available for Binance and Bybit only.');
  }
  const required = (name: string): string => {
    const prefix = !test ? 'VALIDATION_' : demo ? 'DEMO_' : 'TEST_';
    return requiredEnv(prefix + name);
  };
  if (test && !testExchanges.includes(exchange)) {
    throw new Error(
      exchange + ' has no test environment configured in this program.',
    );
  }
  const env = (name: string): string | undefined =>
    authenticated ? required(name) : undefined;
  const symbol = symbolFor(exchange, asset);
  const options = { timeout: 10_000 };
  const common = { exchange };
  const missing = 'No ' + exchange + ' market for ' + symbol;

  switch (exchange) {
    case 'hyperliquid': {
      const client = new HyperliquidClient(
        {
          testnet: test,
          ...(authenticated
            ? {
                accountAddress: required('HYPERLIQUID_ACCOUNT_ADDRESS'),
                ...(write
                  ? { privateKey: required('HYPERLIQUID_API_WALLET_KEY') }
                  : {}),
              }
            : {}),
        },
        options,
      );
      const request = (
        o: PreparedOrder,
      ): {
        limit?: SubmitLimitOrderRequest;
        market?: SubmitMarketOrderRequest;
      } =>
        o.type === 'market'
          ? {
              market: {
                symbol,
                side: o.side,
                size: o.quantity,
                maxSlippage: 0.005,
                clientOrderId: o.clientOrderId,
              },
            }
          : {
              limit: {
                symbol,
                side: o.side,
                size: o.quantity,
                price: o.price,
                timeInForce: 'GTC',
                reduceOnly: o.side === 'sell',
                postOnly: o.type === 'post-only',
                clientOrderId: o.clientOrderId,
              },
            };
      return {
        async market() {
          const [meta, book] = await Promise.all([
            client.getPerpMetadata(),
            client.getOrderBook({ coin: symbol }),
          ]);
          const item = found(
            meta.universe.find((a) => a.name === symbol),
            missing,
          );
          const levels = found(book, missing).levels;
          return {
            ...common,
            symbol,
            quote: 'USDC',
            bid: Number(levels[0][0]?.px ?? 0),
            ask: Number(levels[1][0]?.px ?? 0),
            tick: increment(Math.max(0, 6 - item.szDecimals)),
            step: increment(item.szDecimals),
            minQuantity: increment(item.szDecimals),
            minValue: 10,
            active: !item.isDelisted,
            sizeDecimals: item.szDecimals,
          };
        },
        request(o) {
          const r = request(o);
          return r.market ?? r.limit;
        },
        async submit(o) {
          const r = request(o);
          if (r.market)
            return hyperliquidResult(await client.submitMarketOrder(r.market));
          return hyperliquidResult(
            await client.submitLimitOrder(found(r.limit, missing)),
          );
        },
        async open() {
          const orders = await client.getOpenOrders();
          return orders
            .filter((o) => o.coin === symbol)
            .map((o) => ({
              ...common,
              symbol,
              orderId: String(o.oid),
              clientOrderId: o.cloid ?? '',
              side: o.side === 'B' ? 'buy' : 'sell',
              price: o.limitPx,
              quantity: o.origSz ?? o.sz,
              filledQuantity:
                o.origSz === undefined
                  ? ''
                  : decimal(Math.max(0, Number(o.origSz) - Number(o.sz))),
              status: 'open',
            }));
        },
        async status(orderId) {
          const oid = numericId(orderId);
          const result = await client.getOrderStatus({ oid });
          if (result.status === 'unknownOid')
            throw new Error('Hyperliquid order not found.');
          const o = result.order.order;
          if (o.coin !== symbol)
            throw new Error('Order belongs to ' + o.coin + '.');
          return {
            ...common,
            symbol,
            orderId: String(o.oid),
            clientOrderId: o.cloid ?? '',
            side: o.side === 'B' ? 'buy' : 'sell',
            price: o.limitPx,
            quantity: o.origSz,
            filledQuantity: decimal(
              Math.max(0, Number(o.origSz) - Number(o.sz)),
            ),
            status: result.order.status,
          };
        },
        async cancel(orderId) {
          const result = await client.cancelOrders({
            cancels: [{ a: symbol, o: numericId(orderId) }],
          });
          if (result.status !== 'ok') throw new Error(String(result.response));
          const status = result.response.data.statuses[0];
          if (status !== 'success') {
            throw new Error(
              status && typeof status === 'object'
                ? status.error
                : 'Hyperliquid did not confirm cancellation.',
            );
          }
        },
      };
    }

    case 'binance': {
      const client = new BinanceClient(
        {
          api_key: env('BINANCE_API_KEY'),
          api_secret: env('BINANCE_API_SECRET'),
          testnet: test && !demo,
          demoTrading: demo,
        },
        options,
      );
      const request = (o: PreparedOrder): NewSpotOrderParams => ({
        symbol,
        side: o.side === 'buy' ? 'BUY' : 'SELL',
        type:
          o.type === 'market'
            ? 'MARKET'
            : o.type === 'post-only'
              ? 'LIMIT_MAKER'
              : 'LIMIT',
        quantity: o.quantity,
        newClientOrderId: o.clientOrderId,
        ...(o.type === 'market' ? {} : { price: o.price }),
        ...(o.type === 'limit' ? { timeInForce: 'GTC' as const } : {}),
      });
      return {
        newClientOrderId: () => client.generateNewOrderId(),

        async market() {
          const [info, book] = await Promise.all([
            client.getExchangeInfo({ symbol }),
            client.getOrderBook({ symbol, limit: 5 }),
          ]);
          const item = found(
            info.symbols.find((s) => s.symbol === symbol),
            missing,
          );
          const price = item.filters.find(
            (f) => f.filterType === 'PRICE_FILTER',
          );
          const lot = item.filters.find((f) => f.filterType === 'LOT_SIZE');
          if (
            !price ||
            !('tickSize' in price) ||
            !lot ||
            !('stepSize' in lot)
          ) {
            throw new Error('Missing Binance trading filters for ' + symbol);
          }
          let minValue = 0;
          for (const f of item.filters) {
            if ('minNotional' in f)
              minValue = Math.max(minValue, Number(f.minNotional));
          }
          return {
            ...common,
            symbol,
            quote: 'USDT',
            bid: bestBid(book.bids),
            ask: bestAsk(book.asks),
            tick: Number(price.tickSize),
            step: Number(lot.stepSize),
            minQuantity: Number(lot.minQty),
            minValue,
            active: item.status === 'TRADING',
          };
        },
        request,
        async submit(o) {
          const result = await client.submitNewOrder(request(o));
          return { orderId: String(result.orderId), status: 'accepted' };
        },
        async open() {
          const orders = await client.getOpenOrders({ symbol });
          return orders.map((o) => ({
            ...common,
            symbol,
            orderId: String(o.orderId),
            clientOrderId: o.clientOrderId,
            side: o.side.toLowerCase(),
            price: String(o.price),
            quantity: String(o.origQty),
            filledQuantity: String(o.executedQty),
            status: o.status,
          }));
        },
        async status(orderId) {
          const o = await client.getOrder({ symbol, orderId });
          return {
            ...common,
            symbol,
            orderId: String(o.orderId),
            clientOrderId: o.clientOrderId,
            side: o.side.toLowerCase(),
            price: String(o.price),
            quantity: String(o.origQty),
            filledQuantity: String(o.executedQty),
            status: o.status,
          };
        },
        async cancel(orderId) {
          await client.cancelOrder({ symbol, orderId });
        },
      };
    }

    case 'bybit': {
      const client = new BybitClient(
        {
          key: env('BYBIT_API_KEY'),
          secret: env('BYBIT_API_SECRET'),
          testnet: test && !demo,
          demoTrading: demo,
        },
        options,
      );
      const category = 'spot' as const;
      const request = (o: PreparedOrder): OrderParamsV5 => ({
        category,
        symbol,
        side: o.side === 'buy' ? 'Buy' : 'Sell',
        orderType: o.type === 'market' ? 'Market' : 'Limit',
        qty: o.quantity,
        orderLinkId: o.clientOrderId,
        ...(o.type === 'market'
          ? { marketUnit: 'baseCoin' as const }
          : {
              price: o.price,
              timeInForce:
                o.type === 'post-only'
                  ? ('PostOnly' as const)
                  : ('GTC' as const),
            }),
      });
      return {
        async market() {
          const [info, book] = await Promise.all([
            client.getInstrumentsInfo({ category, symbol }),
            client.getOrderbook({ category, symbol, limit: 5 }),
          ]);
          if (info.retCode !== 0) throw new Error(info.retMsg);
          if (book.retCode !== 0) throw new Error(book.retMsg);
          const item = found(
            info.result.list.find((s) => s.symbol === symbol),
            missing,
          );
          const lot = item.lotSizeFilter;
          if (!('basePrecision' in lot))
            throw new Error('Missing Bybit Spot precision.');
          return {
            ...common,
            symbol,
            quote: 'USDT',
            bid: bestBid(book.result.b),
            ask: bestAsk(book.result.a),
            tick: Number(item.priceFilter.tickSize),
            step: Number(lot.basePrecision),
            minQuantity: Number(lot.minOrderQty),
            minValue: Number(lot.minOrderAmt ?? 0),
            active: item.status === 'Trading',
          };
        },
        request,
        async submit(o) {
          const result = await client.submitOrder(request(o));
          if (result.retCode !== 0) throw new Error(result.retMsg);
          return { orderId: result.result.orderId, status: 'accepted' };
        },
        async open() {
          const orders: OrderState[] = [];
          let cursor: string | undefined;
          do {
            const result = await client.getActiveOrders({
              category,
              symbol,
              openOnly: 0,
              limit: 50,
              ...(cursor ? { cursor } : {}),
            });
            if (result.retCode !== 0) throw new Error(result.retMsg);
            for (const o of result.result.list) {
              if (
                o.orderStatus !== 'New' &&
                o.orderStatus !== 'PartiallyFilled'
              )
                continue;
              orders.push({
                ...common,
                symbol,
                orderId: o.orderId,
                clientOrderId: o.orderLinkId,
                side: o.side.toLowerCase(),
                price: o.price,
                quantity: o.qty,
                filledQuantity: o.cumExecQty,
                status: o.orderStatus,
              });
            }
            cursor = result.result.nextPageCursor || undefined;
          } while (cursor);
          return orders;
        },
        async status(orderId) {
          const active = await client.getActiveOrders({
            category,
            symbol,
            orderId,
          });
          if (active.retCode !== 0) throw new Error(active.retMsg);
          let o = active.result.list.find((item) => item.orderId === orderId);
          if (!o) {
            const history = await client.getHistoricOrders({
              category,
              symbol,
              orderId,
            });
            if (history.retCode !== 0) throw new Error(history.retMsg);
            o = history.result.list.find((item) => item.orderId === orderId);
          }
          const item = found(o, 'Bybit order not found.');
          return {
            ...common,
            symbol,
            orderId,
            clientOrderId: item.orderLinkId,
            side: item.side.toLowerCase(),
            price: item.price,
            quantity: item.qty,
            filledQuantity: item.cumExecQty,
            status: item.orderStatus,
          };
        },
        async cancel(orderId) {
          const result = await client.cancelOrder({
            category,
            symbol,
            orderId,
          });
          if (result.retCode !== 0) throw new Error(result.retMsg);
        },
      };
    }

    case 'okx': {
      const client = new OkxClient(
        {
          apiKey: env('OKX_API_KEY'),
          apiSecret: env('OKX_API_SECRET'),
          apiPass: env('OKX_API_PASSPHRASE'),
          demoTrading: test,
        },
        options,
      );
      const instId = symbol;
      const request = (o: PreparedOrder): OrderRequest => ({
        instId,
        tdMode: 'cash',
        side: o.side,
        sz: o.quantity,
        clOrdId: o.clientOrderId,
        ordType: o.type === 'post-only' ? 'post_only' : o.type,
        ...(o.type === 'market'
          ? { tgtCcy: 'base_ccy' as const }
          : { px: o.price }),
      });
      return {
        async market() {
          const [items, [book]] = await Promise.all([
            client.getInstruments({ instType: 'SPOT', instId }),
            client.getOrderBook({ instId, sz: '5' }),
          ]);
          const item = found(
            items.find((s) => s.instId === instId),
            missing,
          );
          const depth = found(book, missing);
          return {
            ...common,
            symbol,
            quote: 'USDT',
            bid: bestBid(depth.bids),
            ask: bestAsk(depth.asks),
            tick: Number(item.tickSz),
            step: Number(item.lotSz),
            minQuantity: Number(item.minSz),
            minValue: 0,
            active: item.state === 'live',
          };
        },
        request,
        async submit(o) {
          const result = found(
            (await client.submitOrder(request(o)))[0],
            'OKX returned no order.',
          );
          if (result.sCode !== '0') throw new Error(result.sMsg);
          return { orderId: result.ordId, status: 'accepted' };
        },
        async open() {
          const orders = await client.getOrderList({
            instType: 'SPOT',
            instId,
            limit: '100',
          });
          return orders.map((o) => ({
            ...common,
            symbol,
            orderId: o.ordId,
            clientOrderId: o.clOrdId,
            side: o.side,
            price: o.px,
            quantity: o.sz,
            filledQuantity: o.accFillSz,
            status: o.state,
          }));
        },
        async status(ordId) {
          const o = found(
            (await client.getOrderDetails({ instId, ordId }))[0],
            'OKX order not found.',
          );
          return {
            ...common,
            symbol,
            orderId: o.ordId,
            clientOrderId: o.clOrdId,
            side: o.side,
            price: o.px,
            quantity: o.sz,
            filledQuantity: o.accFillSz,
            status: o.state,
          };
        },
        async cancel(ordId) {
          const result = found(
            (await client.cancelOrder({ instId, ordId }))[0],
            'OKX returned no cancellation result.',
          );
          if (result.sCode !== '0') throw new Error(result.sMsg);
        },
      };
    }

    case 'bitget': {
      const client = new BitgetClient(
        {
          apiKey: env('BITGET_API_KEY'),
          apiSecret: env('BITGET_API_SECRET'),
          apiPass: env('BITGET_API_PASSPHRASE'),
          demoTrading: test,
        },
        options,
      );
      const category = 'SPOT' as const;
      const request = (o: PreparedOrder): PlaceOrderRequestV3 => ({
        category,
        symbol,
        side: o.side,
        orderType: o.type === 'market' ? 'market' : 'limit',
        qty:
          o.type === 'market' && o.side === 'buy' ? o.quoteAmount : o.quantity,
        clientOid: o.clientOrderId,
        autoBorrow: 'no',
        ...(o.type === 'market'
          ? {}
          : {
              price: o.price,
              timeInForce:
                o.type === 'post-only'
                  ? ('post_only' as const)
                  : ('gtc' as const),
            }),
      });
      return {
        async market() {
          const [info, book] = await Promise.all([
            client.getInstruments({ category, symbol }),
            client.getOrderBook({ category, symbol, limit: '5' }),
          ]);
          if (info.code !== '00000') throw new Error(info.msg);
          if (book.code !== '00000') throw new Error(book.msg);
          const item = found(
            info.data.find((s) => s.symbol === symbol),
            missing,
          );
          return {
            ...common,
            symbol,
            quote: 'USDT',
            bid: bestBid(book.data.b),
            ask: bestAsk(book.data.a),
            tick: increment(item.pricePrecision),
            step: increment(item.quantityPrecision),
            minQuantity: Number(item.minOrderQty || 0),
            minValue: Number(item.minOrderAmount || 0),
            active: item.status === 'online',
          };
        },
        request,
        async submit(o) {
          const result = await client.submitNewOrder(request(o));
          if (result.code !== '00000') throw new Error(result.msg);
          return { orderId: result.data.orderId, status: 'accepted' };
        },
        async open() {
          const orders: OrderState[] = [];
          let cursor: string | undefined;
          do {
            const result = await client.getUnfilledOrders({
              category,
              symbol,
              limit: '100',
              ...(cursor ? { cursor } : {}),
            });
            if (result.code !== '00000') throw new Error(result.msg);
            for (const o of result.data.list ?? []) {
              orders.push({
                ...common,
                symbol,
                orderId: o.orderId,
                clientOrderId: o.clientOid,
                side: o.side,
                price: o.price,
                quantity: o.qty,
                filledQuantity: o.cumExecQty,
                status: o.orderStatus,
              });
            }
            const next = result.data.cursor;
            cursor =
              next && next !== cursor && result.data.list?.length
                ? next
                : undefined;
          } while (cursor);
          return orders;
        },
        async status(orderId) {
          const result = await client.getOrderInfo({ orderId });
          if (result.code !== '00000') throw new Error(result.msg);
          const o = found(result.data, 'Bitget order not found.');
          if (o.symbol !== symbol)
            throw new Error('Order belongs to ' + o.symbol + '.');
          return {
            ...common,
            symbol,
            orderId: o.orderId,
            clientOrderId: o.clientOid,
            side: o.side,
            price: o.price,
            quantity: o.qty,
            filledQuantity: o.cumExecQty,
            status: o.orderStatus,
          };
        },
        async cancel(orderId) {
          const result = await client.cancelOrder({ category, orderId });
          if (result.code !== '00000') throw new Error(result.msg);
        },
      };
    }

    case 'kucoin': {
      const client = new KucoinClient(
        {
          apiKey: env('KUCOIN_API_KEY'),
          apiSecret: env('KUCOIN_API_SECRET'),
          apiPassphrase: env('KUCOIN_API_PASSPHRASE'),
        },
        options,
      );
      const request = (o: PreparedOrder): SubmitHFOrderRequest => ({
        symbol,
        side: o.side,
        size: o.quantity,
        clientOid: o.clientOrderId,
        type: o.type === 'market' ? 'market' : 'limit',
        ...(o.type === 'market'
          ? {}
          : {
              price: o.price,
              timeInForce: 'GTC' as const,
              postOnly: o.type === 'post-only',
            }),
      });
      return {
        newClientOrderId: () => client.generateNewOrderID(),

        async market() {
          const [info, book] = await Promise.all([
            client.getSymbol({ symbol }),
            client.getOrderBookLevel20({ symbol }),
          ]);
          const item = found(info.data, missing);
          const depth = found(book.data, missing);
          return {
            ...common,
            symbol,
            quote: 'USDT',
            bid: bestBid(depth.bids),
            ask: bestAsk(depth.asks),
            tick: Number(item.priceIncrement),
            step: Number(item.baseIncrement),
            minQuantity: Number(item.baseMinSize),
            minValue: Number(item.minFunds ?? 0),
            active: item.enableTrading,
          };
        },
        request,
        async validate(o) {
          return client.submitHFOrderTest(request(o));
        },
        async submit(o) {
          const result = await client.submitHFOrder(request(o));
          return { orderId: result.data.orderId, status: 'accepted' };
        },
        async open() {
          const result = await client.getHFActiveOrders({ symbol });
          return result.data.map((o) => ({
            ...common,
            symbol,
            orderId: o.id,
            clientOrderId: o.clientOid,
            side: o.side,
            price: o.price,
            quantity: o.size,
            filledQuantity: o.dealSize,
            status: o.active ? 'open' : 'closed',
          }));
        },
        async status(orderId) {
          const result = await client.getHFOrderDetailsByOrderId({
            symbol,
            orderId,
          });
          const o = found(result.data, 'KuCoin order not found.');
          return {
            ...common,
            symbol,
            orderId: o.id,
            clientOrderId: o.clientOid,
            side: o.side,
            price: o.price,
            quantity: o.size,
            filledQuantity: o.dealSize,
            status: o.active ? 'open' : o.cancelExist ? 'cancelled' : 'closed',
          };
        },
        async cancel(orderId) {
          await client.cancelHFOrder({ symbol, orderId });
        },
      };
    }

    case 'gateio': {
      const client = new GateClient(
        {
          apiKey: env('GATEIO_API_KEY'),
          apiSecret: env('GATEIO_API_SECRET'),
          useTestnet: test,
        },
        options,
      );
      const request = (o: PreparedOrder): SubmitSpotOrderReq => ({
        currency_pair: symbol,
        account: 'spot',
        side: o.side,
        type: o.type === 'market' ? 'market' : 'limit',
        amount:
          o.type === 'market' && o.side === 'buy' ? o.quoteAmount : o.quantity,
        text: o.clientOrderId,
        time_in_force:
          o.type === 'market' ? 'ioc' : o.type === 'post-only' ? 'poc' : 'gtc',
        ...(o.type === 'market' ? {} : { price: o.price }),
      });
      return {
        async market() {
          const [item, book] = await Promise.all([
            client.getSpotCurrencyPair({ currency_pair: symbol }),
            client.getSpotOrderBook({ currency_pair: symbol, limit: 5 }),
          ]);
          return {
            ...common,
            symbol,
            quote: 'USDT',
            bid: bestBid(book.bids),
            ask: bestAsk(book.asks),
            tick: increment(item.precision),
            step: increment(item.amount_precision),
            minQuantity: Number(item.min_base_amount ?? 0),
            minValue: Number(item.min_quote_amount ?? 0),
            active: item.trade_status === 'tradable',
          };
        },
        request,
        async submit(o) {
          const result = await client.submitSpotOrder(request(o));
          return {
            orderId: found(result.id, 'Gate.io returned no order ID.'),
            status: result.status ?? 'accepted',
          };
        },
        async open() {
          const result = await client.getSpotOrders({
            currency_pair: symbol,
            status: 'open',
            limit: 100,
          });
          return result.map((o) => ({
            ...common,
            symbol,
            orderId: o.id ?? '',
            clientOrderId: o.text ?? '',
            side: o.side,
            price: o.price ?? '',
            quantity: o.amount,
            filledQuantity: o.filled_amount ?? '',
            status: o.status ?? '',
          }));
        },
        async status(orderId) {
          const o = await client.getSpotOrder({
            currency_pair: symbol,
            order_id: orderId,
          });
          return {
            ...common,
            symbol,
            orderId: o.id ?? orderId,
            clientOrderId: o.text ?? '',
            side: o.side,
            price: o.price ?? '',
            quantity: o.amount,
            filledQuantity: o.filled_amount ?? '',
            status: o.status ?? '',
          };
        },
        async cancel(orderId) {
          await client.cancelSpotOrder({
            currency_pair: symbol,
            order_id: orderId,
          });
        },
      };
    }

    case 'coinbase': {
      if (test) {
        const client = new CoinbaseExchangeClient(
          {
            useSandbox: true,
            ...(authenticated
              ? {
                  apiKey: required('COINBASE_EXCHANGE_API_KEY'),
                  apiSecret: required('COINBASE_EXCHANGE_API_SECRET'),
                  apiPassphrase: required('COINBASE_EXCHANGE_API_PASSPHRASE'),
                }
              : {}),
          },
          options,
        );
        const request = (
          o: PreparedOrder,
        ): Parameters<CoinbaseExchangeClient['submitOrder']>[0] => ({
          type: 'limit',
          side: o.side,
          product_id: symbol,
          price: o.price,
          size: o.quantity,
          time_in_force: 'GTC',
          post_only: o.type === 'post-only',
          client_oid: o.clientOrderId,
        });
        const parse = (value: unknown): OrderState => {
          if (
            !isRecord(value) ||
            typeof value.id !== 'string' ||
            typeof value.status !== 'string'
          )
            throw new Error('Coinbase returned an invalid order.');
          if (value.product_id !== symbol)
            throw new Error(
              'Order belongs to ' + String(value.product_id) + '.',
            );
          const size = String(value.size ?? '');
          const filled = String(value.filled_size ?? '0');
          return {
            ...common,
            symbol,
            orderId: value.id,
            clientOrderId: String(value.client_oid ?? ''),
            side: String(value.side ?? ''),
            price: String(value.price ?? ''),
            quantity: size,
            filledQuantity: filled,
            status:
              value.status === 'done'
                ? typeof value.done_reason === 'string'
                  ? value.done_reason
                  : Number(filled) >= Number(size)
                    ? 'filled'
                    : 'closed'
                : value.status,
          };
        };
        return {
          newClientOrderId: () => client.generateNewOrderId(),

          async market() {
            const [p, b]: unknown[] = await Promise.all([
              client.getProduct({ product_id: symbol }),
              client.getProductBook({ product_id: symbol, level: 1 }),
            ]);
            if (
              !isRecord(p) ||
              !isRecord(b) ||
              !Array.isArray(b.bids) ||
              !Array.isArray(b.asks)
            )
              throw new Error(missing);
            const levels = (v: unknown[]): Level[] =>
              v.map((row) => {
                if (
                  !Array.isArray(row) ||
                  (typeof row[0] !== 'string' && typeof row[0] !== 'number')
                )
                  throw new Error('Coinbase returned an invalid order book.');
                return [row[0]];
              });
            return {
              ...common,
              symbol,
              quote: 'USD',
              bid: bestBid(levels(b.bids)),
              ask: bestAsk(levels(b.asks)),
              tick: Number(p.quote_increment),
              step: Number(p.base_increment),
              minQuantity: Number(p.base_min_size ?? p.base_increment),
              minValue: 0,
              active:
                !p.trading_disabled && !p.cancel_only && p.status === 'online',
            };
          },
          request,
          async submit(o) {
            const result: unknown = await client.submitOrder(request(o));
            if (!isRecord(result) || typeof result.id !== 'string')
              throw new Error('Coinbase returned no order ID.');
            return {
              orderId: result.id,
              status: String(result.status ?? 'accepted'),
            };
          },
          async open() {
            const result: unknown = await client.getOrders({
              product_id: symbol,
              limit: 100,
              status: ['open', 'pending', 'active'],
            });
            if (!Array.isArray(result))
              throw new Error('Coinbase returned an invalid order list.');
            return result.map(parse);
          },
          async status(orderId) {
            return parse(await client.getOrder({ order_id: orderId }));
          },
          async cancel(orderId) {
            await client.cancelOrder({ order_id: orderId });
          },
        };
      } else {
        const client = new CoinbaseClient(
          authenticated
            ? {
                apiKey: required('COINBASE_API_KEY'),
                apiSecret: required('COINBASE_API_SECRET'),
              }
            : undefined,
          options,
        );
        const request = (o: PreparedOrder): SubmitAdvTradeOrderRequest => ({
          client_order_id: o.clientOrderId,
          product_id: symbol,
          side: o.side === 'buy' ? 'BUY' : 'SELL',
          order_configuration:
            o.type === 'market'
              ? { market_market_ioc: { base_size: o.quantity } }
              : {
                  limit_limit_gtc: {
                    base_size: o.quantity,
                    limit_price: o.price,
                    post_only: o.type === 'post-only',
                  },
                },
        });
        return {
          newClientOrderId: () => client.generateNewOrderId(),

          async market() {
            const [item, { pricebook }] = await Promise.all([
              client.getPublicProduct({ product_id: symbol }),
              client.getPublicProductBook({ product_id: symbol, limit: 5 }),
            ]);
            return {
              ...common,
              symbol,
              quote: 'USD',
              bid: bestBid(pricebook.bids.map((l) => [l.price, l.size])),
              ask: bestAsk(pricebook.asks.map((l) => [l.price, l.size])),
              tick: Number(item.price_increment || item.quote_increment),
              step: Number(item.base_increment),
              minQuantity: Number(item.base_min_size),
              minValue: Number(item.quote_min_size ?? 0),
              active: !item.trading_disabled && item.status === 'online',
            };
          },
          request,
          async submit(o) {
            const result = await client.submitOrder(request(o));
            if (!result.success || !result.success_response) {
              throw new Error(
                result.error_response?.message ||
                  'Coinbase rejected the order.',
              );
            }
            return {
              orderId: result.success_response.order_id,
              status: 'accepted',
            };
          },
          async open() {
            const orders: OrderState[] = [];
            let cursor: string | undefined;
            do {
              const result = await client.getOrders({
                product_ids: [symbol],
                order_status: ['OPEN'],
                limit: 100,
                ...(cursor ? { cursor } : {}),
              });
              for (const o of result.orders) {
                const limit = o.order_configuration.limit_limit_gtc;
                orders.push({
                  ...common,
                  symbol,
                  orderId: o.order_id,
                  clientOrderId: o.client_order_id,
                  side: o.side.toLowerCase(),
                  price: limit?.limit_price ?? '',
                  quantity: limit?.base_size ?? '',
                  filledQuantity: o.filled_size,
                  status: o.status,
                });
              }
              cursor = result.has_next ? result.cursor : undefined;
            } while (cursor);
            return orders;
          },
          async status(orderId) {
            const { order: o } = await client.getOrder({ order_id: orderId });
            if (o.product_id !== symbol)
              throw new Error('Order belongs to ' + o.product_id + '.');
            const c = o.order_configuration;
            return {
              ...common,
              symbol,
              orderId: o.order_id,
              clientOrderId: o.client_order_id,
              side: o.side.toLowerCase(),
              price: c.limit_limit_gtc?.limit_price ?? '',
              quantity:
                c.limit_limit_gtc?.base_size ??
                c.market_market_ioc?.base_size ??
                '',
              filledQuantity: o.filled_size,
              status: o.status,
            };
          },
          async cancel(orderId) {
            const result = await client.cancelOrders({ order_ids: [orderId] });
            const first = result.results.find(
              (item) => item.order_id === orderId,
            );
            if (!first?.success) {
              throw new Error(
                first?.failure_reason ||
                  'Coinbase did not confirm cancellation.',
              );
            }
          },
        };
      }
    }

    case 'kraken': {
      const client = new KrakenClient(
        {
          apiKey: env('KRAKEN_API_KEY'),
          apiSecret: env('KRAKEN_API_SECRET'),
        },
        options,
      );
      const request = (o: PreparedOrder): SpotSubmitOrderParams => ({
        pair: symbol,
        type: o.side,
        volume: o.quantity,
        ordertype: o.type === 'market' ? 'market' : 'limit',
        cl_ord_id: o.clientOrderId,
        ...(o.type === 'market'
          ? {}
          : {
              price: o.price,
              timeinforce: 'GTC' as const,
              ...(o.type === 'post-only' ? { oflags: 'post' } : {}),
            }),
      });
      const matches = (pair: string): boolean =>
        pair === symbol ||
        pair === symbol.slice(0, -3) + '/USD' ||
        (asset === 'BTC' && ['XXBTZUSD', 'BTC/USD', 'XBTUSD'].includes(pair)) ||
        (asset === 'ETH' && pair === 'XETHZUSD');
      return {
        newClientOrderId: () => client.generateNewOrderID(),

        async market() {
          const [info, book] = await Promise.all([
            client.getAssetPairs({ pair: symbol }),
            client.getOrderBook({ pair: symbol, count: 5 }),
          ]);
          if (info.error.length) throw new Error(info.error.join(', '));
          if (book.error.length) throw new Error(book.error.join(', '));
          const item = found(Object.values(info.result)[0], missing);
          const depth = found(Object.values(book.result ?? {})[0], missing);
          return {
            ...common,
            symbol,
            quote: 'USD',
            bid: bestBid(depth.bids),
            ask: bestAsk(depth.asks),
            tick: Number(item.tick_size ?? increment(item.pair_decimals)),
            step: increment(item.lot_decimals),
            minQuantity: Number(item.ordermin ?? 0),
            minValue: Number(item.costmin ?? 0),
            active: item.status === 'online',
          };
        },
        request,
        async validate(o) {
          const result = await client.submitOrder({
            ...request(o),
            validate: true,
          });
          if (result.error?.length) throw new Error(result.error.join(', '));
          return result.result;
        },
        async submit(o) {
          const result = await client.submitOrder(request(o));
          if (result.error.length) throw new Error(result.error.join(', '));
          return {
            orderId: found(
              result.result.txid?.[0],
              'Kraken returned no order ID.',
            ),
            status: 'accepted',
          };
        },
        async open() {
          const result = await client.getOpenOrders();
          if (result.error.length) throw new Error(result.error.join(', '));
          return Object.entries(result.result.open)
            .filter(([, o]) => matches(o.descr.pair))
            .map(([orderId, o]) => ({
              ...common,
              symbol,
              orderId,
              clientOrderId: o.cl_ord_id ?? '',
              side: o.descr.type,
              price: o.descr.price,
              quantity: o.vol,
              filledQuantity: o.vol_exec,
              status: o.status,
            }));
        },
        async status(orderId) {
          const result = await client.getOrders({ txid: orderId });
          if (result.error.length) throw new Error(result.error.join(', '));
          const o = found(result.result[orderId], 'Kraken order not found.');
          if (!matches(o.descr.pair))
            throw new Error('Order belongs to ' + o.descr.pair + '.');
          return {
            ...common,
            symbol,
            orderId,
            clientOrderId: o.cl_ord_id ?? '',
            side: o.descr.type,
            price: o.descr.price,
            quantity: o.vol,
            filledQuantity: o.vol_exec,
            status: o.status,
          };
        },
        async cancel(orderId) {
          const result = await client.cancelOrder({ txid: orderId });
          if (result.error.length) throw new Error(result.error.join(', '));
          if (result.result.count === 0 && !result.result.pending) {
            throw new Error('Kraken did not cancel the order.');
          }
        },
      };
    }

    case 'htx': {
      const client = new HtxClient(
        {
          apiKey: env('HTX_API_KEY'),
          apiSecret: env('HTX_API_SECRET'),
        },
        options,
      );
      const request = (o: PreparedOrder): HtxOrder => ({
        symbol,
        type:
          o.side === 'buy'
            ? o.type === 'market'
              ? 'buy-market'
              : o.type === 'post-only'
                ? 'buy-limit-maker'
                : 'buy-limit'
            : o.type === 'market'
              ? 'sell-market'
              : o.type === 'post-only'
                ? 'sell-limit-maker'
                : 'sell-limit',
        amount:
          o.type === 'market' && o.side === 'buy' ? o.quoteAmount : o.quantity,
        'client-order-id': o.clientOrderId,
        ...(o.type === 'market' ? {} : { price: o.price }),
      });
      return {
        newClientOrderId: () => client.generateNewOrderID(),

        async market() {
          const [info, book] = await Promise.all([
            client.getTradingSymbols(),
            client.getMarketDepth({ symbol, type: 'step0', depth: 5 }),
          ]);
          const item = found(
            info.data.find((s) => s.sc === symbol),
            missing,
          );
          return {
            ...common,
            symbol,
            quote: 'USDT',
            bid: bestBid(book.tick.bids),
            ask: bestAsk(book.tick.asks),
            tick: increment(item.tpp),
            step: increment(item.tap),
            minQuantity: increment(item.tap),
            minValue: 0,
            active: item.state === 'online',
          };
        },
        request,
        async submit(o) {
          const accounts = await client.getAccounts();
          const account = found(
            accounts.data.find(
              (a) => a.type === 'spot' && a.state === 'working',
            ),
            'No active HTX Spot account found.',
          );
          const order: SpotV1OrderPlaceReq = {
            ...request(o),
            'account-id': account.id,
          };
          const result = await client.submitOrder(order);
          if (result.status !== 'ok')
            throw new Error('HTX rejected the order.');
          return { orderId: String(result.data), status: 'accepted' };
        },
        async open() {
          const result = await client.getOpenOrders({ symbol, size: 500 });
          if (result.status !== 'ok')
            throw new Error('HTX open orders request failed.');
          return result.data.map((o) => ({
            ...common,
            symbol,
            orderId: String(o.id),
            clientOrderId: o['client-order-id'] ?? '',
            side: o.type.split('-')[0] ?? '',
            price: o.price ?? '',
            quantity: o.amount ?? '',
            filledQuantity: o['filled-amount'],
            status: o.state,
          }));
        },
        async status(orderId) {
          const result = await client.getOrder({ orderId });
          if (result.status !== 'ok')
            throw new Error('HTX order request failed.');
          const o = found(result.data, 'HTX order not found.');
          if (o.symbol !== symbol)
            throw new Error('Order belongs to ' + o.symbol + '.');
          return {
            ...common,
            symbol,
            orderId: String(o.id),
            clientOrderId: o['client-order-id'],
            side: o.type.split('-')[0] ?? '',
            price: o.price,
            quantity: o.amount,
            filledQuantity: o['field-amount'],
            status: o.state,
          };
        },
        async cancel(orderId) {
          const result = await client.cancelOrderById({ orderId });
          if (result.status !== 'ok')
            throw new Error('HTX did not cancel the order.');
        },
      };
    }
  }
}

type HtxOrder = Omit<SpotV1OrderPlaceReq, 'account-id'>;

function numericId(value: string): number {
  const id = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id <= 0) {
    throw new Error('Hyperliquid order ID must be a positive integer.');
  }
  return id;
}

function clientId(exchange: Exchange): string {
  const hex = randomBytes(16).toString('hex');
  if (exchange === 'coinbase') return randomUUID();
  if (exchange === 'hyperliquid') return '0x' + hex;
  if (exchange === 'gateio') return 't-' + hex.slice(0, 28);
  return hex;
}

export function prepare(
  market: Market,
  side: Side,
  type: OrderType,
  sizing: {
    quantity?: number;
    value?: number;
    price?: number;
    maxValue: number;
  },
): PreparedOrder {
  if (!market.active)
    throw new Error(market.symbol + ' is not open for trading.');
  if (!(market.bid > 0) || !(market.ask > 0) || market.bid >= market.ask) {
    throw new Error('No usable bid and ask on ' + market.exchange + '.');
  }

  let price =
    sizing.price ??
    (type === 'market'
      ? side === 'buy'
        ? market.ask
        : market.bid
      : side === 'buy'
        ? market.bid
        : market.ask);

  if (type !== 'market') {
    let tick = market.tick;
    if (market.exchange === 'hyperliquid') {
      const magnitude = Math.floor(Math.log10(price));
      const significant = Number('1e' + (magnitude - 4));
      tick = Math.max(tick, Math.min(1, significant));
    }
    price = round(price, tick, side);
  }
  if (!(price > 0)) throw new Error('The rounded price must be positive.');

  const rawQuantity = sizing.quantity ?? (sizing.value ?? 20) / price;
  const quantity = round(rawQuantity, market.step, 'buy');
  const value = quantity * price;
  if (quantity <= 0 || quantity < market.minQuantity) {
    throw new Error(
      'Quantity is below the minimum of ' +
        decimal(market.minQuantity) +
        ' on ' +
        market.exchange +
        '.',
    );
  }
  if (value < market.minValue) {
    throw new Error(
      'Order value is below the minimum of ' +
        decimal(market.minValue) +
        ' ' +
        market.quote +
        ' on ' +
        market.exchange +
        '.',
    );
  }
  const checkedValue =
    type === 'market' && market.exchange === 'hyperliquid' && side === 'buy'
      ? value * 1.005
      : type === 'market'
        ? Math.max(value, quantity * (side === 'buy' ? market.ask : market.bid))
        : value;
  if (checkedValue > sizing.maxValue) {
    throw new Error(
      'Order value exceeds --max-value ' + decimal(sizing.maxValue) + '.',
    );
  }
  return {
    exchange: market.exchange,
    symbol: market.symbol,
    quote: market.quote,
    side,
    type,
    quantity: decimal(quantity),
    price:
      type === 'market' ? decimal(Number(price.toFixed(8))) : decimal(price),
    quoteAmount: decimal(round(value, 0.01, 'buy')),
    clientOrderId: clientId(market.exchange),
  };
}

export function isExchange(value: string): value is Exchange {
  return exchanges.some((exchange) => exchange === value);
}

function terminal(exchange: Exchange, status: string): boolean {
  const s = status.toLowerCase().replace(/[-_ ]/g, '');
  if (exchange === 'hyperliquid') {
    return (
      s === 'filled' ||
      s.endsWith('canceled') ||
      s.endsWith('cancelled') ||
      s.endsWith('rejected')
    );
  }
  return [
    'filled',
    'closed',
    'canceled',
    'cancelled',
    'rejected',
    'expired',
    'expiredinmatch',
    'partiallyfilledcanceled',
    'partialcanceled',
    'failed',
    'deactivated',
    'mmpcanceled',
  ].includes(s);
}

async function withTimeout<T>(
  request: Promise<T>,
  exchange: Exchange,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${exchange} request timed out`)),
          20_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createAdapter(
  exchange: Exchange,
  asset: string,
  authenticated: boolean,
  write: boolean,
  test: boolean,
  demo = false,
): Adapter {
  const adapter = createEnvironmentAdapter(
    exchange,
    asset,
    authenticated,
    write,
    test,
    demo,
  );
  if (test && authenticated && write) return adapter;
  const blocked = async (): Promise<never> => {
    throw new Error(
      'Order submission and cancellation require an authenticated test or demo environment.',
    );
  };
  return { ...adapter, submit: blocked, cancel: blocked };
}

export type EnvironmentKind =
  | 'testnet'
  | 'demo'
  | 'sandbox'
  | 'validation'
  | 'local';

interface EnvironmentInfo {
  kind: EnvironmentKind;
  name: string;
  setting: string;
}

export const environments: Record<Exchange, EnvironmentInfo> = {
  hyperliquid: {
    kind: 'testnet',
    name: 'Hyperliquid Testnet',
    setting: 'testnet: true',
  },
  binance: {
    kind: 'testnet',
    name: 'Binance Spot Testnet',
    setting: 'testnet: true',
  },
  bybit: { kind: 'testnet', name: 'Bybit Testnet', setting: 'testnet: true' },
  okx: { kind: 'demo', name: 'OKX Demo Trading', setting: 'demoTrading: true' },
  bitget: {
    kind: 'demo',
    name: 'Bitget Demo Trading',
    setting: 'demoTrading: true',
  },
  kucoin: {
    kind: 'validation',
    name: 'KuCoin order validation',
    setting: 'submitHFOrderTest()',
  },
  gateio: {
    kind: 'testnet',
    name: 'Gate.io TestNet',
    setting: 'useTestnet: true',
  },
  coinbase: {
    kind: 'sandbox',
    name: 'Coinbase Exchange Sandbox',
    setting: 'useSandbox: true',
  },
  kraken: {
    kind: 'validation',
    name: 'Kraken order validation',
    setting: 'validate: true',
  },
  htx: { kind: 'local', name: 'HTX local simulation', setting: 'none' },
};

function environmentName(exchange: Exchange, demo: boolean): string {
  if (demo)
    return exchange === 'binance'
      ? 'Binance Spot Demo Trading'
      : 'Bybit Demo Trading';
  return environments[exchange].name;
}

function credentials(exchange: Exchange, demo = false): string[] {
  if (!testExchanges.includes(exchange)) {
    return credentialNames[exchange].map((name) => 'VALIDATION_' + name);
  }
  const prefix = demo ? 'DEMO_' : 'TEST_';
  if (exchange === 'coinbase') {
    return ['API_KEY', 'API_SECRET', 'API_PASSPHRASE'].map(
      (suffix) => prefix + 'COINBASE_EXCHANGE_' + suffix,
    );
  }
  return credentialNames[exchange].map((name) => prefix + name);
}

type Settled<T> = { data: T; error?: never } | { data?: never; error: string };

async function attempt<T>(
  fn: () => Promise<T>,
  exchange: Exchange,
): Promise<Settled<T>> {
  try {
    return { data: await withTimeout(fn(), exchange) };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

interface Quote {
  symbol: string;
  quote: Market['quote'];
  bid: number | null;
  ask: number | null;
  midpoint: number | null;
  spreadBps: number | null;
  tick: number;
  step: number;
  minQuantity: number;
  minValue: number;
  active: boolean;
}

function quoteOf(m: Market): Quote {
  const bid = m.bid > 0 && Number.isFinite(m.bid) ? m.bid : null;
  const ask = m.ask > 0 && Number.isFinite(m.ask) ? m.ask : null;
  const midpoint =
    bid !== null && ask !== null && ask >= bid ? (bid + ask) / 2 : null;
  return {
    symbol: m.symbol,
    quote: m.quote,
    bid,
    ask,
    midpoint,
    spreadBps:
      midpoint !== null && bid !== null && ask !== null
        ? ((ask - bid) / midpoint) * 10_000
        : null,
    tick: m.tick,
    step: m.step,
    minQuantity: m.minQuantity,
    minValue: m.minValue,
    active: m.active,
  };
}

export async function compareExchange(
  exchange: Exchange,
  asset: string,
  demo = false,
) {
  const hasTest = testExchanges.includes(exchange);
  const [production, testing] = await Promise.all([
    attempt(
      () => createAdapter(exchange, asset, false, false, false).market(),
      exchange,
    ),
    hasTest
      ? attempt(
          () =>
            createAdapter(exchange, asset, false, false, true, demo).market(),
          exchange,
        )
      : Promise.resolve(null),
  ]);
  const live = production.data ? quoteOf(production.data) : null;
  const test = testing?.data ? quoteOf(testing.data) : null;
  const differenceBps =
    live?.midpoint && test?.midpoint && live.quote === test.quote
      ? ((test.midpoint - live.midpoint) / live.midpoint) * 10_000
      : null;
  const changedRules: string[] = [];
  if (live && test) {
    for (const key of [
      'tick',
      'step',
      'minQuantity',
      'minValue',
      'active',
    ] as const) {
      if (live[key] !== test[key]) changedRules.push(key);
    }
  }
  return {
    exchange,
    asset,
    environment: environmentName(exchange, demo),
    kind: demo ? 'demo' : environments[exchange].kind,
    production: live,
    test,
    differenceBps,
    changedRules,
    errors: [
      ...(production.error ? ['production: ' + production.error] : []),
      ...(testing?.error ? ['test: ' + testing.error] : []),
    ],
  };
}

export function previewOrder(
  market: Market,
  value = 25,
  distance = 10,
  maxValue = 100,
  clientOrderId?: string,
): PreparedOrder {
  if (!(market.bid > 0)) throw new Error('No bid on ' + market.exchange + '.');
  const price = market.bid * (1 - distance / 100);
  const target = Math.max(value, market.minValue * 1.02);
  const quantity = Math.max(
    round(market.minQuantity, market.step, 'sell'),
    round(target / price, market.step, 'sell'),
  );
  const first = prepare(market, 'buy', 'post-only', {
    price,
    quantity,
    maxValue: Number.MAX_VALUE,
  });
  const needed = Math.max(
    quantity,
    round(market.minValue / Number(first.price), market.step, 'sell'),
  );
  const order = prepare(market, 'buy', 'post-only', {
    price: Number(first.price),
    quantity: needed,
    maxValue,
  });
  return clientOrderId ? { ...order, clientOrderId } : order;
}

export interface Journal {
  version: 1;
  exchange: Exchange;
  asset: string;
  demo: boolean;
  environment: string;
  account?: string;
  createdAt: string;
  order: PreparedOrder;
  orderId: string | null;
  state: 'submitting' | 'submitted' | 'complete';
  events: {
    at: string;
    event: string;
    status?: string;
    filledQuantity?: string;
    detail?: string;
  }[];
}

function saveJournal(file: string, journal: Journal, create = false): void {
  const body = JSON.stringify(journal, null, 2) + '\n';
  if (create) {
    const fd = openSync(file, 'wx', 0o600);
    try {
      writeFileSync(fd, body);
    } finally {
      closeSync(fd);
    }
    return;
  }
  const temp = file + '.' + randomBytes(6).toString('hex') + '.tmp';
  writeFileSync(temp, body, { flag: 'wx', mode: 0o600 });
  renameSync(temp, file);
}

function record(
  file: string,
  journal: Journal,
  event: string,
  details: { status?: string; filledQuantity?: string; detail?: string } = {},
): void {
  journal.events.push({ at: new Date().toISOString(), event, ...details });
  saveJournal(file, journal);
}

export function readJournal(file: string): Journal {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.exchange !== 'string' ||
    !isExchange(value.exchange) ||
    !testExchanges.includes(value.exchange) ||
    typeof value.asset !== 'string' ||
    !/^[A-Z0-9]{1,15}$/.test(value.asset) ||
    typeof value.demo !== 'boolean' ||
    (value.demo &&
      value.exchange !== 'binance' &&
      value.exchange !== 'bybit') ||
    value.environment !== environmentName(value.exchange, value.demo) ||
    !isRecord(value.order) ||
    value.order.exchange !== value.exchange ||
    value.order.symbol !== symbolFor(value.exchange, value.asset) ||
    typeof value.order.clientOrderId !== 'string' ||
    !(
      value.orderId === null ||
      (typeof value.orderId === 'string' && value.orderId.length > 0)
    ) ||
    !['submitting', 'submitted', 'complete'].includes(String(value.state)) ||
    !Array.isArray(value.events)
  ) {
    throw new Error('Invalid test order journal: ' + file);
  }
  if (value.exchange === 'hyperliquid') {
    const account = requiredEnv(
      'TEST_HYPERLIQUID_ACCOUNT_ADDRESS',
    ).toLowerCase();
    if (value.account !== account)
      throw new Error(
        'The journal belongs to a different Hyperliquid account.',
      );
  }
  return value as unknown as Journal;
}

async function finishCancellation(
  adapter: Adapter,
  file: string,
  journal: Journal,
): Promise<Journal> {
  if (!journal.orderId) {
    const matches = (await adapter.open()).filter(
      (o) => o.clientOrderId === journal.order.clientOrderId,
    );
    const match = matches[0];
    if (!match || matches.length !== 1) {
      throw new Error(
        'No unique open order found for client order ID ' +
          journal.order.clientOrderId +
          '. Check the test account and its order history before trying another order.',
      );
    }
    journal.orderId = match.orderId;
    journal.state = 'submitted';
    record(file, journal, 'recovered');
  }
  const id = journal.orderId;
  let current: OrderState | undefined;
  for (let i = 0; i < 3; i++) {
    try {
      current = await withTimeout(adapter.status(id), journal.exchange);
      break;
    } catch (error) {
      if (i === 2) {
        record(file, journal, 'status-error', { detail: errorMessage(error) });
      } else {
        await sleep(400);
      }
    }
  }
  if (current) {
    record(file, journal, 'status', {
      status: current.status,
      filledQuantity: current.filledQuantity,
    });
  }
  if (!current || !terminal(journal.exchange, current.status)) {
    try {
      await withTimeout(adapter.cancel(id), journal.exchange);
      record(file, journal, 'cancel-requested');
    } catch (error) {
      // The order may have filled or been cancelled between the lookup and cancellation.
      record(file, journal, 'cancel-error', { detail: errorMessage(error) });
    }
  }
  let lastError = '';
  for (let i = 0; i < 5; i++) {
    try {
      current = await withTimeout(adapter.status(id), journal.exchange);
      if (terminal(journal.exchange, current.status)) {
        journal.state = 'complete';
        record(file, journal, 'final', {
          status: current.status,
          filledQuantity: current.filledQuantity,
        });
        return journal;
      }
    } catch (error) {
      lastError = errorMessage(error);
    }
    if (i < 4) await sleep(400);
  }
  throw new Error(
    'Could not confirm that test order ' +
      id +
      ' is closed. Run recover with ' +
      file +
      (lastError ? ': ' + lastError : '.'),
  );
}

export async function runCycle(
  adapter: Adapter,
  options: {
    exchange: Exchange;
    asset: string;
    demo: boolean;
    file: string;
    order: PreparedOrder;
    holdMs?: number;
  },
): Promise<Journal> {
  const { exchange, asset, demo, file, order } = options;
  if (!testExchanges.includes(exchange)) {
    throw new Error(
      exchange +
        ' has no test order environment in this program. Use simulate.',
    );
  }
  if (
    order.exchange !== exchange ||
    order.symbol !== symbolFor(exchange, asset)
  ) {
    throw new Error('The prepared order does not match the selected market.');
  }
  const journal: Journal = {
    version: 1,
    exchange,
    asset,
    demo,
    environment: environmentName(exchange, demo),
    ...(exchange === 'hyperliquid'
      ? {
          account: requiredEnv(
            'TEST_HYPERLIQUID_ACCOUNT_ADDRESS',
          ).toLowerCase(),
        }
      : {}),
    createdAt: new Date().toISOString(),
    order,
    orderId: null,
    state: 'submitting',
    events: [{ at: new Date().toISOString(), event: 'submitting' }],
  };
  saveJournal(file, journal, true);
  let submitted: Submitted;
  try {
    // Never retry an order submission: a timeout can occur after the exchange accepts it.
    submitted = await withTimeout(adapter.submit(order), exchange);
    if (!submitted.orderId || submitted.orderId === 'undefined') {
      throw new Error('The exchange returned no order ID.');
    }
  } catch (error) {
    record(file, journal, 'submission-error', { detail: errorMessage(error) });
    throw new Error(
      errorMessage(error) +
        '. Check ' +
        file +
        ' and use recover; the order was not retried.',
    );
  }
  journal.orderId = submitted.orderId;
  journal.state = 'submitted';
  try {
    record(file, journal, 'submitted', { status: submitted.status });
  } catch (error) {
    // Try to cancel the known order even if saving the journal fails.
    try {
      await withTimeout(adapter.cancel(submitted.orderId), exchange);
    } catch (cancelError) {
      throw new Error(
        'Journal write failed and cancellation failed for test order ' +
          submitted.orderId +
          ': ' +
          errorMessage(cancelError),
      );
    }
    throw error;
  }
  if (options.holdMs) await sleep(options.holdMs);
  return finishCancellation(adapter, file, journal);
}

export function simulateOrder(market: Market, order: PreparedOrder) {
  const events = [
    { event: 'local-preview', status: 'prepared' },
    { event: 'local-submit', status: 'open' },
    { event: 'local-cancel', status: 'cancelled' },
  ];
  const askFill = market.ask > 0 && Number(order.price) >= market.ask;
  return {
    exchange: market.exchange,
    assetMarket: market.symbol,
    environment: 'local simulation',
    sentToExchange: false,
    order,
    crossesBestAsk: askFill,
    bid: market.bid,
    ask: market.ask,
    events,
  };
}

async function streamTest(
  asset: string,
  testnet: boolean,
  seconds: number,
): Promise<unknown> {
  const ws = new WebsocketClient(
    { testnet },
    { ...DefaultLogger, info() {}, trace() {} },
  );
  const topic: WebsocketSubscription = { type: 'l2Book', coin: asset };
  return new Promise((done, reject) => {
    let count = 0;
    let ended = false;
    let latest: {
      bid: number | null;
      ask: number | null;
      time: string;
    } | null = null;
    const stop = (failure?: unknown) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
      ws.closeAll();
      if (failure) reject(failure);
      else if (!count)
        reject(new Error('No WebSocket data received for ' + asset));
      else
        done({
          exchange: 'hyperliquid',
          environment: testnet ? 'Hyperliquid Testnet' : 'production',
          asset,
          messages: count,
          latest,
        });
    };
    const interrupt = () => stop();
    const timer = setTimeout(() => stop(), seconds * 1000);
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    ws.on('message', (event) => {
      if (!ended && event.channel === 'l2Book' && event.data.coin === asset) {
        count++;
        const [bids, asks] = event.data.levels;
        latest = {
          bid: bids[0] ? Number(bids[0].px) : null,
          ask: asks[0] ? Number(asks[0].px) : null,
          time: new Date(event.data.time).toISOString(),
        };
      }
    });
    ws.on('exception', (error) =>
      console.error('WebSocket exception:', errorMessage(error)),
    );
    ws.subscribe([topic]).catch((error: unknown) => stop(error));
  });
}

const help = [
  'Usage: node crypto-testnet-api.mts <command> [options]',
  'Commands: environments, compare, preview, simulate, orders, cycle, recover, validate, coinbase-mock, stream',
  'Options: --exchange hyperliquid,binance --asset BTC --demo --out report.json',
  '         --value 25 --distance 10 --max-value 100 --journal test-order.json',
  '         --submit (cycle only) --cancel (recover only) --seconds 5',
].join('\n');

function optionNumber(
  value: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (
    (value !== undefined && value.trim() === '') ||
    !Number.isFinite(n) ||
    n < min ||
    n > max
  ) {
    throw new Error(
      '--' + name + ' must be between ' + min + ' and ' + max + '.',
    );
  }
  return n;
}

function csv(rows: Awaited<ReturnType<typeof compareExchange>>[]): string {
  const cell = (v: unknown): string => {
    let text = v === null || v === undefined ? '' : String(v);
    if (
      /^[=+@\t\r]/.test(text) ||
      (text.startsWith('-') && typeof v !== 'number')
    )
      text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const header = [
    'exchange',
    'asset',
    'environment',
    'production_symbol',
    'production_midpoint',
    'test_symbol',
    'test_bid',
    'test_ask',
    'test_midpoint',
    'difference_bps',
    'changed_rules',
    'errors',
  ];
  return (
    [
      header.map(cell).join(','),
      ...rows.map((r) =>
        [
          r.exchange,
          r.asset,
          r.environment,
          r.production?.symbol,
          r.production?.midpoint,
          r.test?.symbol,
          r.test?.bid,
          r.test?.ask,
          r.test?.midpoint,
          r.differenceBps,
          r.changedRules.join(';'),
          r.errors.join(';'),
        ]
          .map(cell)
          .join(','),
      ),
    ].join('\n') + '\n'
  );
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      exchange: { type: 'string' },
      asset: { type: 'string' },
      demo: { type: 'boolean' },
      out: { type: 'string' },
      value: { type: 'string' },
      distance: { type: 'string' },
      'max-value': { type: 'string' },
      journal: { type: 'string' },
      submit: { type: 'boolean' },
      cancel: { type: 'boolean' },
      seconds: { type: 'string' },
      production: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  if (positionals.length > 1)
    throw new Error('Use one command. Run --help for usage.');
  const command = positionals[0] ?? 'compare';
  const commands = [
    'environments',
    'compare',
    'preview',
    'simulate',
    'orders',
    'cycle',
    'recover',
    'validate',
    'coinbase-mock',
    'stream',
  ];
  if (!commands.includes(command))
    throw new Error('Unknown command: ' + command);
  const demo = values.demo ?? false;
  const selected =
    values.exchange === undefined
      ? demo
        ? ['binance', 'bybit']
        : [...exchanges]
      : values.exchange.split(',').map((x) => x.trim().toLowerCase());
  const exchangesSelected: Exchange[] = [];
  for (const name of selected) {
    if (!isExchange(name)) throw new Error('Unknown exchange: ' + name);
    if (!exchangesSelected.includes(name)) exchangesSelected.push(name);
  }
  if (demo && command !== 'recover') {
    for (const e of exchangesSelected) {
      if (e !== 'binance' && e !== 'bybit')
        throw new Error('--demo is available for Binance and Bybit only.');
    }
  }
  const asset = (values.asset ?? 'BTC').toUpperCase();
  if (!/^[A-Z0-9]{1,15}$/.test(asset))
    throw new Error('Use an asset such as BTC or ETH.');
  const value = optionNumber(values.value, 25, 'value', 1, 10_000);
  const distance = optionNumber(values.distance, 10, 'distance', 1, 50);
  const maxValue = optionNumber(
    values['max-value'],
    100,
    'max-value',
    1,
    10_000,
  );
  if (values.submit && command !== 'cycle' && command !== 'validate') {
    throw new Error('--submit applies only to cycle and validate.');
  }
  if (values.cancel && command !== 'recover')
    throw new Error('--cancel applies only to recover.');
  if (values.journal && command !== 'cycle' && command !== 'recover') {
    throw new Error('--journal applies only to cycle and recover.');
  }
  if (values.production && command !== 'stream' && command !== 'orders') {
    throw new Error(
      '--production applies only to read-only orders and stream commands.',
    );
  }
  if (values.out) {
    const extension = extname(values.out).toLowerCase();
    if (
      extension !== '.json' &&
      !(extension === '.csv' && command === 'compare')
    ) {
      throw new Error('Use a .json output file, or .csv with compare.');
    }
    if (existsSync(values.out))
      throw new Error('Output file already exists: ' + values.out);
  }
  const one = (): Exchange => {
    const first = exchangesSelected[0];
    if (!values.exchange || exchangesSelected.length !== 1 || !first) {
      throw new Error(command + ' requires one exchange with --exchange.');
    }
    return first;
  };
  let interrupted = false;
  if (command === 'cycle') {
    // Let the current cycle finish cancellation before exiting.
    const mark = () => {
      interrupted = true;
    };
    process.on('SIGINT', mark);
    process.on('SIGTERM', mark);
  }
  let output: unknown;
  let comparisons: Awaited<ReturnType<typeof compareExchange>>[] | undefined;

  switch (command) {
    case 'environments':
      output = exchangesSelected.map((exchange) => ({
        exchange,
        ...environments[exchange],
        name: environmentName(exchange, demo),
        ...(demo ? { kind: 'demo', setting: 'demoTrading: true' } : {}),
        credentials: credentials(exchange, demo),
        ...(exchange === 'hyperliquid'
          ? { signingKey: ['TEST_HYPERLIQUID_API_WALLET_KEY'] }
          : {}),
      }));
      break;
    case 'compare':
      comparisons = await Promise.all(
        exchangesSelected.map((e) => compareExchange(e, asset, demo)),
      );
      output = { checkedAt: new Date().toISOString(), asset, comparisons };
      if (comparisons.some((r) => r.errors.length)) process.exitCode = 1;
      break;
    case 'preview':
    case 'simulate': {
      const results = await Promise.all(
        exchangesSelected.map(async (exchange) => {
          try {
            const test = testExchanges.includes(exchange);
            const adapter = createAdapter(
              exchange,
              asset,
              false,
              false,
              test,
              demo,
            );
            const market = await withTimeout(adapter.market(), exchange);
            const order = previewOrder(
              market,
              value,
              distance,
              maxValue,
              adapter.newClientOrderId?.(),
            );
            return {
              ...(command === 'simulate'
                ? simulateOrder(market, order)
                : {
                    exchange,
                    environment: test
                      ? environmentName(exchange, demo)
                      : 'production market data; local preview only',
                    sentToExchange: false,
                    order,
                  }),
            };
          } catch (error) {
            process.exitCode = 1;
            return { exchange, error: errorMessage(error) };
          }
        }),
      );
      output = results;
      break;
    }
    case 'orders': {
      const exchange = one();
      const production = values.production ?? false;
      if (!production && !testExchanges.includes(exchange)) {
        throw new Error(
          exchange +
            ' uses production for read-only orders. Add --production and VALIDATION_ credentials.',
        );
      }
      const adapter = createAdapter(
        exchange,
        asset,
        true,
        false,
        !production,
        demo,
      );
      const orders = await withTimeout(adapter.open(), exchange);
      output = {
        exchange,
        environment: production
          ? 'production (read-only)'
          : environmentName(exchange, demo),
        orders,
      };
      break;
    }
    case 'cycle': {
      const exchange = one();
      if (!testExchanges.includes(exchange)) {
        throw new Error(
          exchange +
            ' has no test order environment in this program. Use simulate.',
        );
      }
      const publicAdapter = createAdapter(
        exchange,
        asset,
        false,
        false,
        true,
        demo,
      );
      const market = await withTimeout(publicAdapter.market(), exchange);
      const order = previewOrder(
        market,
        value,
        distance,
        maxValue,
        publicAdapter.newClientOrderId?.(),
      );
      if (!values.submit) {
        output = {
          exchange,
          environment: environmentName(exchange, demo),
          sentToExchange: false,
          order,
          request: publicAdapter.request(order),
        };
        break;
      }
      if (!values.journal)
        throw new Error(
          'Set --journal to a new file before submitting a test order.',
        );
      if (existsSync(values.journal))
        throw new Error('Journal already exists: ' + values.journal);
      const adapter = createAdapter(exchange, asset, true, true, true, demo);
      const authenticatedId = adapter.newClientOrderId?.();
      if (authenticatedId) order.clientOrderId = authenticatedId;
      output = await runCycle(adapter, {
        exchange,
        asset,
        demo,
        file: values.journal,
        order,
        holdMs: 1000,
      });
      if (interrupted)
        console.error(
          'Interrupted after completing the test order cancellation check.',
        );
      break;
    }
    case 'recover': {
      if (!values.journal)
        throw new Error('Set --journal to the saved test order journal.');
      const journal = readJournal(values.journal);
      if (
        values.exchange &&
        (exchangesSelected.length !== 1 ||
          exchangesSelected[0] !== journal.exchange)
      ) {
        throw new Error('The selected exchange does not match the journal.');
      }
      if (values.asset && asset !== journal.asset)
        throw new Error('The selected asset does not match the journal.');
      if (demo && !journal.demo)
        throw new Error('The journal does not belong to a demo environment.');
      const adapter = createAdapter(
        journal.exchange,
        journal.asset,
        true,
        values.cancel ?? false,
        true,
        journal.demo,
      );
      if (journal.state === 'complete') {
        output = journal;
      } else if (values.cancel) {
        output = await finishCancellation(adapter, values.journal, journal);
      } else if (journal.orderId) {
        output = {
          exchange: journal.exchange,
          environment: journal.environment,
          order: await withTimeout(
            adapter.status(journal.orderId),
            journal.exchange,
          ),
        };
      } else {
        const orders = await withTimeout(adapter.open(), journal.exchange);
        output = {
          exchange: journal.exchange,
          environment: journal.environment,
          clientOrderId: journal.order.clientOrderId,
          matchingOpenOrders: orders.filter(
            (o) => o.clientOrderId === journal.order.clientOrderId,
          ),
        };
      }
      break;
    }
    case 'validate': {
      const exchange = one();
      if (exchange !== 'kraken' && exchange !== 'kucoin') {
        throw new Error('validate supports Kraken and KuCoin.');
      }
      const adapter = createAdapter(
        exchange,
        asset,
        values.submit ?? false,
        false,
        false,
      );
      const market = await withTimeout(adapter.market(), exchange);
      const order = previewOrder(
        market,
        value,
        distance,
        maxValue,
        adapter.newClientOrderId?.(),
      );
      if (!values.submit) {
        const request = adapter.request(order);
        output = {
          exchange,
          environment: 'production validation only',
          sentToExchange: false,
          request:
            exchange === 'kraken' && isRecord(request)
              ? { ...request, validate: true }
              : request,
        };
      } else {
        if (!adapter.validate)
          throw new Error('Validation is unavailable for ' + exchange);
        const result = await withTimeout(adapter.validate(order), exchange);
        output = {
          exchange,
          environment: 'production validation only',
          orderSentToMarket: false,
          order,
          result: result ?? null,
        };
      }
      break;
    }
    case 'coinbase-mock': {
      const result = await withTimeout(
        new CoinbaseClient(
          { useSandbox: true },
          { timeout: 10_000 },
        ).getAccounts({ limit: 10 }),
        'coinbase',
      );
      output = {
        exchange: 'coinbase',
        environment: 'Coinbase Advanced Trade static sandbox (mock data)',
        accounts: result.accounts.map((a) => ({
          currency: a.currency,
          available: a.available_balance,
        })),
      };
      break;
    }
    case 'stream': {
      if (
        values.exchange &&
        (exchangesSelected.length !== 1 ||
          exchangesSelected[0] !== 'hyperliquid')
      ) {
        throw new Error('stream supports Hyperliquid only.');
      }
      output = await streamTest(
        asset,
        !(values.production ?? false),
        optionNumber(values.seconds, 5, 'seconds', 1, 300),
      );
      break;
    }
  }
  if (values.out) {
    const body =
      extname(values.out).toLowerCase() === '.csv' && comparisons
        ? csv(comparisons)
        : JSON.stringify(output, null, 2) + '\n';
    writeFileSync(values.out, body, { flag: 'wx', mode: 0o600 });
  }
  console.log(JSON.stringify(output, null, 2));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (error: unknown) => {
      console.error(errorMessage(error));
      process.exit(1);
    },
  );
}
