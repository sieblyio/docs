import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  CoinMClient,
  MainClient,
  USDMClient,
  type Kline,
  type KlineInterval,
} from "binance";

type Product = "spot" | "usdm" | "coinm";
interface Market {
  product: Product;
  symbol: string;
}
interface Candle {
  product: Product;
  symbol: string;
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  secondaryVolume: number;
  trades: number;
  takerBuyVolume: number;
  takerBuySecondaryVolume: number;
}
interface Gap {
  from: string;
  to: string;
  missing: number;
}

const units: Record<KlineInterval, number> = {
  "1s": 1,
  "1m": 60,
  "3m": 180,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "4h": 14400,
  "6h": 21600,
  "8h": 28800,
  "12h": 43200,
  "1d": 86400,
  "3d": 259200,
  "1w": 604800,
  "1M": 0,
};

const clients: Record<Product, MainClient | USDMClient | CoinMClient> = {
  spot: new MainClient({}, { timeout: 15_000 }),
  usdm: new USDMClient({}, { timeout: 15_000 }),
  coinm: new CoinMClient({}, { timeout: 15_000 }),
};
const controller = new AbortController();
const pageSize = 1000;

function isProduct(value: string): value is Product {
  return value === "spot" || value === "usdm" || value === "coinm";
}

function intervalOf(value: string): KlineInterval {
  for (const key of Object.keys(units)) {
    if (key === value && isKlineInterval(key) && key !== "1M") return key;
  }
  throw new Error("Unsupported interval: " + value);
}
function isKlineInterval(value: string): value is KlineInterval {
  return Object.prototype.hasOwnProperty.call(units, value);
}

// Binance weeks begin on Monday; its three-day candles follow the Unix epoch.
function floorTime(seconds: number, interval: KlineInterval): number {
  const size = units[interval];
  const offset = interval === "1w" ? 4 * 86400 : 0;
  return Math.floor((seconds - offset) / size) * size + offset;
}
function ceilTime(seconds: number, interval: KlineInterval): number {
  const floor = floorTime(seconds, interval);
  return floor === seconds ? seconds : floor + units[interval];
}

function parseTime(value: string): number {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value);
  if (!dateOnly && !timestamp) {
    throw new Error(
      "Use a UTC date such as 2026-12-01 or 2026-12-01T00:00:00Z",
    );
  }
  const ms = Date.parse(dateOnly ? value + "T00:00:00Z" : value);
  const expected = dateOnly
    ? value + "T00:00:00.000Z"
    : value.slice(0, -1) + ".000Z";
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== expected) {
    throw new Error("Invalid date: " + value);
  }
  return ms / 1000;
}

function errorText(error: unknown): string {
  if (error && typeof error === "object") {
    const code = "code" in error ? String(error.code) : "";
    const message =
      "message" in error ? String(error.message) : "Request failed";
    return (code ? code + ": " : "") + message;
  }
  return String(error);
}

function transient(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  const code = String(error.code);
  return (
    /^5\d\d$/.test(code) ||
    [
      "ECONNRESET",
      "ETIMEDOUT",
      "ECONNABORTED",
      "EAI_AGAIN",
      "ERR_NETWORK",
    ].includes(code)
  );
}

async function request<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    controller.signal.throwIfAborted();
    try {
      const result = await operation();
      await delay(200, undefined, { signal: controller.signal });
      return result;
    } catch (error) {
      if (controller.signal.aborted || attempt >= 3 || !transient(error))
        throw error;
      const wait = 1000 * 2 ** attempt;
      console.error(
        "Temporary request failure (" +
          errorText(error) +
          "). Retrying in " +
          wait +
          " ms.",
      );
      await delay(wait, undefined, { signal: controller.signal });
    }
  }
}

async function atomicWrite(file: string, content: string) {
  const temp = file + "." + process.pid + ".tmp";
  await writeFile(temp, content, "utf8");
  await rename(temp, file);
}

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return undefined;
    }
    throw error;
  }
}

