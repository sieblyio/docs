import { createHash, timingSafeEqual } from "node:crypto";
import { RestClient, WebsocketClient, type CandleRequest } from "okx-api";

const MARKETS = ["spot", "swap"] as const;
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
function change(open: unknown, last: unknown): number | null {
  const a = numeric(open);
  const b = numeric(last);
  return a !== null && b !== null && a > 0 ? ((b - a) / a) * 100 : null;
}
function level(row: readonly unknown[]): Level[] {
  return row[0] === undefined || row[1] === undefined
    ? []
    : [{ price: String(row[0]), size: String(row[1]) }];
}
function found<T>(value: T | undefined | null, name: string): T {
  if (value === undefined || value === null)
    throw new HttpError(404, name + " was not found");
  return value;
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
  const token = process.env.OKX_APP_TOKEN;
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
  "1m": { value: "1m", ms: 60_000 },
  "5m": { value: "5m", ms: 300_000 },
  "15m": { value: "15m", ms: 900_000 },
  "1h": { value: "1H", ms: 3_600_000 },
  "4h": { value: "4H", ms: 14_400_000 },
  "1d": { value: "1Dutc", ms: 86_400_000 },
} as const satisfies Record<
  string,
  { value: NonNullable<CandleRequest["bar"]>; ms: number }
>;
const MAX_CANDLES = 300;
const client = new RestClient();

function defaultSymbol(market: Market): string {
  return market === "swap" ? "BTC-USDT-SWAP" : "BTC-USDT";
}
function validSymbol(symbol: string, market: Market): boolean {
  return market === "swap"
    ? /^[A-Z0-9]{1,15}-USDT-SWAP$/.test(symbol)
    : /^[A-Z0-9]{1,15}-[A-Z0-9]{1,15}$/.test(symbol);
}

export async function getMarkets(market: Market = "spot") {
  return cached("markets:" + market, async () => {
    const response = await client.getTickers({
      instType: market === "swap" ? "SWAP" : "SPOT",
    });
    return response
      .filter(
        (t) =>
          (market === "swap"
            ? t.instId.endsWith("-USDT-SWAP")
            : t.instId.endsWith("-USDT")) && Number(t.volCcy24h) > 0,
      )
      .map((t) => ({
        symbol: t.instId,
        lastPrice: t.last,
        changePercent: change(t.open24h, t.last),
        volume24h: t.vol24h,
        quoteVolume: String(
          market === "swap"
            ? Number(t.volCcy24h) * Number(t.last)
            : Number(t.volCcy24h),
        ),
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
      const [tickers, books, klines, funding] = await Promise.all([
        client.getTicker({ instId: symbol }),
        client.getOrderBook({ instId: symbol, sz: "10" }),
        client.getCandles({
          instId: symbol,
          bar: INTERVALS[interval].value,
          limit: String(limit),
        }),
        market === "swap"
          ? client.getFundingRate({ instId: symbol })
          : Promise.resolve([]),
      ]);
      const t = found(tickers[0], symbol);
      const book = found(books[0], symbol + " order book");
      const candles: Candle[] = klines
        .map((k) => ({
          time: Number(k[0]),
          open: String(k[1]),
          high: String(k[2]),
          low: String(k[3]),
          close: String(k[4]),
          volume: String(k[5]),
        }))
        .sort((a, b) => a.time - b.time);
      const f = funding[0];
      return {
        market,
        symbol,
        interval,
        retrievedAt: new Date().toISOString(),
        ticker: {
          lastPrice: t.last,
          changePercent: change(t.open24h, t.last),
          highPrice: t.high24h,
          lowPrice: t.low24h,
          volume24h: t.vol24h,
        },
        book: bookOf(book.bids.flatMap(level), book.asks.flatMap(level)),
        candles,
        derivatives:
          market === "swap"
            ? {
                fundingRate: f?.fundingRate ?? null,
                fundingTime: f?.fundingTime ?? null,
                nextFundingTime: f?.nextFundingTime || null,
              }
            : null,
      };
    },
  );
}

async function loadAccount() {
  const apiKey = process.env.OKX_API_KEY;
  const apiSecret = process.env.OKX_API_SECRET;
  const apiPass = process.env.OKX_API_PASSPHRASE;
  if (!apiKey || !apiSecret || !apiPass)
    throw new HttpError(503, "OKX account credentials are not configured");
  const privateClient = new RestClient({ apiKey, apiSecret, apiPass });
  const [balances, positions] = await Promise.all([
    privateClient.getBalance(),
    privateClient.getPositions({ instType: "SWAP" }),
  ]);
  return {
    accounts: balances.map((account) => ({
      totalEquity: account.totalEq,
      balances: account.details
        .filter((d) => Number(d.eq) !== 0)
        .map((d) => ({
          asset: d.ccy,
          equity: d.eq,
          available: d.availBal,
          frozen: d.frozenBal,
        })),
    })),
    positions: positions
      .filter((p) => Number(p.pos) !== 0)
      .map((p) => ({
        symbol: p.instId,
        side: p.posSide,
        size: p.pos,
        entryPrice: p.avgPx,
        markPrice: p.markPx,
        unrealisedPnl: p.upl,
      })),
  };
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
      !record(message.arg) ||
      message.arg.channel !== "tickers" ||
      message.arg.instId !== symbol ||
      !Array.isArray(message.data)
    )
      return;
    for (const t of message.data) {
      if (!record(t) || numeric(t.last) === null) continue;
      onQuote({
        price: String(t.last),
        bid: numeric(t.bidPx) === null ? null : String(t.bidPx),
        ask: numeric(t.askPx) === null ? null : String(t.askPx),
      });
    }
  });
  ws.on("reconnected", () => onStatus("reconnected", { time: Date.now() }));
  ws.on("exception", () =>
    onStatus("stream-error", { error: "OKX WebSocket error" }),
  );
  const ready = Promise.all(
    ws.subscribe({ channel: "tickers", instId: symbol }),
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
            error: "Could not subscribe to OKX market data",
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
          'attachment; filename="okx-' +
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
      "OKX API request failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
    return json({ error: "Could not retrieve data from OKX" }, 502);
  }
}
