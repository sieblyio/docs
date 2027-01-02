import {
  RestClient,
  DefaultLogger,
  WebsocketClient,
  type ResolvedAsset,
} from "@siebly/hyperliquid-api";

const INTERVALS = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
} as const;
type Interval = keyof typeof INTERVALS;

export interface HyperliquidServiceOptions {
  testnet?: boolean;
  allowedOrigin?: string;
  cacheMs?: number;
  maxStreams?: number;
  streamMs?: number;
}

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function integerParam(
  query: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = query.get(name);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new RequestError(
      400,
      name + " must be an integer from " + min + " to " + max,
    );
  }
  return value;
}

function marketParam(name: string): string {
  const value = name.trim();
  if (!value || value.length > 40 || !/^[A-Za-z0-9_@#.:/-]+$/.test(value)) {
    throw new RequestError(400, "Invalid market name");
  }
  return value;
}

export function createHyperliquidService(
  options: HyperliquidServiceOptions = {},
) {
  const testnet = options.testnet ?? false;
  const cacheMs = options.cacheMs ?? 5_000;
  const maxStreams = options.maxStreams ?? 20;
  const streamMs = options.streamMs ?? 300_000;
  const client = new RestClient(
    { testnet, customFetchFn: (url, init) => fetch(url, init as RequestInit) },
    { timeout: 10_000 },
  );
  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  const streams = new Set<() => void>();
  let closed = false;

  function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && hit.expires > now) return hit.value as Promise<T>;
    for (const [k, entry] of cache) {
      if (entry.expires <= now) cache.delete(k);
    }
    while (cache.size >= 200) {
      const first = cache.keys().next().value;
      if (first === undefined) break;
      cache.delete(first);
    }
    const value = load().catch((error: unknown) => {
      if (cache.get(key)?.value === value) cache.delete(key);
      throw error;
    });
    cache.set(key, { expires: now + cacheMs, value });
    return value;
  }

  async function resolveMarket(name: string): Promise<ResolvedAsset> {
    const market = marketParam(name);
    try {
      return await cached("resolve:" + market, () =>
        client.resolveAsset(market),
      );
    } catch (error) {
      if (error instanceof RangeError)
        throw new RequestError(404, "Unknown Hyperliquid market: " + market);
      throw error;
    }
  }

  function markets(kind: "perp" | "spot", dex = "") {
    return cached(["markets", kind, dex].join(":"), async () => {
      if (kind === "spot") {
        const [meta, contexts] = await client.getSpotAssetContexts();
        const tokens = new Map(
          meta.tokens.map((token) => [token.index, token.name]),
        );
        const byCoin = new Map(
          contexts.map((context) => [context.coin, context]),
        );
        return meta.universe.map((pair) => {
          const context = byCoin.get(pair.name);
          const base = tokens.get(pair.tokens[0]) ?? "";
          const quote = tokens.get(pair.tokens[1]) ?? "";
          return {
            market: base + "/" + quote,
            coin: pair.name,
            kind,
            price: context ? Number(context.midPx ?? context.markPx) : null,
            previousDayPrice: context ? Number(context.prevDayPx) : null,
            volume24h: context ? Number(context.dayNtlVlm) : null,
          };
        });
      }
      const [meta, contexts] = await client.getPerpAssetContexts(
        dex ? { dex } : {},
      );
      const rows = [];
      for (const [index, asset] of meta.universe.entries()) {
        const context = contexts[index];
        if (asset.isDelisted || !context) continue;
        rows.push({
          market: asset.name,
          coin: asset.name,
          kind: dex ? "hip3" : "perp",
          price: Number(context.midPx ?? context.markPx),
          previousDayPrice: Number(context.prevDayPx),
          volume24h: Number(context.dayNtlVlm),
          fundingRate: Number(context.funding),
          openInterest: Number(context.openInterest),
        });
      }
      return rows;
    });
  }

  async function candles(name: string, interval: Interval = "1h", limit = 100) {
    const asset = await resolveMarket(name);
    const endTime = Date.now();
    return cached(
      ["candles", asset.canonicalName, interval, limit].join(":"),
      async () => {
        const data = await client.getCandles({
          coin: asset.canonicalName,
          interval,
          startTime: endTime - INTERVALS[interval] * limit,
          endTime,
        });
        return data.slice(-limit).map((candle) => ({
          time: candle.t,
          closeTime: candle.T,
          open: Number(candle.o),
          high: Number(candle.h),
          low: Number(candle.l),
          close: Number(candle.c),
          volume: Number(candle.v),
          trades: candle.n,
        }));
      },
    );
  }

  async function orderBook(name: string, depth = 10) {
    const asset = await resolveMarket(name);
    return cached(["book", asset.canonicalName, depth].join(":"), async () => {
      const book = await client.getOrderBook({ coin: asset.canonicalName });
      const bids = book.levels[0].slice(0, depth).map((level) => ({
        price: Number(level.px),
        size: Number(level.sz),
        orders: level.n,
      }));
      const asks = book.levels[1].slice(0, depth).map((level) => ({
        price: Number(level.px),
        size: Number(level.sz),
        orders: level.n,
      }));
      const bid = bids[0];
      const ask = asks[0];
      return {
        market: name,
        coin: asset.canonicalName,
        kind: asset.kind,
        time: book.time,
        bids,
        asks,
        spread: bid && ask ? ask.price - bid.price : null,
      };
    });
  }

  function stream(
    request: Request,
    asset: ResolvedAsset,
    cors: Record<string, string>,
  ): Response {
    if (streams.size >= maxStreams)
      throw new RequestError(503, "Too many open streams");
    const ws = new WebsocketClient(
      {
        testnet,
        requestOptions: {
          customFetchFn: (url, init) => fetch(url, init as RequestInit),
        },
      },
      { ...DefaultLogger, info() {}, trace() {} },
    );
    const encoder = new TextEncoder();
    let finish = (): void => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let ended = false;
        const send = (event: string, data: unknown): void => {
          if (ended) return;
          if ((controller.desiredSize ?? 0) < -100) {
            finish();
            return;
          }
          controller.enqueue(
            encoder.encode(
              "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n",
            ),
          );
        };
        const abort = (): void => finish();
        const timer = setTimeout(() => finish(), streamMs);
        const heartbeat = setInterval(
          () => send("heartbeat", { time: Date.now() }),
          15_000,
        );
        finish = () => {
          if (ended) return;
          ended = true;
          clearTimeout(timer);
          clearInterval(heartbeat);
          request.signal.removeEventListener("abort", abort);
          streams.delete(finish);
          ws.closeAll();
          try {
            controller.close();
          } catch {
            // The client cancelled the response.
          }
        };
        streams.add(finish);
        request.signal.addEventListener("abort", abort, { once: true });
        if (request.signal.aborted) {
          finish();
          return;
        }
        send("open", { coin: asset.canonicalName, kind: asset.kind, testnet });
        ws.on("message", (raw: unknown) => {
          if (!isRecord(raw)) return;
          if (
            (raw.channel === "trades" && Array.isArray(raw.data)) ||
            (raw.channel === "l2Book" &&
              isRecord(raw.data) &&
              raw.data.coin === asset.canonicalName)
          ) {
            send(String(raw.channel), raw.data);
          }
        });
        ws.on("exception", () => {
          send("upstream-error", { error: "Hyperliquid WebSocket error" });
          finish();
        });
        ws.subscribe([
          { type: "trades", coin: asset.canonicalName },
          { type: "l2Book", coin: asset.canonicalName },
        ]).catch(() => {
          send("upstream-error", {
            error: "Could not subscribe to Hyperliquid",
          });
          finish();
        });
      },
      cancel() {
        finish();
      },
    });
    return new Response(body, {
      headers: {
        ...cors,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  }

  async function handle(request: Request): Promise<Response> {
    const origin = request.headers.get("origin");
    const cors: Record<string, string> = { Vary: "Origin" };
    if (origin && options.allowedOrigin && origin === options.allowedOrigin) {
      cors["Access-Control-Allow-Origin"] = origin;
    }
    const json = (data: unknown, status = 200): Response => {
      const headers = {
        ...cors,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      };
      if (request.method === "HEAD")
        return new Response(null, { status, headers });
      return new Response(JSON.stringify(data), { status, headers });
    };
    try {
      if (closed) throw new RequestError(503, "Service is shutting down");
      const url = new URL(request.url);
      if (request.method === "OPTIONS") {
        if (origin && origin !== options.allowedOrigin)
          throw new RequestError(403, "Origin is not allowed");
        return new Response(null, {
          status: 204,
          headers: {
            ...cors,
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Max-Age": "600",
          },
        });
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        const response = json({ error: "Method not allowed" }, 405);
        response.headers.set("Allow", "GET, HEAD, OPTIONS");
        return response;
      }
      const routes = [
        "/",
        "/health",
        "/markets",
        "/market",
        "/candles",
        "/candles.csv",
        "/orderbook",
        "/trades",
        "/stream",
      ];
      if (!routes.includes(url.pathname))
        throw new RequestError(404, "Not found");
      const q = url.searchParams;
      const allowed: Record<string, string[]> = {
        "/markets": ["type", "dex", "search", "limit"],
        "/market": ["market"],
        "/candles": ["market", "interval", "limit"],
        "/candles.csv": ["market", "interval", "limit"],
        "/orderbook": ["market", "depth"],
        "/trades": ["market"],
        "/stream": ["market"],
      };
      for (const key of q.keys()) {
        if (!(allowed[url.pathname] ?? []).includes(key))
          throw new RequestError(400, "Unknown parameter: " + key);
        if (q.getAll(key).length > 1)
          throw new RequestError(400, "Repeated parameter: " + key);
      }
      if (url.pathname === "/")
        return json({ routes: routes.slice(1), testnet });
      if (url.pathname === "/health")
        return json({ status: "ok", testnet, streams: streams.size });
      if (url.pathname === "/markets") {
        const type = q.get("type") ?? "perp";
        if (type !== "perp" && type !== "spot")
          throw new RequestError(400, "type must be perp or spot");
        const dex = q.get("dex") ?? "";
        if (dex && (type === "spot" || !/^[A-Za-z0-9_-]{1,20}$/.test(dex))) {
          throw new RequestError(400, "dex must name a HIP-3 perpetual DEX");
        }
        if (dex) {
          const dexs = await cached("dexs", () => client.getPerpDexs());
          if (!dexs.some((d) => d?.name === dex))
            throw new RequestError(404, "Unknown HIP-3 DEX");
        }
        const search = (q.get("search") ?? "").toUpperCase();
        if (search.length > 40)
          throw new RequestError(400, "search is too long");
        const limit = integerParam(q, "limit", 50, 1, 500);
        const data = await markets(type, dex);
        return json({
          data: data
            .filter((row) => row.market.toUpperCase().includes(search))
            .slice(0, limit),
        });
      }
      const name = marketParam(q.get("market") ?? "BTC");
      if (url.pathname === "/orderbook") {
        return json(await orderBook(name, integerParam(q, "depth", 10, 1, 20)));
      }
      if (url.pathname === "/candles" || url.pathname === "/candles.csv") {
        const raw = q.get("interval") ?? "1h";
        if (!Object.prototype.hasOwnProperty.call(INTERVALS, raw)) {
          throw new RequestError(
            400,
            "interval must be one of " + Object.keys(INTERVALS).join(", "),
          );
        }
        const interval = raw as Interval;
        const data = await candles(
          name,
          interval,
          integerParam(q, "limit", 100, 1, 1000),
        );
        if (url.pathname === "/candles")
          return json({ market: name, interval, data });
        const lines = [
          "time,open,high,low,close,volume,trades",
          ...data.map((c) =>
            [
              new Date(c.time).toISOString(),
              c.open,
              c.high,
              c.low,
              c.close,
              c.volume,
              c.trades,
            ].join(","),
          ),
        ];
        return new Response(
          request.method === "HEAD" ? null : lines.join("\n") + "\n",
          {
            headers: {
              ...cors,
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition":
                'attachment; filename="hyperliquid-candles.csv"',
              "Cache-Control": "no-store",
            },
          },
        );
      }
      const asset = await resolveMarket(name);
      if (url.pathname === "/stream") {
        if (request.method === "HEAD")
          throw new RequestError(405, "Use GET for streams");
        return stream(request, asset, cors);
      }
      if (url.pathname === "/trades") {
        const data = await cached("trades:" + asset.canonicalName, async () => {
          const trades = await client.getRecentTrades({
            coin: asset.canonicalName,
          });
          return trades.map((trade) => ({
            id: trade.tid,
            time: trade.time,
            side: trade.side === "B" ? "buy" : "sell",
            price: Number(trade.px),
            size: Number(trade.sz),
          }));
        });
        return json({ market: name, coin: asset.canonicalName, data });
      }
      if (asset.kind === "outcome")
        throw new RequestError(
          400,
          "Outcome markets are not supported by the market summary route",
        );
      const parts = asset.canonicalName.split(":");
      const data =
        asset.kind === "spot"
          ? await markets("spot")
          : await markets("perp", asset.kind === "hip3" ? parts[0] ?? "" : "");
      const row = data.find((item) => item.coin === asset.canonicalName);
      if (!row)
        throw new RequestError(404, "Market is delisted or unavailable");
      return json(row);
    } catch (error) {
      if (error instanceof RequestError)
        return json({ error: error.message }, error.status);
      console.error(
        "Hyperliquid request failed:",
        error instanceof Error ? error.message : String(error),
      );
      return json({ error: "Could not retrieve data from Hyperliquid" }, 502);
    }
  }

  function close(): void {
    closed = true;
    for (const finish of [...streams]) finish();
    cache.clear();
  }

  return { handle, markets, candles, orderBook, close };
}