function toCsv(rows: Candle[]): string {
  const columns: (keyof Candle)[] = [
    "product",
    "symbol",
    "time",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "secondaryVolume",
    "trades",
    "takerBuyVolume",
    "takerBuySecondaryVolume",
  ];
  const cell = (value: string | number) => {
    const text = String(value);
    return /[",\r\n]/.test(text)
      ? '"' + text.split('"').join('""') + '"'
      : text;
  };
  return (
    [
      columns.join(","),
      ...rows.map((row) =>
        columns.map((column) => cell(row[column])).join(","),
      ),
    ].join("\n") + "\n"
  );
}

function convert(row: Kline, market: Market): Candle {
  const values = [
    row[1],
    row[2],
    row[3],
    row[4],
    row[5],
    row[7],
    row[8],
    row[9],
    row[10],
  ];
  if (values.some((value) => value === "" || !Number.isFinite(Number(value)))) {
    throw new Error(
      "Invalid candle for " + market.product + ":" + market.symbol,
    );
  }
  return {
    product: market.product,
    symbol: market.symbol,
    time: new Date(row[0]).toISOString(),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5]),
    secondaryVolume: Number(row[7]),
    trades: Number(row[8]),
    takerBuyVolume: Number(row[9]),
    takerBuySecondaryVolume: Number(row[10]),
  };
}

function resample(
  candles: Candle[],
  source: KlineInterval,
  target: KlineInterval,
): { candles: Candle[]; skipped: number } {
  const groups = new Map<number, Candle[]>();
  for (const candle of candles) {
    const start = floorTime(Date.parse(candle.time) / 1000, target);
    const group = groups.get(start);
    if (group) group.push(candle);
    else groups.set(start, [candle]);
  }
  const result: Candle[] = [];
  let skipped = 0;
  const required = units[target] / units[source];
  for (const [start, group] of groups) {
    if (group.length !== required) {
      skipped++;
      continue;
    }
    const combined = {
      ...group[0],
      time: new Date(start * 1000).toISOString(),
    };
    for (const candle of group.slice(1)) {
      combined.high = Math.max(combined.high, candle.high);
      combined.low = Math.min(combined.low, candle.low);
      combined.close = candle.close;
      combined.volume += candle.volume;
      combined.secondaryVolume += candle.secondaryVolume;
      combined.trades += candle.trades;
      combined.takerBuyVolume += candle.takerBuyVolume;
      combined.takerBuySecondaryVolume += candle.takerBuySecondaryVolume;
    }
    result.push(combined);
  }
  return { candles: result, skipped };
}

interface Summary {
  market: string;
  volumeUnit: string;
  candles: number;
  expectedCandles: number;
  missingCandles: number;
  gaps: Gap[];
  firstOpen: number | null;
  lastClose: number | null;
  high: number | null;
  low: number | null;
  volume: number;
  trades: number;
  resampledCandles?: number;
  skippedResampledCandles?: number;
}

