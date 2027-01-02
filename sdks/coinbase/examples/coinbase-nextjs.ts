import { createHash, timingSafeEqual } from "node:crypto";
import {
  CBAdvancedTradeClient,
  WebsocketClient,
  WS_KEY_MAP,
  type GetAdvTradePublicProductCandlesRequest,
} from "coinbase-api";

const MARKETS = ["spot"] as const;
export type Market = (typeof MARKETS)[number];

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
interface Level {
  price: string;
  size: string;
}
interface Candle {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
}
interface Quote {
  price: string;
  bid: string | null;
  ask: string | null;
}
type Interval = keyof typeof INTERVALS;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function numeric(value: unknown): number | null {
  if ((typeof value !== "string" && typeof value !== "number") || value === "")
    return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
let activeStreams = 0;

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const existing = cache.get(key);
  if (existing && existing.expires > now) return existing.value as Promise<T>;
  if (cache.size >= 200) {
    for (const [k, entry] of cache) {
      if (entry.expires <= now) cache.delete(k);
    }
    while (cache.size >= 200) {
      const first = cache.keys().next().value;
      if (first === undefined) break;
      cache.delete(first);
    }
  }
  const value = load().catch((error: unknown) => {
    if (cache.get(key)?.value === value) cache.delete(key);
    throw error;
  });
  cache.set(key, { expires: now + 5_000, value });
  return value;
}
function marketOf(query: URLSearchParams): Market {
  const raw = query.get("market") ?? MARKETS[0];
  const market = MARKETS.find((item) => item === raw);
  if (!market)
    throw new HttpError(400, "market must be one of " + MARKETS.join(", "));
  return market;
}
function symbolOf(query: URLSearchParams, market: Market): string {
  const symbol = (query.get("symbol") ?? defaultSymbol(market))
    .trim()
    .toUpperCase();
  if (!validSymbol(symbol, market))
    throw new HttpError(400, "Invalid symbol for " + market);
  return symbol;
}
function intervalOf(query: URLSearchParams): Interval {
  const raw = query.get("interval") ?? "1h";
  const interval = (Object.keys(INTERVALS) as Interval[]).find(
    (item) => item === raw,
  );
  if (!interval)
    throw new HttpError(
      400,
      "interval must be one of " + Object.keys(INTERVALS).join(", "),
    );
  return interval;
}
function limitOf(query: URLSearchParams): number {
  const raw = query.get("limit") ?? "100";
  const value = Number(raw);
  if (!/^[0-9]{1,4}$/.test(raw) || value < 1 || value > MAX_CANDLES) {
    throw new HttpError(
      400,
      "limit must be an integer from 1 to " + MAX_CANDLES,
    );
  }
  return value;
}
function authorise(request: Request): void {
  const token = process.env.COINBASE_APP_TOKEN;
  if (!token || token.length < 32)
    throw new HttpError(404, "Account access is disabled");
  const supplied = request.headers.get("authorization") ?? "";
  const hash = (value: string) => createHash("sha256").update(value).digest();
  if (!timingSafeEqual(hash(supplied), hash("Bearer " + token))) {
    throw new HttpError(401, "Unauthorised");
  }
}
function bookOf(bids: Level[], asks: Level[]) {
  return {
    bids,
    asks,
    spread:
      bids[0] && asks[0] ? Number(asks[0].price) - Number(bids[0].price) : null,
  };
}

const INTERVALS = {
  "1m": { value: "ONE_MINUTE", ms: 60_000 },
  "5m": { value: "FIVE_MINUTE", ms: 300_000 },
  "15m": { value: "FIFTEEN_MINUTE", ms: 900_000 },
  "1h": { value: "ONE_HOUR", ms: 3_600_000 },
  "6h": { value: "SIX_HOUR", ms: 21_600_000 },
  "1d": { value: "ONE_DAY", ms: 86_400_000 },
} as const satisfies Record<
  string,
  { value: GetAdvTradePublicProductCandlesRequest["granularity"]; ms: number }
>;
const MAX_CANDLES = 300;
const client = new CBAdvancedTradeClient();

function defaultSymbol(_market: Market): string {
  return "BTC-USD";
}
function validSymbol(symbol: string, _market: Market): boolean {
  return /^[A-Z0-9]{1,15}-[A-Z0-9]{1,15}$/.test(symbol);
}

function productField(product: object, key: string): string {
  const value: unknown = Object.entries(product).find(
    ([name]) => name === key,
  )?.[1];
  return typeof value === "string" ? value : "";
}

