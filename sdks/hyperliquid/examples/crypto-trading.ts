import { appendFile, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type ExchangeResponse,
  type OrderResponseData,
  type SubmitLimitOrderRequest,
  type SubmitMarketOrderRequest,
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

function positive(value: string, name: string): number {
  const n = Number(value);
  if (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(n) || n <= 0) {
    throw new Error('--' + name + ' must be a positive decimal number.');
  }
  return n;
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

async function record(row: Record<string, unknown>): Promise<void> {
  await mkdir('trading-data', { recursive: true, mode: 0o700 });
  await appendFile(
    'trading-data/orders.jsonl',
    JSON.stringify({ time: new Date().toISOString(), ...row }) + '\n',
    { mode: 0o600 },
  );
}

function csv(rows: OrderState[]): string {
  const columns = [
    'exchange',
    'symbol',
    'orderId',
    'clientOrderId',
    'side',
    'price',
    'quantity',
    'filledQuantity',
    'status',
  ] as const;
  const escape = (value: string): string => {
    const safe = /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return (
    [
      columns.join(','),
      ...rows.map((row) =>
        columns.map((column) => escape(row[column])).join(','),
      ),
    ].join('\n') + '\n'
  );
}

async function output(rows: OrderState[], format: string): Promise<void> {
  if (format === 'json') console.log(JSON.stringify(rows, null, 2));
  else if (format === 'csv') process.stdout.write(csv(rows));
  else console.table(rows);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      exchange: { type: 'string' },
      asset: { type: 'string', default: 'BTC' },
      side: { type: 'string', default: 'buy' },
      type: { type: 'string', default: 'limit' },
      quantity: { type: 'string' },
      value: { type: 'string' },
      price: { type: 'string' },
      'max-value': { type: 'string', default: '100' },
      'order-id': { type: 'string' },
      format: { type: 'string', default: 'table' },
      test: { type: 'boolean', default: false },
      submit: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(
      [
        'node crypto-trading.mts preview [--exchange hyperliquid] [--asset BTC]',
        'node crypto-trading.mts place --exchange hyperliquid [--side buy|sell]',
        '  [--type limit|post-only|market] [--quantity 0.001 | --value 20]',
        '  [--price 40000] [--max-value 100] [--test] [--submit]',
        'node crypto-trading.mts open [--exchange hyperliquid] [--format json|csv]',
        'node crypto-trading.mts status|cancel --exchange hyperliquid --order-id ID',
        'Orders are previews unless --submit is supplied.',
      ].join('\n'),
    );
    return;
  }

  const command = positionals[0] ?? 'preview';
  if (
    positionals.length > 1 ||
    !['preview', 'place', 'open', 'status', 'cancel'].includes(command)
  ) {
    throw new Error('Unknown command. Use --help.');
  }
  const asset = values.asset.toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset)) throw new Error('Invalid --asset.');
  const side = values.side;
  if (side !== 'buy' && side !== 'sell')
    throw new Error('--side must be buy or sell.');
  const type = values.type;
  if (type !== 'limit' && type !== 'post-only' && type !== 'market') {
    throw new Error('--type must be limit, post-only or market.');
  }
  if (!['table', 'json', 'csv'].includes(values.format)) {
    throw new Error('--format must be table, json or csv.');
  }
  if (values.quantity !== undefined && values.value !== undefined) {
    throw new Error('Use either --quantity or --value.');
  }
  if (type === 'market' && values.price !== undefined) {
    throw new Error('--price applies to limit and post-only orders.');
  }

  const selected: Exchange[] = [];
  if (values.exchange !== undefined) {
    for (const name of values.exchange.toLowerCase().split(',')) {
      if (!isExchange(name)) throw new Error('Unknown exchange: ' + name);
      if (!selected.includes(name)) selected.push(name);
    }
  } else {
    selected.push(
      ...exchanges.filter((e) => !values.test || testExchanges.includes(e)),
    );
  }
  if (values.test) {
    for (const e of selected) {
      if (!testExchanges.includes(e)) {
        throw new Error(
          e + ' has no test environment configured in this program.',
        );
      }
    }
  }
  const environment = values.test ? 'test' : 'production';

  if (command === 'open') {
    const rows: OrderState[] = [];
    const configured = selected.filter((e) => {
      const present = credentialNames[e].some((name) =>
        Boolean(process.env[name]),
      );
      if (!present && values.exchange === undefined) {
        console.error('Skipping ' + e + ': no credentials configured.');
        return false;
      }
      return true;
    });
    if (!configured.length)
      throw new Error('Configure credentials for at least one exchange.');
    await Promise.all(
      configured.map(async (e) => {
        try {
          rows.push(
            ...(await createAdapter(e, asset, true, false, values.test).open()),
          );
        } catch (error) {
          console.error(e + ': ' + errorMessage(error));
          process.exitCode = 1;
        }
      }),
    );
    rows.sort(
      (a, b) => exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange),
    );
    await output(rows, values.format);
    return;
  }

  const sizing = {
    quantity:
      values.quantity === undefined
        ? undefined
        : positive(values.quantity, 'quantity'),
    value:
      values.value === undefined ? undefined : positive(values.value, 'value'),
    price:
      values.price === undefined ? undefined : positive(values.price, 'price'),
    maxValue: positive(values['max-value'], 'max-value'),
  };

  if (command === 'preview' || (command === 'place' && !values.submit)) {
    if (values.submit) throw new Error('--submit applies to place or cancel.');
    const results = await Promise.allSettled(
      selected.map(async (e) => {
        const adapter = createAdapter(e, asset, false, false, values.test);
        const market = await adapter.market();
        const order = prepare(market, side, type, sizing);
        return { order, request: adapter.request(order) };
      }),
    );
    const successful: { order: PreparedOrder; request: unknown }[] = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') successful.push(result.value);
      else {
        console.error(selected[index] + ': ' + errorMessage(result.reason));
        process.exitCode = 1;
      }
    });
    if (values.format === 'json') {
      console.log(
        JSON.stringify(
          { dryRun: true, environment, orders: successful },
          null,
          2,
        ),
      );
    } else if (values.format === 'csv') {
      const columns = [
        'exchange',
        'symbol',
        'quote',
        'side',
        'type',
        'quantity',
        'price',
        'quoteAmount',
      ] as const;
      console.log(columns.join(','));
      for (const { order } of successful) {
        console.log(columns.map((column) => order[column]).join(','));
      }
    } else {
      console.table(
        successful.map(({ order }) => ({
          exchange: order.exchange,
          symbol: order.symbol,
          side: order.side,
          type: order.type,
          quantity: order.quantity,
          price: order.price,
          quote: order.quote,
          value: order.quoteAmount,
        })),
      );
      console.error('Dry run (' + environment + '). No orders were sent.');
    }
    return;
  }

  const exchange = selected[0];
  if (values.exchange === undefined || selected.length !== 1 || !exchange) {
    throw new Error('Specify exactly one --exchange for ' + command + '.');
  }

  if (command === 'place') {
    // Check credentials before reading the market.
    for (const name of credentialNames[exchange]) required(name);
    const adapter = createAdapter(exchange, asset, true, true, values.test);
    const order = prepare(await adapter.market(), side, type, sizing);
    await record({ event: 'submitting', environment, ...order });
    console.error('Client order ID: ' + order.clientOrderId);
    try {
      const result = await adapter.submit(order);
      await record({
        event: 'submitted',
        environment,
        exchange,
        clientOrderId: order.clientOrderId,
        ...result,
      });
      console.log(
        JSON.stringify({ exchange, environment, ...result }, null, 2),
      );
    } catch (error) {
      throw new Error(
        errorMessage(error) +
          '\nCheck open orders and private account updates for client order ID ' +
          order.clientOrderId +
          ' before sending another order.',
      );
    }
    return;
  }

  const orderId = values['order-id'];
  if (!orderId) throw new Error('Specify --order-id.');
  if (command === 'status') {
    if (values.submit) throw new Error('--submit applies to place or cancel.');
    const adapter = createAdapter(exchange, asset, true, false, values.test);
    await output([await adapter.status(orderId)], values.format);
    return;
  }

  // Check that the order belongs to the selected market before cancelling it.
  const adapter = createAdapter(
    exchange,
    asset,
    true,
    values.submit,
    values.test,
  );
  const order = await adapter.status(orderId);
  if (!values.submit) {
    await output([order], values.format);
    console.error('Dry run. Add --submit to cancel this order.');
    return;
  }
  await adapter.cancel(orderId);
  await record({
    event: 'cancel requested',
    environment,
    exchange,
    symbol: order.symbol,
    orderId,
  });
  console.log(
    'Cancellation requested for ' + exchange + ' order ' + orderId + '.',
  );
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