async function main() {
  const { values } = parseArgs({
    options: {
      markets: { type: "string" },
      interval: { type: "string" },
      resample: { type: "string" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      out: { type: "string" },
      resume: { type: "boolean" },
    },
  });
  const entries = [
    ...new Set(
      (values.markets ?? "spot:BTCUSDT,usdm:BTCUSDT,coinm:BTCUSD_PERP")
        .split(",")
        .map((entry) => entry.trim()),
    ),
  ];
  const markets: Market[] = [];
  for (const entry of entries) {
    const parts = entry.split(":");
    const product = parts[0].toLowerCase();
    const symbol = (parts[1] ?? "").toUpperCase();
    if (
      parts.length !== 2 ||
      !isProduct(product) ||
      !/^[A-Z0-9_]+$/.test(symbol)
    ) {
      throw new Error(
        "Invalid market " +
          entry +
          ". Use spot:BTCUSDT, usdm:BTCUSDT or coinm:BTCUSD_PERP",
      );
    }
    if (!markets.some((m) => m.product === product && m.symbol === symbol)) {
      markets.push({ product, symbol });
    }
  }
  if (markets.length > 10) throw new Error("Use up to 10 markets per download");

  const interval = intervalOf(values.interval ?? "1h");
  if (interval === "1s" && markets.some((m) => m.product !== "spot")) {
    throw new Error("One-second candles are available for Binance Spot only");
  }
  const target = values.resample ? intervalOf(values.resample) : undefined;
  const step = units[interval];
  if (target) {
    const targetStep = units[target];
    if (
      targetStep <= step ||
      targetStep % step !== 0 ||
      (target !== "1d" && targetStep > 86400 && target !== "1w") ||
      (target === "3d" && interval === "1w")
    ) {
      throw new Error(
        "Resampling needs a larger fixed interval that is a multiple of --interval",
      );
    }
    // Three-day groups are anchored to the Unix epoch; smaller fixed intervals divide them.
    if (interval === "3d" && target === "1w") {
      throw new Error("Use daily or smaller candles to resample into weeks");
    }
  }

  const resume = values.resume ?? false;
  let start: number;
  let end: number;
  if (values.from !== undefined || values.to !== undefined) {
    if (!values.from || !values.to || values.days !== undefined) {
      throw new Error("Use --from and --to together, without --days");
    }
    start = parseTime(values.from);
    end = parseTime(values.to);
  } else {
    if (resume)
      throw new Error(
        "Use --from and --to with --resume to keep the same time range",
      );
    const days = Number(values.days ?? "7");
    if (!Number.isFinite(days) || days <= 0)
      throw new Error("--days must be a positive number");
    end = Math.floor(Date.now() / 1000);
    start = end - Math.floor(days * 86400);
  }

  const products = [...new Set(markets.map((m) => m.product))];
  const clocks = new Map<Product, number>();
  for (const product of products) {
    const time = await request(() => clients[product].getServerTime());
    if (!Number.isFinite(time))
      throw new Error("Binance returned an invalid server time");
    clocks.set(product, Math.floor(time / 1000));
  }
  const now = Math.min(...clocks.values());
  start = ceilTime(start, interval);
  end = floorTime(Math.min(end, now), interval);
  if (start < 0 || start >= end) {
    throw new Error("The range must contain at least one completed candle");
  }
  const expected = (end - start) / step;
  if (expected * markets.length > 200_000) {
    throw new Error(
      "The request exceeds 200,000 candles. Use a larger interval or shorter range.",
    );
  }

  const output = path.resolve(values.out ?? "binance-history");
  await mkdir(output, { recursive: true });
  const cache = path.join(output, ".cache");
  await mkdir(cache, { recursive: true });
  const manifestFile = path.join(cache, "manifest.json");
  const manifest = JSON.stringify({ markets, interval, start, end });
  if (resume) {
    if ((await readOptional(manifestFile)) !== manifest) {
      throw new Error(
        "The saved download does not match these markets, interval and time range",
      );
    }
  } else {
    await rm(cache, { recursive: true, force: true });
    await mkdir(cache, { recursive: true });
    await atomicWrite(manifestFile, manifest);
  }

  const all: Candle[] = [];
  const aggregated: Candle[] = [];
  const summaries: Summary[] = [];
  for (const market of markets) {
    const label = market.product + ":" + market.symbol;
    const saved = new Map<number, Candle>();
    for (let cursor = start; cursor < end; cursor += pageSize * step) {
      controller.signal.throwIfAborted();
      const windowEnd = Math.min(end, cursor + pageSize * step);
      const cacheFile = path.join(
        cache,
        [market.product, market.symbol, interval, cursor, windowEnd].join("_") +
          ".json",
      );
      const cached = resume ? await readOptional(cacheFile) : undefined;
      let page: Candle[];
      if (cached !== undefined) {
        page = JSON.parse(cached) as Candle[];
      } else {
        const rows: Kline[] = await request(() =>
          clients[market.product].getKlines({
            symbol: market.symbol,
            interval,
            startTime: cursor * 1000,
            endTime: windowEnd * 1000 - 1,
            limit: pageSize,
          }),
        );
        if (!Array.isArray(rows))
          throw new Error("Binance returned no candle array for " + label);
        page = rows.map((row) => convert(row, market));
        await atomicWrite(cacheFile, JSON.stringify(page));
      }
      for (const candle of page) {
        const time = Date.parse(candle.time) / 1000;
        if (!Number.isFinite(time) || floorTime(time, interval) !== time) {
          throw new Error(
            "Unexpected candle time for " + label + ": " + candle.time,
          );
        }
        if (time >= cursor && time < windowEnd) saved.set(time, candle);
      }
      console.log(
        label +
          ": processed through " +
          new Date(windowEnd * 1000).toISOString() +
          (cached !== undefined ? " (saved page)" : ""),
      );
    }

    const entries = [...saved.entries()].sort((a, b) => a[0] - b[0]);
    const candles = entries.map(([, candle]) => candle);
    const gaps: Gap[] = [];
    let next = start;
    function addGap(until: number) {
      if (until > next) {
        gaps.push({
          from: new Date(next * 1000).toISOString(),
          to: new Date(until * 1000).toISOString(),
          missing: (until - next) / step,
        });
      }
    }
    for (const [time] of entries) {
      addGap(time);
      next = time + step;
    }
    addGap(end);
    const sampled = target ? resample(candles, interval, target) : undefined;
    if (sampled) aggregated.push(...sampled.candles);
    all.push(...candles);
    summaries.push({
      market: label,
      volumeUnit: market.product === "coinm" ? "contracts" : "base asset",
      candles: candles.length,
      expectedCandles: expected,
      missingCandles: gaps.reduce((sum, gap) => sum + gap.missing, 0),
      gaps,
      firstOpen: candles[0]?.open ?? null,
      lastClose: candles[candles.length - 1]?.close ?? null,
      high: candles.length
        ? candles.reduce((v, c) => Math.max(v, c.high), -Infinity)
        : null,
      low: candles.length
        ? candles.reduce((v, c) => Math.min(v, c.low), Infinity)
        : null,
      volume: candles.reduce((sum, c) => sum + c.volume, 0),
      trades: candles.reduce((sum, c) => sum + c.trades, 0),
      ...(sampled
        ? {
            resampledCandles: sampled.candles.length,
            skippedResampledCandles: sampled.skipped,
          }
        : {}),
    });
  }

  controller.signal.throwIfAborted();
  const range = {
    interval,
    from: new Date(start * 1000).toISOString(),
    to: new Date(end * 1000).toISOString(),
  };
  await atomicWrite(path.join(output, "candles.csv"), toCsv(all));
  await atomicWrite(
    path.join(output, "candles.json"),
    JSON.stringify({ ...range, candles: all }, null, 2) + "\n",
  );
  await rm(path.join(output, "resampled.csv"), { force: true });
  await rm(path.join(output, "resampled.json"), { force: true });
  if (target) {
    await atomicWrite(path.join(output, "resampled.csv"), toCsv(aggregated));
    await atomicWrite(
      path.join(output, "resampled.json"),
      JSON.stringify(
        {
          ...range,
          interval: target,
          sourceInterval: interval,
          candles: aggregated,
        },
        null,
        2,
      ) + "\n",
    );
  }
  await atomicWrite(
    path.join(output, "summary.json"),
    JSON.stringify({ ...range, markets: summaries }, null, 2) + "\n",
  );
  console.table(
    summaries.map((s) => ({
      market: s.market,
      candles: s.candles,
      missing: s.missingCandles,
      high: s.high,
      low: s.low,
      volume: s.volume,
      volumeUnit: s.volumeUnit,
    })),
  );
  console.log("Saved Binance historical data in " + output);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () =>
    controller.abort(new Error("Download interrupted")),
  );
}
main().catch((error: unknown) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