export async function getMarkets(market: Market = "spot") {
  return cached("markets:" + market, async () => {
    const response = await client.getPublicProducts({ product_type: "SPOT" });
    return (response.products ?? [])
      .filter(
        (p) =>
          p.quote_currency_id === "USD" &&
          p.status === "online" &&
          !p.trading_disabled &&
          Number(p.approximate_quote_24h_volume) > 0,
      )
      .map((p) => ({
        symbol: p.product_id ?? "",
        lastPrice: p.price ?? "",
        changePercent: numeric(p.price_percentage_change_24h),
        quoteVolume: p.approximate_quote_24h_volume ?? "",
      }))
      .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume));
  });
}

export async function getSnapshot(
  market: Market,
  symbol: string,
  interval: Interval = "1h",
  limit = 100,
) {
  return cached(
    ["market", market, symbol, interval, limit].join(":"),
    async () => {
      const step = INTERVALS[interval].ms;
      const current = Math.floor(Date.now() / step) * step;
      const [p, book, response] = await Promise.all([
        client.getPublicProduct({ product_id: symbol }),
        client.getPublicProductBook({ product_id: symbol, limit: 10 }),
        client.getPublicProductCandles({
          product_id: symbol,
          granularity: INTERVALS[interval].value,
          start: String(Math.floor((current - (limit - 1) * step) / 1000)),
          end: String(Math.floor(Date.now() / 1000)),
          limit,
        }),
      ]);
      const candles: Candle[] = (response.candles ?? [])
        .map((k) => ({
          time: Number(k.start) * 1000,
          open: String(k.open),
          high: String(k.high),
          low: String(k.low),
          close: String(k.close),
          volume: String(k.volume),
        }))
        .sort((a, b) => a.time - b.time)
        .slice(-limit);
      return {
        market,
        symbol,
        interval,
        retrievedAt: new Date().toISOString(),
        ticker: {
          lastPrice: String(p.price ?? ""),
          changePercent: numeric(p.price_percentage_change_24h),
          highPrice: productField(p, "high_24h"),
          lowPrice: productField(p, "low_24h"),
          volume24h: String(p.volume_24h ?? ""),
        },
        book: bookOf(
          (book.pricebook?.bids ?? []).map((l) => ({
            price: String(l.price),
            size: String(l.size),
          })),
          (book.pricebook?.asks ?? []).map((l) => ({
            price: String(l.price),
            size: String(l.size),
          })),
        ),
        candles,
        product: {
          baseCurrency: p.base_currency_id ?? null,
          quoteCurrency: p.quote_currency_id ?? null,
          baseIncrement: p.base_increment ?? null,
          priceIncrement: p.price_increment ?? null,
          status: p.status ?? null,
        },
      };
    },
  );
}

async function loadAccount() {
  const apiKey = process.env.COINBASE_API_KEY;
  const apiSecret = process.env.COINBASE_API_SECRET?.replaceAll(
    String.fromCharCode(92) + "n",
    String.fromCharCode(10),
  );
  if (!apiKey || !apiSecret)
    throw new HttpError(503, "Coinbase account credentials are not configured");
  const privateClient = new CBAdvancedTradeClient({ apiKey, apiSecret });
  const balances: { asset: string; available: string; held: string }[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const response = await privateClient.getAccounts({
      limit: 250,
      ...(cursor ? { cursor } : {}),
    });
    for (const a of response.accounts ?? []) {
      const available = String(a.available_balance?.value ?? "0");
      const held = String(a.hold?.value ?? "0");
      if (Number(available) !== 0 || Number(held) !== 0) {
        balances.push({ asset: String(a.currency ?? ""), available, held });
      }
    }
    if (!response.has_next) return { balances, complete: true };
    if (!response.cursor || seen.has(response.cursor))
      throw new Error("Coinbase returned an invalid account cursor");
    seen.add(response.cursor);
    cursor = response.cursor;
  }
  return { balances, complete: false };
}

function openWebSocket(
  _market: Market,
  symbol: string,
  onQuote: (quote: Quote) => void,
  onStatus: (event: string, data: unknown) => void,
) {
  const ws = new WebsocketClient();
  ws.on("update", (message: unknown) => {
    if (
      !record(message) ||
      message.channel !== "ticker" ||
      !Array.isArray(message.events)
    )
      return;
    for (const event of message.events) {
      if (!record(event) || !Array.isArray(event.tickers)) continue;
      for (const t of event.tickers) {
        if (!record(t) || t.product_id !== symbol || numeric(t.price) === null)
          continue;
        onQuote({
          price: String(t.price),
          bid: numeric(t.best_bid) === null ? null : String(t.best_bid),
          ask: numeric(t.best_ask) === null ? null : String(t.best_ask),
        });
      }
    }
  });
  ws.on("reconnected", () => onStatus("reconnected", { time: Date.now() }));
  ws.on("exception", () =>
    onStatus("stream-error", { error: "Coinbase WebSocket error" }),
  );
  const ready = Promise.resolve(
    ws.subscribe(
      [
        { topic: "ticker", payload: { product_ids: [symbol] } },
        { topic: "heartbeats" },
      ],
      WS_KEY_MAP.advTradeMarketData,
    ),
  );
  return { ready, close: () => ws.closeAll() };
}

