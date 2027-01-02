import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type ExchangeResponse,
  type OrderResponseData,
  type SubmitLimitOrderRequest,
  type SubmitMarketOrderRequest,
  type GetCandlesRequest,
} from '@siebly/hyperliquid-api';
import {
  MainClient as BinanceClient,
  type NewSpotOrderParams,
  type KlinesParams,
} from 'binance';
import {
  RestClientV5 as BybitClient,
  type OrderParamsV5,
  type GetKlineParamsV5,
} from 'bybit-api';
import {
  RestClient as OkxClient,
  type OrderRequest,
  type CandleRequest,
} from 'okx-api';
import {
  RestClientV3 as BitgetClient,
  type PlaceOrderRequestV3,
  RestClientV2 as BitgetCandleClient,
  type SpotCandlesRequestV2,
  type SpotHistoricCandlesRequestV2,
  type SpotCandlestickV2,
} from 'bitget-api';
import {
  SpotClient as KucoinClient,
  type SubmitHFOrderRequest,
  type GetSpotKlinesRequest,
} from 'kucoin-api';
import {
  RestClient as GateClient,
  type SubmitSpotOrderReq,
  type GetSpotCandlesReq,
} from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type SubmitAdvTradeOrderRequest,
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotSubmitOrderParams,
  type SpotGetOHLCParams,
} from '@siebly/kraken-api';
import {
  SpotClient as HtxClient,
  type SpotV1OrderPlaceReq,
  type SpotGetKlineReq,
} from '@siebly/htx-api';
import {
  existsSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  mkdirSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const exchanges = [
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
type Exchange = (typeof exchanges)[number];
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

interface Adapter {
  market(): Promise<Market>;
  request(order: PreparedOrder): unknown;
  submit(order: PreparedOrder): Promise<Submitted>;
  open(): Promise<OrderState[]>;
  status(orderId: string): Promise<OrderState>;
  cancel(orderId: string): Promise<void>;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function errorMessage(error: unknown): string {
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

function symbolFor(exchange: Exchange, asset: string): string {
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

const credentialNames: Record<Exchange, string[]> = {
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

const testExchanges: readonly Exchange[] = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'gateio',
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

function createAdapter(
  exchange: Exchange,
  asset: string,
  authenticated: boolean,
  write: boolean,
  test: boolean,
): Adapter {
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
          testnet: test,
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
          testnet: test,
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
              result.error_response?.message || 'Coinbase rejected the order.',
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
              first?.failure_reason || 'Coinbase did not confirm cancellation.',
            );
          }
        },
      };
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
  if (exchange === 'hyperliquid') return '0x' + hex;
  if (exchange === 'gateio') return 't-' + hex.slice(0, 28);
  return hex;
}

function prepare(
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

function isExchange(value: string): value is Exchange {
  return exchanges.some((exchange) => exchange === value);
}

const INTERVAL_MS = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};
type Interval = keyof typeof INTERVAL_MS;

const PAGE_SIZE = {
  hyperliquid: 1000,
  binance: 1000,
  bybit: 1000,
  okx: 300,
  bitget: 200,
  kucoin: 1000,
  gateio: 1000,
  coinbase: 300,
  kraken: 10_000,
  htx: 2000,
};

interface Candle {
  exchange: Exchange;
  symbol: string;
  interval: Interval;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface Series {
  exchange: Exchange;
  asset: string;
  interval: Interval;
}

type Mapping<T> = Record<Interval, T>;

const BYBIT_INTERVALS: Mapping<GetKlineParamsV5['interval']> = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '1h': '60',
  '4h': '240',
  '1d': 'D',
};
const OKX_INTERVALS: Mapping<NonNullable<CandleRequest['bar']>> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1H',
  '4h': '4H',
  '1d': '1Dutc',
};
const BITGET_INTERVALS: Mapping<SpotCandlesRequestV2['granularity']> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1h',
  '4h': '4h',
  '1d': '1Dutc',
};
const KUCOIN_INTERVALS: Mapping<GetSpotKlinesRequest['type']> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1hour',
  '4h': '4hour',
  '1d': '1day',
};
const COINBASE_INTERVALS: Mapping<
  GetAdvTradePublicProductCandlesRequest['granularity']
> = {
  '1m': 'ONE_MINUTE',
  '5m': 'FIVE_MINUTE',
  '15m': 'FIFTEEN_MINUTE',
  '1h': 'ONE_HOUR',
  '4h': 'ONE_HOUR',
  '1d': 'ONE_DAY',
};
const KRAKEN_INTERVALS: Mapping<NonNullable<SpotGetOHLCParams['interval']>> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '1h': 60,
  '4h': 240,
  '1d': 1440,
};
const HTX_INTERVALS: Mapping<string> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '60min',
  '4h': '4hour',
  '1d': '1day',
};

function candle(
  s: Series,
  symbol: string,
  timestamp: number | string,
  open: number | string,
  high: number | string,
  low: number | string,
  close: number | string,
  volume: number | string,
): Candle {
  const fields = { timestamp, open, high, low, close, volume };
  for (const [name, value] of Object.entries(fields)) {
    if (
      value === undefined ||
      value === null ||
      value === '' ||
      !Number.isFinite(Number(value))
    ) {
      throw new Error(
        `${s.exchange} returned an invalid ${name} value for ${symbol}`,
      );
    }
  }
  return {
    exchange: s.exchange,
    symbol,
    interval: s.interval,
    timestamp: Number(timestamp),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
  };
}

function rowsOrThrow<T>(rows: T[] | undefined | null, exchange: Exchange): T[] {
  if (!Array.isArray(rows))
    throw new Error(`${exchange} returned an invalid candle response`);
  return rows;
}

const BITGET_RECENT_MS = 28 * 86_400_000;

const useTest = process.argv.includes('--test');
const hyperliquid = new HyperliquidClient({ testnet: useTest });
const binance = new BinanceClient({ testnet: useTest });
const bybit = new BybitClient({ testnet: useTest });
const okx = new OkxClient({ demoTrading: useTest });
const bitget = new BitgetCandleClient({ demoTrading: useTest });
const kucoin = new KucoinClient();
const gateio = new GateClient(useTest ? { useTestnet: true } : {});
const coinbase = new CoinbaseClient();
const kraken = new KrakenClient();
const htx = new HtxClient();

interface Window {
  start: number;
  end: number;
}

const sec = (ms: number): number => Math.floor(ms / 1000);

async function requestWindow(s: Series, w: Window): Promise<Candle[]> {
  const { exchange, asset: base, interval } = s;
  const quote = 'USDT';
  const limit = Math.ceil((w.end - w.start) / INTERVAL_MS[interval]);
  const last = w.end - 1;
  const pair = `${base}${quote}`;
  const dashed = `${base}-${quote}`;

  switch (exchange) {
    case 'hyperliquid': {
      const params: GetCandlesRequest = {
        coin: base,
        interval,
        startTime: w.start,
        endTime: last,
      };
      const rows = await hyperliquid.getCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, base, k.t, k.o, k.h, k.l, k.c, k.v),
      );
    }
    case 'binance': {
      const params: KlinesParams = {
        symbol: pair,
        interval,
        startTime: w.start,
        endTime: last,
        limit,
      };
      const rows = await binance.getKlines(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, pair, k[0], k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case 'bybit': {
      const params: GetKlineParamsV5 = {
        category: 'spot',
        symbol: pair,
        interval: BYBIT_INTERVALS[interval],
        start: w.start,
        end: last,
        limit,
      };
      const res = await bybit.getKline(params);
      return rowsOrThrow(res.result?.list, exchange).map((k) =>
        candle(s, pair, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case 'okx': {
      const params: CandleRequest = {
        instId: dashed,
        bar: OKX_INTERVALS[interval],
        before: String(w.start - 1),
        after: String(w.end),
        limit: String(limit),
      };
      if (w.start === 0) delete params.before;
      const rows = await okx.getHistoricCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, dashed, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case 'bitget': {
      const granularity = BITGET_INTERVALS[interval];
      // Bitget historical candles are used for older data.
      let rows: SpotCandlestickV2[];
      if (w.start >= Date.now() - BITGET_RECENT_MS) {
        const params: SpotCandlesRequestV2 = {
          symbol: pair,
          granularity,
          startTime: String(w.start - 1),
          endTime: String(last),
          limit: String(limit),
        };
        rows = (await bitget.getSpotCandles(params)).data;
      } else {
        const params: SpotHistoricCandlesRequestV2 = {
          symbol: pair,
          granularity,
          endTime: String(w.end),
          limit: String(limit),
        };
        rows = (await bitget.getSpotHistoricCandles(params)).data;
      }
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, pair, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case 'kucoin': {
      const params: GetSpotKlinesRequest = {
        symbol: dashed,
        type: KUCOIN_INTERVALS[interval],
        startAt: sec(w.start),
        endAt: sec(last),
      };
      const res = await kucoin.getKlines(params);
      return rowsOrThrow(res.data, exchange).map((k) =>
        candle(s, dashed, Number(k[0]) * 1000, k[1], k[3], k[4], k[2], k[5]),
      );
    }
    case 'gateio': {
      const symbol = `${base}_${quote}`;
      const params: GetSpotCandlesReq = {
        currency_pair: symbol,
        interval,
        from: sec(w.start),
        to: sec(last),
      };
      const rows = await gateio.getSpotCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, symbol, Number(k[0]) * 1000, k[5], k[3], k[4], k[2], k[6]),
      );
    }
    case 'coinbase': {
      const symbol = `${base}-${quote === 'USDT' ? 'USD' : quote}`;
      const params: GetAdvTradePublicProductCandlesRequest = {
        product_id: symbol,
        start: String(sec(w.start)),
        end: String(sec(last)),
        granularity: COINBASE_INTERVALS[interval],
        limit,
      };
      const res = await coinbase.getPublicProductCandles(params);
      return rowsOrThrow(res.candles, exchange).map((k) =>
        candle(
          s,
          symbol,
          Number(k.start) * 1000,
          k.open,
          k.high,
          k.low,
          k.close,
          k.volume,
        ),
      );
    }
    case 'kraken': {
      const symbol = `${base}${quote === 'USDT' ? 'USD' : quote}`;
      const params: SpotGetOHLCParams = {
        pair: symbol,
        interval: KRAKEN_INTERVALS[interval],
        since: Math.max(0, sec(w.start) - 1),
      };
      const res = await kraken.getCandles(params);
      const key = Object.keys(res.result ?? {}).find((k) => k !== 'last');
      if (!key) return [];
      const rows = res.result[key];
      if (!Array.isArray(rows))
        throw new Error('kraken returned an invalid candle response');
      return rows.map((k) =>
        candle(s, symbol, Number(k[0]) * 1000, k[1], k[2], k[3], k[4], k[6]),
      );
    }
    case 'htx': {
      const symbol = pair.toLowerCase();
      const params: SpotGetKlineReq = {
        symbol,
        period: HTX_INTERVALS[interval],
        size: 2000,
      };
      const res = await htx.getKlines(params);
      return rowsOrThrow(res.data, exchange).map((k) =>
        candle(
          s,
          symbol,
          k.id * 1000,
          k.open,
          k.high,
          k.low,
          k.close,
          k.amount,
        ),
      );
    }
    default: {
      const exhaustive: never = exchange;
      throw new Error(`Unsupported exchange "${String(exhaustive)}"`);
    }
  }
}

interface Download {
  exchange: Exchange;
  candles: Candle[];
  missing: number[];
  requests: number;
  error?: string;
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

async function download(
  series: Series,
  start: number,
  end: number,
): Promise<Download> {
  const { exchange, interval } = series;
  const step = INTERVAL_MS[interval];
  const sourceInterval: Interval =
    exchange === 'coinbase' && interval === '4h'
      ? '1h'
      : exchange === 'htx' && interval === '1d'
        ? '4h'
        : interval;
  const sourceStep = INTERVAL_MS[sourceInterval];
  const ratio = step / sourceStep;
  // Keep each page on whole output intervals, so aggregation never spans pages.
  const pageSteps = Math.max(1, Math.floor(PAGE_SIZE[exchange] / ratio));
  const collected = new Map<number, Candle>();
  let requests = 0;
  let failure: string | undefined;

  try {
    for (let cursor = start; cursor < end; cursor += pageSteps * step) {
      const window = {
        start: cursor,
        end: Math.min(end, cursor + pageSteps * step),
      };
      requests++;
      const rows = await withTimeout(
        requestWindow({ ...series, interval: sourceInterval }, window),
        exchange,
      );
      for (const row of rows) {
        if (row.timestamp >= window.start && row.timestamp < window.end) {
          if (row.timestamp % sourceStep !== 0) {
            throw new Error(
              `${exchange} returned a candle that is not aligned to UTC`,
            );
          }
          collected.set(row.timestamp, row);
        }
      }
    }
  } catch (error) {
    failure = errorMessage(error);
  }

  const candles: Candle[] = [];
  const missing: number[] = [];
  for (let time = start; time < end; time += step) {
    const parts: Candle[] = [];
    for (let offset = 0; offset < step; offset += sourceStep) {
      const part = collected.get(time + offset);
      if (part) parts.push(part);
    }
    // Never invent a candle. An aggregated candle needs every source interval.
    if (parts.length !== ratio) {
      missing.push(time);
      continue;
    }
    const [first] = parts;
    const last = parts[parts.length - 1];
    if (!first || !last) continue;
    candles.push({
      ...first,
      interval,
      high: Math.max(...parts.map((part) => part.high)),
      low: Math.min(...parts.map((part) => part.low)),
      close: last.close,
      volume: parts.reduce((sum, part) => sum + part.volume, 0),
    });
  }
  return {
    exchange,
    candles,
    missing,
    requests,
    ...(failure ? { error: failure } : {}),
  };
}
const rules = ['trend', 'rsi', 'breakout'] as const;
type Rule = (typeof rules)[number];

interface Config {
  asset: string;
  selected: Exchange[];
  interval: Interval;
  rule: Rule;
  fast: number;
  slow: number;
  value: number;
  maxPositions: number;
  maxOrders: number;
  stop: number;
  take: number;
  maxSpread: number;
  maxLoss: number;
  slippage: number;
  costBps: number;
}

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface SignalRow {
  time: number;
  close: number;
  fast: number;
  slow: number;
  rsi: number;
  entry: boolean;
  exit: boolean;
}

function isInterval(value: string): value is Interval {
  return Object.hasOwn(INTERVAL_MS, value);
}
function isRule(value: string): value is Rule {
  return rules.some((rule) => rule === value);
}
function warmup(c: Config): number {
  return Math.max(c.slow + 1, c.fast + 1, 60);
}
function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

// #region rules
export function evaluate(
  bars: Bar[],
  index: number,
  c: Pick<Config, 'rule' | 'fast' | 'slow'>,
): SignalRow | null {
  if (index < Math.max(c.slow + 1, c.fast + 1, 60)) return null;
  const current = bars[index];
  if (!current) return null;
  const closes = bars
    .slice(Math.max(0, index - 119), index + 1)
    .map((b) => b.close);
  const previous = closes.slice(0, -1);
  const fast = mean(closes.slice(-c.fast));
  const slow = mean(closes.slice(-c.slow));
  const previousFast = mean(previous.slice(-c.fast));
  const previousSlow = mean(previous.slice(-c.slow));

  function rsi(values: number[]): number {
    const recent = values.slice(-57);
    let gain = 0;
    let loss = 0;
    for (let i = 1; i <= 14; i++) {
      const change = (recent[i] ?? 0) - (recent[i - 1] ?? 0);
      gain += Math.max(0, change) / 14;
      loss += Math.max(0, -change) / 14;
    }
    for (let i = 15; i < recent.length; i++) {
      const change = (recent[i] ?? 0) - (recent[i - 1] ?? 0);
      gain = (gain * 13 + Math.max(0, change)) / 14;
      loss = (loss * 13 + Math.max(0, -change)) / 14;
    }
    if (loss === 0) return gain === 0 ? 50 : 100;
    return 100 - 100 / (1 + gain / loss);
  }

  const strength = rsi(closes);
  let entry: boolean;
  let exit: boolean;
  if (c.rule === 'trend') {
    entry = previousFast <= previousSlow && fast > slow;
    exit = fast < slow;
  } else if (c.rule === 'rsi') {
    entry = rsi(previous) < 30 && strength >= 30;
    exit = strength >= 50;
  } else {
    const channel = bars.slice(index - c.slow, index);
    entry = current.close > Math.max(...channel.map((b) => b.high));
    exit = current.close < fast;
  }
  return {
    time: current.time,
    close: current.close,
    fast,
    slow,
    rsi: strength,
    entry,
    exit,
  };
}
// #endregion rules

export function continuous(data: Candle[], c: Config, now = Date.now()): Bar[] {
  const step = INTERVAL_MS[c.interval];
  const sorted = [...data]
    .filter((b) => b.timestamp + step <= now)
    .sort((a, b) => a.timestamp - b.timestamp);
  let result: Bar[] = [];
  for (const b of sorted) {
    if (
      ![b.timestamp, b.open, b.high, b.low, b.close].every(Number.isFinite) ||
      b.open <= 0 ||
      b.low <= 0 ||
      b.close <= 0 ||
      b.high < Math.max(b.open, b.close, b.low) ||
      b.low > Math.min(b.open, b.close)
    ) {
      throw new Error(b.exchange + ' returned an invalid candle.');
    }
    const last = result.at(-1);
    if (last && b.timestamp === last.time) continue;
    if (last && b.timestamp - last.time !== step) result = [];
    result.push({
      time: b.timestamp,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
    });
  }
  if (result.length <= warmup(c)) {
    throw new Error(
      'Only ' +
        result.length +
        ' continuous closed candles; need at least ' +
        (warmup(c) + 1) +
        '.',
    );
  }
  return result;
}

async function loadBars(
  exchange: Exchange,
  c: Config,
  count: number,
): Promise<Bar[]> {
  const step = INTERVAL_MS[c.interval];
  const end = Math.floor(Date.now() / step) * step;
  const data = await download(
    { exchange, asset: c.asset, interval: c.interval },
    end - count * step,
    end,
  );
  if (data.error) throw new Error(exchange + ': ' + data.error);
  const bars = continuous(data.candles, c);
  const last = found(bars.at(-1), 'No candles from ' + exchange);
  if (Date.now() - (last.time + step) > 2 * step) {
    throw new Error(exchange + ' returned stale candles.');
  }
  return bars;
}

interface Position {
  quantity: number;
  entry: number;
  opened: string;
}
interface Execution {
  time: string;
  exchange: Exchange;
  quote: Market['quote'];
  side: Side;
  quantity: number;
  price: number;
  reason: string;
  orderId: string;
  clientOrderId: string;
}
interface Pending {
  order: PreparedOrder;
  orderId: string | null;
  referencePrice: number;
  reason: string;
  applied: number;
}
interface Session {
  version: 1;
  mode: 'paper' | 'live';
  environment: 'production' | 'test';
  account?: string;
  config: Config;
  positions: Partial<Record<Exchange, Position>>;
  processed: Partial<Record<Exchange, number>>;
  marks: Partial<Record<Exchange, number>>;
  pending: Partial<Record<Exchange, Pending>>;
  executions: Execution[];
  realised: number;
  orders: number;
  halted: boolean;
}

function exitReason(
  position: Position,
  price: number,
  signal: SignalRow | null,
  c: Config,
): string | null {
  if (price <= position.entry * (1 - c.stop / 100)) return 'stop loss';
  if (price >= position.entry * (1 + c.take / 100)) return 'take profit';
  if (signal?.exit) return c.rule + ' exit';
  return null;
}

interface BacktestTrade {
  side: Side;
  time: string;
  price: number;
  quantity: number;
  cost: number;
  reason: string;
}

// #region backtest
export function backtest(bars: Bar[], c: Config) {
  let position: Position | undefined;
  let realised = 0;
  let costs = 0;
  let peak = 0;
  let drawdown = 0;
  const trades: BacktestTrade[] = [];

  function buy(price: number, time: number) {
    const fill = price * (1 + c.slippage / 100);
    const quantity = c.value / fill;
    const cost = (c.value * c.costBps) / 10_000;
    costs += cost;
    realised -= cost;
    position = { quantity, entry: fill, opened: new Date(time).toISOString() };
    trades.push({
      side: 'buy',
      time: new Date(time).toISOString(),
      price: fill,
      quantity,
      cost,
      reason: c.rule + ' entry',
    });
  }
  function sell(price: number, time: number, reason: string) {
    if (!position) return;
    const fill = price * (1 - c.slippage / 100);
    const cost = (position.quantity * fill * c.costBps) / 10_000;
    costs += cost;
    realised += position.quantity * (fill - position.entry) - cost;
    trades.push({
      side: 'sell',
      time: new Date(time).toISOString(),
      price: fill,
      quantity: position.quantity,
      cost,
      reason,
    });
    position = undefined;
  }

  for (let i = warmup(c) + 1; i < bars.length; i++) {
    const bar = found(bars[i], 'Missing backtest candle');
    const signal = evaluate(bars, i - 1, c);
    if (position && signal?.exit) sell(bar.open, bar.time, c.rule + ' exit');
    if (!position && signal?.entry) {
      // Do not immediately reverse an exit on the same candle.
      if (trades.at(-1)?.time !== new Date(bar.time).toISOString())
        buy(bar.open, bar.time);
    }
    if (position) {
      const stop = position.entry * (1 - c.stop / 100);
      const take = position.entry * (1 + c.take / 100);
      if (bar.low <= stop)
        sell(Math.min(bar.open, stop), bar.time, 'stop loss');
      else if (bar.high >= take)
        sell(Math.max(bar.open, take), bar.time, 'take profit');
    }
    const equity =
      realised +
      (position ? position.quantity * (bar.close - position.entry) : 0);
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
  }
  const last = found(bars.at(-1), 'No backtest candles');
  if (position)
    sell(last.close, last.time + INTERVAL_MS[c.interval], 'end of backtest');
  peak = Math.max(peak, realised);
  drawdown = Math.max(drawdown, peak - realised);
  return {
    rule: c.rule,
    from: new Date(
      found(bars[warmup(c) + 1], 'Not enough backtest candles').time,
    ).toISOString(),
    to: new Date(last.time + INTERVAL_MS[c.interval]).toISOString(),
    orders: trades.length,
    netChange: realised,
    tradingCosts: costs,
    maxDrawdown: drawdown,
    trades,
  };
}
// #endregion backtest

function save(file: string, state: Session): void {
  const temp = file + '.' + process.pid + '.tmp';
  writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  renameSync(temp, file);
}

function readSession(file: string): Session {
  const state = JSON.parse(readFileSync(file, 'utf8')) as Session;
  if (
    state.version !== 1 ||
    (state.mode !== 'paper' && state.mode !== 'live') ||
    !state.config ||
    !Array.isArray(state.config.selected) ||
    !state.config.selected.every(isExchange) ||
    !state.positions ||
    !state.processed ||
    !state.pending ||
    !state.marks ||
    !Array.isArray(state.executions)
  ) {
    throw new Error('Invalid session file: ' + file);
  }
  return state;
}

function lock(file: string): () => void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const path = file + '.lock';
  let fd: number;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (error) {
    throw new Error('Cannot lock ' + file + ': ' + errorMessage(error));
  }
  writeFileSync(fd, String(process.pid) + '\n');
  closeSync(fd);
  return () => unlinkSync(path);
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

function openStatus(status: string): boolean {
  const s = status.toLowerCase().replace(/[-_ ]/g, '');
  return [
    'open',
    'new',
    'live',
    'created',
    'active',
    'partiallyfilled',
    'partialfilled',
    'submitted',
    'resting',
    'triggered',
  ].includes(s);
}

export function applyFill(
  state: Session,
  exchange: Exchange,
  side: Side,
  quantity: number,
  price: number,
  quote: Market['quote'],
  reason: string,
  orderId = '',
  clientOrderId = '',
  costRate = 0,
): void {
  if (quantity <= 0) return;
  const now = new Date().toISOString();
  if (side === 'buy') {
    const old = state.positions[exchange];
    if (old) {
      const total = old.quantity + quantity;
      state.positions[exchange] = {
        quantity: total,
        entry: (old.entry * old.quantity + price * quantity) / total,
        opened: old.opened,
      };
    } else {
      state.positions[exchange] = { quantity, entry: price, opened: now };
    }
  } else {
    const old = found(
      state.positions[exchange],
      'No recorded position for ' + exchange,
    );
    if (quantity > old.quantity + Math.max(1e-10, old.quantity * 1e-8)) {
      throw new Error(
        'Sold quantity exceeds the recorded ' + exchange + ' position.',
      );
    }
    state.realised += quantity * (price - old.entry);
    const remaining = old.quantity - quantity;
    if (remaining <= Math.max(1e-12, old.quantity * 1e-10))
      delete state.positions[exchange];
    else state.positions[exchange] = { ...old, quantity: remaining };
  }
  state.realised -= quantity * price * costRate;
  state.executions.push({
    time: now,
    exchange,
    quote,
    side,
    quantity,
    price,
    reason,
    orderId,
    clientOrderId,
  });
}

function sessionChange(state: Session): number {
  let result = state.realised;
  for (const exchange of state.config.selected) {
    const p = state.positions[exchange];
    if (p)
      result += p.quantity * ((state.marks[exchange] ?? p.entry) - p.entry);
  }
  return result;
}

function summary(state: Session) {
  return {
    mode: state.mode,
    environment: state.environment,
    halted: state.halted,
    orders: state.orders,
    estimatedChange: sessionChange(state),
    exchanges: state.config.selected.map((exchange) => {
      const p = state.positions[exchange];
      return {
        exchange,
        symbol: symbolFor(exchange, state.config.asset),
        position: p?.quantity ?? 0,
        entry: p?.entry ?? null,
        mark: state.marks[exchange] ?? null,
        pending: state.pending[exchange]?.order.clientOrderId ?? null,
      };
    }),
  };
}

function spread(m: Market): number {
  if (!(m.bid > 0) || !(m.ask > 0) || m.bid >= m.ask) {
    throw new Error('No usable bid and ask on ' + m.exchange + '.');
  }
  return ((m.ask - m.bid) / ((m.ask + m.bid) / 2)) * 100;
}

// #region reconcile
export async function reconcile(
  state: Session,
  exchange: Exchange,
  adapter: Pick<Adapter, 'status' | 'cancel'>,
  persist: () => void,
  attempts = 3,
  wait: (ms: number) => Promise<unknown> = sleep,
): Promise<void> {
  const pending = state.pending[exchange];
  if (!pending) return;
  if (!pending.orderId) {
    throw new Error(
      exchange +
        ' submission is unresolved. Check client order ID ' +
        pending.order.clientOrderId +
        ' on the exchange, then use the attach command.',
    );
  }
  let cancelled = false;
  for (let i = 0; i < attempts + 3; i++) {
    const current = await adapter.status(pending.orderId);
    if (
      current.orderId !== pending.orderId ||
      current.side !== pending.order.side
    ) {
      throw new Error(
        'Order details do not match the saved ' + exchange + ' order.',
      );
    }
    if (
      current.clientOrderId &&
      current.clientOrderId !== pending.order.clientOrderId
    ) {
      throw new Error(
        'Client order ID does not match the saved ' + exchange + ' order.',
      );
    }
    const filled = Number(current.filledQuantity);
    const requested = Number(pending.order.quantity);
    if (
      current.filledQuantity === '' ||
      !Number.isFinite(filled) ||
      filled < pending.applied ||
      filled > requested + Math.max(1e-10, requested * 1e-8)
    ) {
      throw new Error(exchange + ' returned an inconsistent filled quantity.');
    }
    const delta = filled - pending.applied;
    if (delta > 0) {
      applyFill(
        state,
        exchange,
        pending.order.side,
        delta,
        pending.referencePrice,
        pending.order.quote,
        pending.reason,
        pending.orderId,
        pending.order.clientOrderId,
      );
      pending.applied = filled;
      persist();
    }
    if (filled >= requested || terminal(exchange, current.status)) {
      delete state.pending[exchange];
      persist();
      return;
    }
    if (i >= attempts - 1 && !cancelled && openStatus(current.status)) {
      cancelled = true;
      try {
        await adapter.cancel(pending.orderId);
      } catch (error) {
        // The order may have filled between the status request and cancellation.
        console.error(exchange + ' cancellation: ' + errorMessage(error));
      }
    }
    if (i < attempts + 2) await wait(1000);
  }
  throw new Error(
    exchange +
      ' order ' +
      pending.orderId +
      ' is still pending. Run reconcile later.',
  );
}
// #endregion reconcile

function csvCell(value: string | number): string {
  let text = String(value);
  if (/^[=+@\-\t\r]/.test(text) && typeof value !== 'number') text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

function numberOption(
  value: string,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = Number(value);
  if (
    value.trim() === '' ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  ) {
    throw new Error(
      '--' +
        name +
        ' must be ' +
        (integer ? 'an integer ' : '') +
        'from ' +
        min +
        ' to ' +
        max +
        '.',
    );
  }
  return n;
}

async function main(): Promise<void> {
  const optionNames = [
    'asset',
    'exchange',
    'interval',
    'rule',
    'fast',
    'slow',
    'value',
    'max-positions',
    'max-orders',
    'stop',
    'take',
    'max-spread',
    'max-loss',
    'slippage',
    'cost-bps',
    'candles',
    'state',
    'minutes',
    'poll',
    'out',
    'order-id',
    'mode',
  ] as const;
  const options: Record<string, { type: 'string' | 'boolean' }> = {
    test: { type: 'boolean' },
    submit: { type: 'boolean' },
    json: { type: 'boolean' },
    help: { type: 'boolean' },
  };
  for (const name of optionNames) options[name] = { type: 'string' };
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options,
  });
  const command = positionals[0] ?? 'scan';
  if (values.help) {
    console.log(
      [
        'node crypto-algorithmic-trading.mts scan|backtest|paper|live [options]',
        'node crypto-algorithmic-trading.mts status|reconcile|export|attach --state session.json',
        '--exchange hyperliquid,binance --asset BTC --interval 1h',
        '--rule trend|rsi|breakout --fast 10 --slow 30 --value 50',
        '--minutes 0 --poll 60 --state session.json --test --json',
        'Live orders require live --exchange NAME --submit.',
      ].join('\n'),
    );
    return;
  }
  if (
    positionals.length > 1 ||
    ![
      'scan',
      'backtest',
      'paper',
      'live',
      'status',
      'reconcile',
      'export',
      'attach',
    ].includes(command)
  )
    throw new Error('Unknown command. Use --help.');

  const get = (name: string, fallback: string): string => {
    const value = values[name];
    return typeof value === 'string' ? value : fallback;
  };
  const n = (
    name: string,
    fallback: string,
    min: number,
    max: number,
    integer = false,
  ) => numberOption(get(name, fallback), name, min, max, integer);
  const test = values.test === true;
  if (values.submit === true && command !== 'live') {
    throw new Error('--submit applies only to live.');
  }
  if (command === 'live' && values.submit !== true) {
    throw new Error(
      'Use scan to preview signals. Add --submit to live to send exchange orders.',
    );
  }

  const mode = command === 'live' ? 'live' : 'paper';
  const file = resolve(
    get('state', 'algorithmic-' + mode + (test ? '-test' : '') + '.json'),
  );
  const print = (data: unknown) => {
    if (values.json === true) console.log(JSON.stringify(data, null, 2));
    else if (Array.isArray(data)) console.table(data);
    else console.log(JSON.stringify(data, null, 2));
  };

  const adapters = new Map<string, Adapter>();
  function adapterFor(
    e: Exchange,
    asset: string,
    authenticated: boolean,
  ): Adapter {
    const key = e + ':' + asset + ':' + authenticated;
    let adapter = adapters.get(key);
    if (!adapter) {
      adapter = createAdapter(e, asset, authenticated, authenticated, test);
      adapters.set(key, adapter);
    }
    return adapter;
  }

  if (['status', 'reconcile', 'export', 'attach'].includes(command)) {
    const initial = readSession(file);
    if (command === 'status') {
      print(summary(initial));
      return;
    }
    if (command === 'export') {
      const out = get('out', '');
      if (!out) throw new Error('Specify --out executions.csv.');
      if (resolve(out) === file || resolve(out) === file + '.lock') {
        throw new Error(
          'Choose an export path different from the session files.',
        );
      }
      const columns = [
        'time',
        'exchange',
        'quote',
        'side',
        'quantity',
        'price',
        'reason',
        'orderId',
        'clientOrderId',
      ] as const;
      const lines = [columns.join(',')];
      for (const row of initial.executions) {
        lines.push(columns.map((column) => csvCell(row[column])).join(','));
      }
      writeFileSync(out, lines.join('\n') + '\n', { mode: 0o600 });
      console.log(
        'Exported ' + initial.executions.length + ' executions to ' + out,
      );
      return;
    }
    const unlock = lock(file);
    try {
      const state = readSession(file);
      checkEnvironment(state, test);
      if (state.mode !== 'live')
        throw new Error(command + ' requires a live session.');
      if (command === 'attach') {
        const e = get('exchange', '');
        if (!isExchange(e)) throw new Error('Specify one --exchange.');
        const pending = found(state.pending[e], 'No pending order for ' + e);
        if (pending.orderId)
          throw new Error('This order already has an exchange order ID.');
        const id = get('order-id', '');
        if (!id) throw new Error('Specify --order-id.');
        const adapter = adapterFor(e, state.config.asset, true);
        const current = await adapter.status(id);
        if (current.clientOrderId !== pending.order.clientOrderId) {
          throw new Error(
            'The exchange order does not have the saved client order ID.',
          );
        }
        pending.orderId = id;
        save(file, state);
      }
      await reconcileAll(state, file);
      print(summary(state));
    } finally {
      unlock();
    }
    return;
  }

  async function reconcileAll(
    state: Session,
    path: string,
  ): Promise<Set<Exchange>> {
    const failed = new Set<Exchange>();
    for (const e of state.config.selected) {
      if (!state.pending[e]) continue;
      try {
        await reconcile(state, e, adapterFor(e, state.config.asset, true), () =>
          save(path, state),
        );
      } catch (error) {
        failed.add(e);
        console.error(e + ': ' + errorMessage(error));
        process.exitCode = 1;
      }
    }
    return failed;
  }

  const interval = get('interval', '1h');
  if (!isInterval(interval)) throw new Error('Invalid --interval.');
  const rule = get('rule', 'trend');
  if (!isRule(rule)) throw new Error('Invalid --rule.');
  const asset = get('asset', 'BTC').toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset)) throw new Error('Invalid --asset.');
  const selected: Exchange[] = [];
  const names =
    typeof values.exchange === 'string'
      ? values.exchange.toLowerCase().split(',')
      : exchanges.filter((e) => !test || testExchanges.includes(e));
  for (const name of names) {
    if (!isExchange(name)) throw new Error('Unknown exchange: ' + name);
    if (!selected.includes(name)) selected.push(name);
    if (test && !testExchanges.includes(name)) {
      throw new Error(
        name + ' has no test environment configured in this program.',
      );
    }
  }
  const config: Config = {
    asset,
    selected,
    interval,
    rule,
    fast: n('fast', '10', 2, 50, true),
    slow: n('slow', '30', 3, 55, true),
    value: n('value', '50', 1, 100_000),
    maxPositions: n('max-positions', '3', 1, 10, true),
    maxOrders: n('max-orders', '20', 1, 10000, true),
    stop: n('stop', '2', 0.1, 50),
    take: n('take', '4', 0.1, 100),
    maxSpread: n('max-spread', '0.5', 0.01, 10),
    maxLoss: n('max-loss', '100', 1, 1_000_000),
    slippage: n('slippage', '0.1', 0, 2),
    costBps: n('cost-bps', '10', 0, 1000),
  };
  if (config.fast >= config.slow)
    throw new Error('--fast must be smaller than --slow.');
  const count = n(
    'candles',
    command === 'backtest' ? '500' : '150',
    warmup(config) + 2,
    700,
    true,
  );
  const minutes = n('minutes', '0', 0, 10080);
  const poll = n('poll', '60', 5, 3600, true);

  if (command === 'scan' || command === 'backtest') {
    const reports: Record<string, unknown>[] = [];
    await Promise.all(
      selected.map(async (exchange) => {
        try {
          const bars = await loadBars(exchange, config, count);
          if (command === 'scan') {
            const signal = found(
              evaluate(bars, bars.length - 1, config),
              'Not enough candles',
            );
            reports.push({
              exchange,
              symbol: symbolFor(exchange, asset),
              closed: new Date(
                signal.time + INTERVAL_MS[interval],
              ).toISOString(),
              price: signal.close,
              fast: signal.fast,
              slow: signal.slow,
              rsi: signal.rsi,
              entry: signal.entry,
              exit: signal.exit,
            });
          } else {
            const chosen = values.rule === undefined ? rules : [rule];
            for (const r of chosen) {
              const { trades: backtestTrades, ...report } = backtest(bars, {
                ...config,
                rule: r,
              });
              const quote =
                exchange === 'hyperliquid'
                  ? 'USDC'
                  : exchange === 'coinbase' || exchange === 'kraken'
                    ? 'USD'
                    : 'USDT';
              reports.push({
                exchange,
                quote,
                ...report,
                ...(values.json === true ? { trades: backtestTrades } : {}),
              });
            }
          }
        } catch (error) {
          console.error(exchange + ': ' + errorMessage(error));
          process.exitCode = 1;
        }
      }),
    );
    reports.sort(
      (a, b) =>
        exchanges.indexOf(a.exchange as Exchange) -
        exchanges.indexOf(b.exchange as Exchange),
    );
    print(reports);
    return;
  }

  if (command === 'live') {
    if (values.exchange === undefined)
      throw new Error('Specify --exchange for live trading.');
    if (values['cost-bps'] !== undefined) {
      throw new Error('--cost-bps applies to backtest and paper trading.');
    }
    for (const e of selected) {
      for (const name of credentialNames[e]) required(name);
      if (e === 'hyperliquid') required('HYPERLIQUID_API_WALLET_KEY');
    }
  }

  const unlock = lock(file);
  const controller = new AbortController();
  const stopProcess = () => controller.abort();
  process.on('SIGINT', stopProcess);
  process.on('SIGTERM', stopProcess);
  try {
    const environment = test ? 'test' : 'production';
    let state: Session;
    if (existsSync(file)) {
      state = readSession(file);
      checkEnvironment(state, test);
      if (state.mode !== mode)
        throw new Error('Use a separate session file for ' + mode + '.');
      if (JSON.stringify(state.config) !== JSON.stringify(config)) {
        throw new Error(
          'Session settings differ. Repeat the original options or use a new --state file.',
        );
      }
    } else {
      state = {
        version: 1,
        mode,
        environment,
        config,
        positions: {},
        processed: {},
        marks: {},
        pending: {},
        executions: [],
        realised: 0,
        orders: 0,
        halted: false,
      };
      if (mode === 'live' && selected.includes('hyperliquid')) {
        state.account = required('HYPERLIQUID_ACCOUNT_ADDRESS').toLowerCase();
      }
      save(file, state);
    }
    checkEnvironment(state, test);

    const deadline = Date.now() + minutes * 60_000;
    const history = new Map<Exchange, Bar[]>();

    async function trade(
      e: Exchange,
      side: Side,
      market: Market,
      reason: string,
    ): Promise<void> {
      const c = state.config;
      const position = state.positions[e];
      const reference = side === 'buy' ? market.ask : market.bid;
      if (!market.active)
        throw new Error(market.symbol + ' is not open for trading.');
      const currentSpread = spread(market);
      if (side === 'buy' && currentSpread > c.maxSpread) {
        throw new Error('Spread on ' + e + ' exceeds --max-spread.');
      }
      if (side === 'sell' && !position)
        throw new Error('No position to close.');
      const price =
        side === 'buy'
          ? reference * (1 + c.slippage / 100)
          : reference * (1 - c.slippage / 100);

      // Entries reserve room for their eventual exit order.
      if (
        side === 'buy' &&
        state.orders + activePositions(state) + 2 > c.maxOrders
      ) {
        throw new Error('The --max-orders limit prevents a new entry.');
      }
      const order = prepare(market, side, 'limit', {
        ...(side === 'buy'
          ? { value: c.value }
          : { quantity: found(position, 'No position').quantity }),
        price,
        maxValue:
          side === 'buy'
            ? c.value * 1.001
            : Math.max(
                c.value * 10,
                found(position, 'No position').quantity * price * 1.001,
              ),
      });

      if (state.mode === 'paper') {
        const fill =
          side === 'buy'
            ? market.ask * (1 + c.slippage / 100)
            : market.bid * (1 - c.slippage / 100);
        const quantity =
          side === 'sell'
            ? found(position, 'No position').quantity
            : Number(order.quantity);
        applyFill(
          state,
          e,
          side,
          quantity,
          fill,
          market.quote,
          reason,
          '',
          '',
          c.costBps / 10_000,
        );
        state.orders++;
        save(file, state);
        console.error(
          e +
            ': paper ' +
            side +
            ' ' +
            decimal(quantity) +
            ' at ' +
            decimal(fill) +
            ' (' +
            reason +
            ')',
        );
        return;
      }

      const adapter = adapterFor(e, c.asset, true);
      state.pending[e] = {
        order,
        orderId: null,
        referencePrice: reference,
        reason,
        applied: 0,
      };
      state.orders++;
      save(file, state);
      try {
        const result = await adapter.submit(order);
        if (!result.orderId || result.orderId === 'undefined') {
          throw new Error('Exchange returned no order ID.');
        }
        const pending = found(state.pending[e], 'Missing pending order');
        pending.orderId = result.orderId;
        save(file, state);
      } catch (error) {
        throw new Error(
          errorMessage(error) +
            '. Check client order ID ' +
            order.clientOrderId +
            ' before sending another order.',
        );
      }
      await reconcile(state, e, adapter, () => save(file, state));
    }

    do {
      const failed =
        mode === 'live' ? await reconcileAll(state, file) : new Set<Exchange>();
      const markets = new Map<Exchange, Market>();
      for (const e of selected) {
        if (controller.signal.aborted) break;
        try {
          const market = await withTimeout(
            adapterFor(e, asset, false).market(),
            e,
          );
          spread(market);
          markets.set(e, market);
          state.marks[e] = market.bid;
        } catch (error) {
          failed.add(e);
          console.error(e + ': ' + errorMessage(error));
          process.exitCode = 1;
        }
      }
      if (sessionChange(state) <= -config.maxLoss) state.halted = true;
      save(file, state);

      for (const e of selected) {
        if (controller.signal.aborted) break;
        const market = markets.get(e);
        if (!market || failed.has(e) || state.pending[e]) continue;
        try {
          let signal: SignalRow | null = null;
          let candleError: unknown;
          try {
            const step = INTERVAL_MS[interval];
            const cached = history.get(e);
            const expected = Math.floor(Date.now() / step) * step - step;
            const bars =
              cached?.at(-1)?.time === expected
                ? cached
                : await loadBars(e, config, count);
            history.set(e, bars);
            const latest = found(
              evaluate(bars, bars.length - 1, config),
              'Not enough candles',
            );
            if (
              state.processed[e] === undefined ||
              latest.time > (state.processed[e] ?? 0)
            ) {
              signal = latest;
            }
          } catch (error) {
            candleError = error;
            console.error(e + ': ' + errorMessage(error));
            process.exitCode = 1;
          }

          const position = state.positions[e];
          const reason = position
            ? state.halted
              ? 'session loss limit'
              : exitReason(position, market.bid, signal, config)
            : null;
          if (reason) {
            await trade(e, 'sell', market, reason);
          } else if (!state.halted && !candleError && signal?.entry) {
            let canEnter = true;
            if (!position) {
              if (activePositions(state) >= config.maxPositions) {
                console.error(
                  e + ': entry skipped because --max-positions was reached.',
                );
                canEnter = false;
              } else if (mode === 'live') {
                const existing = await adapterFor(e, asset, true).open();
                if (existing.length) {
                  console.error(
                    e + ': entry skipped because this market has open orders.',
                  );
                  canEnter = false;
                }
              }
            } else {
              canEnter = false;
            }
            if (canEnter && !controller.signal.aborted) {
              // Mark the candle before sending so a failed entry is not repeated.
              state.processed[e] = signal.time;
              save(file, state);
              await trade(e, 'buy', market, config.rule + ' entry');
            }
          }
          if (signal) state.processed[e] = signal.time;
          save(file, state);
        } catch (error) {
          console.error(e + ': ' + errorMessage(error));
          process.exitCode = 1;
        }
      }
      print(values.json === true ? summary(state) : summary(state).exchanges);
      if (controller.signal.aborted || Date.now() >= deadline) break;
      try {
        await sleep(
          Math.min(poll * 1000, Math.max(0, deadline - Date.now())),
          undefined,
          {
            signal: controller.signal,
          },
        );
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
      // Finish after the deadline; do not start another trading cycle.
    } while (!controller.signal.aborted && Date.now() < deadline);
  } finally {
    process.off('SIGINT', stopProcess);
    process.off('SIGTERM', stopProcess);
    unlock();
  }
}

function activePositions(state: Session): number {
  return state.config.selected.filter((e) =>
    Boolean(state.positions[e] || state.pending[e]),
  ).length;
}

function checkEnvironment(state: Session, test: boolean): void {
  if (state.environment !== (test ? 'test' : 'production')) {
    throw new Error('This session belongs to ' + state.environment + '.');
  }
  if (
    state.mode === 'live' &&
    state.account &&
    state.account !== required('HYPERLIQUID_ACCOUNT_ADDRESS').toLowerCase()
  ) {
    throw new Error(
      'HYPERLIQUID_ACCOUNT_ADDRESS differs from the saved session.',
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