function stream(request: Request, market: Market, symbol: string): Response {
  if (activeStreams >= 50)
    throw new HttpError(503, "Too many open streams; try again later");
  const encoder = new TextEncoder();
  let close = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let connection: ReturnType<typeof openWebSocket> | undefined;
      let closed = false;
      let lastSent = 0;
      activeStreams += 1;
      const send = (name: string, data: unknown): void => {
        if (closed) return;
        if ((controller.desiredSize ?? 0) < -100) {
          close();
          return;
        }
        try {
          controller.enqueue(
            encoder.encode(
              "event: " +
                name +
                String.fromCharCode(10) +
                "data: " +
                JSON.stringify(data) +
                String.fromCharCode(10, 10),
            ),
          );
        } catch {
          close();
        }
      };
      const heartbeat = setInterval(
        () => send("heartbeat", { time: Date.now() }),
        15_000,
      );
      const lifetime = setTimeout(() => close(), 5 * 60_000);
      close = () => {
        if (closed) return;
        closed = true;
        activeStreams -= 1;
        clearInterval(heartbeat);
        clearTimeout(lifetime);
        request.signal.removeEventListener("abort", close);
        connection?.close();
        try {
          controller.close();
        } catch {
          // The reader may already have cancelled the stream.
        }
      };
      request.signal.addEventListener("abort", close, { once: true });
      if (request.signal.aborted) {
        close();
        return;
      }
      connection = openWebSocket(
        market,
        symbol,
        (quote) => {
          const now = Date.now();
          if (now - lastSent < 250) return;
          lastSent = now;
          send("quote", { market, symbol, ...quote, time: now });
        },
        send,
      );
      connection.ready
        .then(() => {
          send("ready", { market, symbol });
        })
        .catch(() => {
          send("stream-error", {
            error: "Could not subscribe to Coinbase market data",
          });
          close();
        });
    },
    cancel() {
      close();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  try {
    const { path } = await context.params;
    if (!path || path.length !== 1) throw new HttpError(404, "Not found");
    const query = new URL(request.url).searchParams;
    const route = path[0];
    for (const key of query.keys()) {
      if (query.getAll(key).length > 1)
        throw new HttpError(400, "Repeated parameter: " + key);
    }
    if (route === "account") {
      authorise(request);
      return json(await loadAccount());
    }
    const market = marketOf(query);
    if (route === "markets") {
      const search = (query.get("search") ?? "").trim().toUpperCase();
      if (search.length > 30) throw new HttpError(400, "search is too long");
      const order = query.get("sort") ?? "volume";
      if (!["volume", "gainers", "losers"].includes(order))
        throw new HttpError(400, "sort must be volume, gainers or losers");
      const rows = (await getMarkets(market)).filter((row) =>
        row.symbol.includes(search),
      );
      if (order !== "volume") {
        rows.sort((a, b) =>
          order === "gainers"
            ? (b.changePercent ?? 0) - (a.changePercent ?? 0)
            : (a.changePercent ?? 0) - (b.changePercent ?? 0),
        );
      }
      return json({ market, data: rows.slice(0, 100) });
    }
    if (route !== "market" && route !== "candles.csv" && route !== "stream") {
      throw new HttpError(404, "Not found");
    }
    const symbol = symbolOf(query, market);
    if (route === "stream") return stream(request, market, symbol);
    const interval = intervalOf(query);
    const limit = limitOf(query);
    const data = await getSnapshot(market, symbol, interval, limit);
    if (route === "market") return json(data);
    const newline = String.fromCharCode(10);
    const csv =
      [
        "time,open,high,low,close,volume",
        ...data.candles.map((c) =>
          [
            new Date(c.time).toISOString(),
            c.open,
            c.high,
            c.low,
            c.close,
            c.volume,
          ].join(","),
        ),
      ].join(newline) + newline;
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="coinbase-' +
          market +
          "-" +
          symbol +
          "-" +
          interval +
          '.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof HttpError)
      return json({ error: error.message }, error.status);
    console.error(
      "Coinbase API request failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
    return json({ error: "Could not retrieve data from Coinbase" }, 502);
  }
}
