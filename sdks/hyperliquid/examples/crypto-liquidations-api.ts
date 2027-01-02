import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { parseArgs } from "node:util";
import { RestClient as HyperliquidClient } from "@siebly/hyperliquid-api";
import {
  WebsocketClient as BinanceWebsocket,
  USDMClient,
  isWsFormattedForceOrder,
} from "binance";
import { WebsocketClient as BybitWebsocket } from "bybit-api";
import {
  RestClient as OkxClient,
  WebsocketClient as OkxWebsocket,
} from "okx-api";
import { RestClientV3 as BitgetClient } from "bitget-api";
import { FuturesClient as HtxClient } from "@siebly/htx-api";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

function positive(
  value: string | undefined,
  name: string,
  fallback?: number,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (n === undefined || !Number.isFinite(n) || n <= 0)
    throw new Error("--" + name + " must be a positive number.");
  return n;
}

function integer(
  value: string | undefined,
  name: string,
  fallback?: number,
  min = 0,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (n === undefined || !Number.isSafeInteger(n) || n < min)
    throw new Error(
      "--" + name + " must be an integer of at least " + min + ".",
    );
  return n;
}

function csvCell(value: Cell | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function render(rows: Row[], format: string): string {
  if (format === "json") return JSON.stringify(rows, null, 2) + "\n";
  if (format === "jsonl")
    return rows.map((r) => JSON.stringify(r) + "\n").join("");
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (format === "csv") {
    if (!columns.length) return "";
    return (
      [columns, ...rows.map((r) => columns.map((c) => r[c]))]
        .map((r) => r.map(csvCell).join(","))
        .join("\n") + "\n"
    );
  }
  if (format === "table") {
    if (!rows.length) return "No results.\n";
    const table = [
      columns,
      ...rows.map((r) => columns.map((c) => String(r[c] ?? ""))),
    ];
    const widths = columns.map((_, i) =>
      Math.max(...table.map((r) => (r[i] ?? "").length)),
    );
    return (
      table
        .map((r) =>
          r
            .map((c, i) => c.padEnd(widths[i] ?? 0))
            .join("  ")
            .trimEnd(),
        )
        .join("\n") + "\n"
    );
  }
  throw new Error("Format must be table, json, jsonl or csv.");
}

type Exchange = "hyperliquid" | "binance" | "bybit" | "okx" | "bitget" | "htx";
type PositionSide = "long" | "short" | "unknown";

interface Liquidation {
  id: string;
  time: number;
  exchange: Exchange;
  asset: string;
  symbol: string;
  side: PositionSide;
  quantity: number | null;
  price: number | null;
  value: number | null;
  currency: string;
}

function isExchange(value: string): value is Exchange {
  return ["hyperliquid", "binance", "bybit", "okx", "bitget", "htx"].includes(
    value,
  );
}
const noop = (): void => {};
const quietLogger = { trace: noop, info: noop, error: noop };
const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);
const round = (n: number): number => Number(n.toPrecision(12));

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
function arr(x: unknown): unknown[] {
  return Array.isArray(x) ? x : [];
}
function n(x: unknown): number {
  return typeof x === "number" || (typeof x === "string" && x.trim() !== "")
    ? Number(x)
    : NaN;
}
function s(x: unknown): string {
  return typeof x === "string" || typeof x === "number" ? String(x) : "";
}
function need(value: string | undefined, name: string): string {
  if (!value || !value.trim()) throw new Error("Missing --" + name + ".");
  return value.trim();
}
function list(value: string, transform = (x: string) => x): string[] {
  const result = [
    ...new Set(
      value
        .split(",")
        .map((x) => transform(x.trim()))
        .filter(Boolean),
    ),
  ];
  if (!result.length) throw new Error("Provide at least one value.");
  return result;
}
function opposite(orderSide: string): PositionSide {
  const side = orderSide.toLowerCase();
  return side === "buy" ? "short" : side === "sell" ? "long" : "unknown";
}
function wallet(value: string | undefined): string {
  const address = value ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address))
    throw new Error(
      "Set --wallet or HYPERLIQUID_ACCOUNT_ADDRESS to a public Hyperliquid wallet address.",
    );
  return address;
}
function row(l: Liquidation): Row {
  return {
    time: new Date(l.time).toISOString(),
    exchange: l.exchange,
    asset: l.asset,
    symbol: l.symbol,
    side: l.side,
    quantity: l.quantity === null ? null : round(l.quantity),
    price: l.price,
    value: l.value === null ? null : round(l.value),
    currency: l.currency,
    id: l.id,
  };
}
function serialise(rows: Liquidation[]): string {
  return rows.map((l) => JSON.stringify(l) + "\n").join("");
}
async function save(path: string, text: string, append = false): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  if (append) await appendFile(path, text);
  else await writeFile(path, text);
}

function parseLiquidation(value: unknown): Liquidation {
  if (!isRecord(value)) throw new Error("Invalid liquidation record.");
  const exchange = s(value.exchange);
  if (!isExchange(exchange))
    throw new Error("Invalid exchange in saved liquidation record.");
  const side = s(value.side);
  if (side !== "long" && side !== "short" && side !== "unknown")
    throw new Error("Invalid side in saved liquidation record.");
  const time = n(value.time);
  if (!Number.isFinite(time))
    throw new Error("Invalid time in saved liquidation record.");
  const optional = (x: unknown): number | null => {
    if (x === null) return null;
    const result = n(x);
    if (!Number.isFinite(result))
      throw new Error("Invalid number in saved liquidation record.");
    return result;
  };
  return {
    id: s(value.id),
    time,
    exchange: exchange,
    asset: s(value.asset),
    symbol: s(value.symbol),
    side,
    quantity: optional(value.quantity),
    price: optional(value.price),
    value: optional(value.value),
    currency: s(value.currency),
  };
}

async function readSaved(path: string): Promise<Liquidation[]> {
  const text = await readFile(path, "utf8");
  const result = new Map<string, Liquidation>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;
    let item: Liquidation;
    try {
      item = parseLiquidation(JSON.parse(line));
    } catch (e) {
      throw new Error(path + ":" + (i + 1) + ": " + errorText(e));
    }
    result.set(item.exchange + ":" + item.id, item);
  }
  return [...result.values()].sort((a, b) => a.time - b.time);
}

function validTrade(time: number, price: number, quantity: number): boolean {
  return (
    Number.isFinite(time) &&
    time > 0 &&
    Number.isFinite(price) &&
    price > 0 &&
    Number.isFinite(quantity) &&
    quantity > 0
  );
}

function summarise(data: Liquidation[], group: string, minutes: number): Row[] {
  if (!["exchange", "asset", "side", "time"].includes(group))
    throw new Error("--group must be exchange, asset, side or time.");
  const groups = new Map<
    string,
    {
      key: string;
      currency: string;
      count: number;
      longValue: number;
      shortValue: number;
      unknownValue: number;
      totalValue: number;
      largestValue: number;
      unvalued: number;
    }
  >();
  for (const l of data) {
    const key =
      group === "exchange"
        ? l.exchange
        : group === "asset"
          ? l.asset
          : group === "side"
            ? l.side
            : new Date(
                Math.floor(l.time / (minutes * 60000)) * minutes * 60000,
              ).toISOString();
    const id = JSON.stringify([key, l.currency]);
    const g = groups.get(id) ?? {
      key,
      currency: l.currency,
      count: 0,
      longValue: 0,
      shortValue: 0,
      unknownValue: 0,
      totalValue: 0,
      largestValue: 0,
      unvalued: 0,
    };
    g.count++;
    if (l.value === null) g.unvalued++;
    else {
      g.totalValue += l.value;
      g.largestValue = Math.max(g.largestValue, l.value);
      if (l.side === "long") g.longValue += l.value;
      else if (l.side === "short") g.shortValue += l.value;
      else g.unknownValue += l.value;
    }
    groups.set(id, g);
  }
  const result = [...groups.values()];
  if (group === "time")
    result.sort(
      (a, b) =>
        a.key.localeCompare(b.key) || a.currency.localeCompare(b.currency),
    );
  else
    result.sort(
      (a, b) =>
        a.currency.localeCompare(b.currency) || b.totalValue - a.totalValue,
    );
  return result.map((g) => ({
    [group]: g.key,
    currency: g.currency,
    liquidations: g.count,
    longValue: round(g.longValue),
    shortValue: round(g.shortValue),
    unknownValue: round(g.unknownValue),
    totalValue: round(g.totalValue),
    largestValue: round(g.largestValue),
    unvalued: g.unvalued,
  }));
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      asset: { type: "string" },
      exchange: { type: "string" },
      wallet: { type: "string" },
      days: { type: "string" },
      pages: { type: "string" },
      seconds: { type: "string" },
      input: { type: "string" },
      group: { type: "string" },
      minutes: { type: "string" },
      side: { type: "string" },
      minValue: { type: "string" },
      port: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      append: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  const usage =
    "Usage: node crypto-liquidations-api.mts <history|hyperliquid|binance-account|stream|summary|serve> [options]";
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);

  const format =
    v.format ??
    (v.out
      ? extname(v.out) === ".csv"
        ? "csv"
        : extname(v.out) === ".json"
          ? "json"
          : extname(v.out) === ".jsonl"
            ? "jsonl"
            : ""
      : "table");
  render([], format || "table");
  if (v.out && !format)
    throw new Error(
      "--out must end in .jsonl, .json or .csv. Use .jsonl to keep data for summary and serve.",
    );
  if (v.append && (!v.out || format !== "jsonl"))
    throw new Error("--append requires --out with a .jsonl file.");

  const assets = list(v.asset ?? "BTC,ETH", (x) => x.toUpperCase());
  for (const a of assets)
    if (!/^[A-Z0-9]+$/.test(a)) throw new Error("Invalid asset: " + a);
  const side = v.side;
  if (side !== undefined && side !== "long" && side !== "short")
    throw new Error("--side must be long or short.");
  const minValue =
    v.minValue === undefined ? 0 : positive(v.minValue, "minValue");
  const filter = (l: Liquidation): boolean =>
    (!side || l.side === side) &&
    (minValue === 0 || (l.value !== null && l.value >= minValue));

  const output = async (data: Liquidation[]): Promise<void> => {
    const filtered = data.filter(filter).sort((a, b) => a.time - b.time);
    if (v.out && format === "jsonl") {
      let combined = filtered;
      if (v.append) {
        let existing: Liquidation[] = [];
        try {
          existing = await readSaved(v.out);
        } catch (e) {
          if (!(e instanceof Error && "code" in e && e.code === "ENOENT"))
            throw e;
        }
        combined = [
          ...new Map(
            [...existing, ...filtered].map((l) => [l.exchange + ":" + l.id, l]),
          ).values(),
        ].sort((a, b) => a.time - b.time);
      }
      await save(v.out, serialise(combined));
      console.error("Saved " + combined.length + " liquidations to " + v.out);
      return;
    }
    const text = render(filtered.map(row), format);
    if (v.out) await save(v.out, text);
    else process.stdout.write(text);
  };

  if (command === "history") {
    const selected = list(v.exchange ?? "htx,bitget", (x) => x.toLowerCase());
    for (const e of selected)
      if (e !== "htx" && e !== "bitget")
        throw new Error(
          "history supports --exchange htx,bitget. Use stream for Binance, Bybit and OKX.",
        );
    if (assets.includes("ALL"))
      throw new Error(
        "history requires specific assets, for example --asset BTC,ETH.",
      );
    const pages = integer(v.pages, "pages", 1, 1);
    if (pages > 20) throw new Error("--pages must be at most 20.");
    const data = new Map<string, Liquidation>();
    const add = (l: Liquidation): void => {
      data.set(l.exchange + ":" + l.id, l);
    };
    let failures = 0;
    for (const exchange of selected) {
      for (const assetName of assets) {
        try {
          if (exchange === "htx") {
            const client = new HtxClient();
            let fromId: number | undefined;
            const seen = new Set<number>();
            for (let page = 0; page < pages; page++) {
              const result = await client.getLinearSwapLiquidationOrders({
                contract: assetName + "-USDT",
                trade_type: 0,
                direct: "prev",
                ...(fromId !== undefined ? { from_id: fromId } : {}),
              });
              if (!result.data.length) break;
              let added = 0;
              let minimum = Infinity;
              for (const item of result.data) {
                minimum = Math.min(minimum, item.query_id);
                if (seen.has(item.query_id)) continue;
                seen.add(item.query_id);
                added++;
                const price = Number(item.price);
                const value = Number(item.trade_turnover);
                if (!validTrade(item.created_at, price, Number(item.volume)))
                  continue;
                add({
                  id: item.contract_code + ":" + item.query_id,
                  time: item.created_at,
                  exchange: "htx",
                  asset: assetName,
                  symbol: item.contract_code,
                  side: opposite(item.direction),
                  quantity: Number.isFinite(value) ? value / price : null,
                  price,
                  value: Number.isFinite(value) ? value : null,
                  currency: "USDT",
                });
              }
              if (!added || !Number.isFinite(minimum)) break;
              fromId = minimum;
            }
          } else {
            const client = new BitgetClient();
            let cursor: string | undefined;
            const seen = new Set<string>();
            for (let page = 0; page < pages; page++) {
              const result = await client.getLiquidations({
                category: "USDT-FUTURES",
                symbol: assetName + "USDT",
                limit: "100",
                ...(cursor ? { cursor } : {}),
              });
              if (result.code !== "00000")
                throw new Error("Bitget error: " + result.msg);
              const items = result.data.list;
              const occurrences = new Map<string, number>();
              for (const item of items) {
                const price = Number(item.price);
                const quantity = Number(item.amount);
                const time = Number(item.ts);
                if (!validTrade(time, price, quantity)) continue;
                const base = [
                  item.symbol,
                  item.ts,
                  item.side,
                  item.price,
                  item.amount,
                ].join(":");
                const count = occurrences.get(base) ?? 0;
                occurrences.set(base, count + 1);
                add({
                  id: base + ":" + count,
                  time,
                  exchange: "bitget",
                  asset: assetName,
                  symbol: item.symbol,
                  side: item.side === "buy" ? "long" : "short",
                  quantity,
                  price,
                  value: quantity * price,
                  currency: "USDT",
                });
              }
              const next = result.data.cursor;
              if (!items.length || !next || seen.has(next)) break;
              seen.add(next);
              cursor = next;
            }
          }
        } catch (e) {
          failures++;
          console.error(exchange + " " + assetName + ": " + errorText(e));
        }
      }
    }
    await output([...data.values()]);
    if (failures) process.exitCode = 1;
    return;
  }

  if (command === "hyperliquid") {
    const user = wallet(v.wallet);
    const days = integer(v.days, "days", 30, 1);
    if (days > 365) throw new Error("--days must be at most 365.");
    const client = new HyperliquidClient();
    const endTime = Date.now();
    let startTime = endTime - days * 86400000;
    const data = new Map<string, Liquidation>();
    for (let page = 0; page < 100; page++) {
      const entries = await client.getUserNonFundingLedgerUpdates({
        user,
        startTime,
        endTime,
      });
      let latest = startTime;
      for (const entry of entries) {
        latest = Math.max(latest, entry.time);
        const delta = entry.delta;
        if (delta.type !== "liquidation") continue;
        delta.liquidatedPositions.forEach((p, i) => {
          if (v.asset && !assets.includes(p.coin.toUpperCase())) return;
          const size = Number(p.szi);
          data.set(entry.hash + ":" + entry.time + ":" + i, {
            id: entry.hash + ":" + entry.time + ":" + i,
            time: entry.time,
            exchange: "hyperliquid",
            asset: p.coin,
            symbol: p.coin,
            side: size > 0 ? "long" : size < 0 ? "short" : "unknown",
            quantity: Math.abs(size),
            price: null,
            value:
              delta.liquidatedPositions.length === 1 &&
              delta.liquidatedNtlPos !== undefined
                ? Math.abs(Number(delta.liquidatedNtlPos))
                : null,
            currency: "USDC",
          });
        });
      }
      if (entries.length < 500) break;
      if (page === 99)
        throw new Error("Too many ledger entries. Reduce --days.");
      if (latest <= startTime)
        throw new Error("Ledger pagination did not advance. Reduce --days.");
      startTime = latest;
    }
    await output([...data.values()]);
    return;
  }

  if (command === "binance-account") {
    const api_key = process.env.BINANCE_API_KEY;
    const api_secret = process.env.BINANCE_API_SECRET;
    if (!api_key || !api_secret)
      throw new Error("Set BINANCE_API_KEY and BINANCE_API_SECRET.");
    const client = new USDMClient({ api_key, api_secret });
    const days = integer(v.days, "days", 7, 1);
    if (days > 90) throw new Error("--days must be at most 90.");
    const endTime = Date.now();
    const data: Liquidation[] = [];
    for (const assetName of assets) {
      const symbol = assetName + "USDT";
      const orders = await client.getForceOrders({
        symbol,
        autoCloseType: "LIQUIDATION",
        startTime: endTime - days * 86400000,
        endTime,
        limit: 100,
      });
      if (orders.length === 100)
        console.error(
          "Binance returned 100 orders for " +
            symbol +
            "; reduce --days to narrow the range.",
        );
      for (const o of orders) {
        const quantity = Number(o.executedQty);
        if (quantity <= 0) continue;
        const price = Number(o.avgPrice);
        const value = Number(o.cumQuote);
        data.push({
          id: symbol + ":" + o.orderId,
          time: o.time,
          exchange: "binance",
          asset: assetName,
          symbol,
          side: opposite(o.side),
          quantity,
          price: Number.isFinite(price) ? price : null,
          value: Number.isFinite(value) ? value : null,
          currency: "USDT",
        });
      }
    }
    await output(data);
    return;
  }

  if (command === "stream") {
    const selected = list(v.exchange ?? "binance,bybit,okx", (x) =>
      x.toLowerCase(),
    );
    for (const e of selected)
      if (!["binance", "bybit", "okx"].includes(e))
        throw new Error("stream supports --exchange binance,bybit,okx.");
    const seconds = integer(v.seconds, "seconds", 60, 1);
    if (assets.includes("ALL")) {
      if (assets.length > 1)
        throw new Error("Use --asset all without other assets.");
      if (selected.includes("bybit"))
        throw new Error(
          "--asset all supports Binance and OKX. Use --exchange binance,okx, or list specific assets for Bybit.",
        );
    }
    if (v.out && format !== "jsonl")
      throw new Error(
        "stream saves to a .jsonl file. Use summary or convert the data afterwards.",
      );
    const data = new Map<string, Liquidation>();
    const closers: (() => void)[] = [];
    let writes = Promise.resolve();
    let writeError: unknown;
    let sequence = 0;
    const emit = (l: Liquidation): void => {
      if (!filter(l)) return;
      const key = l.exchange + ":" + l.id;
      if (data.has(key)) return;
      data.set(key, l);
      const line = JSON.stringify(l) + "\n";
      const path = v.out;
      if (path) {
        writes = writes
          .then(() => appendFile(path, line))
          .catch((e: unknown) => {
            writeError = e;
          });
      } else process.stdout.write(line);
    };
    let stop!: () => void;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
    });
    const onSignal = (): void => stop();
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    const timer = setTimeout(onSignal, seconds * 1000);
    let failures = 0;
    try {
      if (v.out) {
        const initial = v.append
          ? await readSaved(v.out).catch((e: unknown) => {
              if (e instanceof Error && "code" in e && e.code === "ENOENT")
                return [];
              throw e;
            })
          : [];
        for (const l of initial) data.set(l.exchange + ":" + l.id, l);
        if (!v.append) await save(v.out, "");
      }
      const starts: Promise<unknown>[] = [];
      const track = (name: string, p: Promise<unknown>): void => {
        starts.push(
          p.catch((e: unknown) => {
            failures++;
            console.error(name + ": " + errorText(e));
          }),
        );
      };

      if (selected.includes("binance")) {
        const ws = new BinanceWebsocket({ beautify: true }, quietLogger);
        closers.push(() => ws.closeAll());
        ws.on("exception", () => console.error("Binance WebSocket error."));
        ws.on("formattedMessage", (message) => {
          if (!isWsFormattedForceOrder(message)) return;
          const o = message.liquidationOrder;
          if (!o.symbol.endsWith("USDT")) return;
          const assetName = o.symbol.slice(0, -4);
          if (!assets.includes("ALL") && !assets.includes(assetName)) return;
          const quantity =
            Number(o.orderFilledAccumulatedQuantity) || Number(o.quantity);
          const price = Number(o.averagePrice) || Number(o.price);
          const time = Number(o.orderTradeTime) || Number(message.eventTime);
          if (!validTrade(time, price, quantity)) return;
          emit({
            id: [o.symbol, time, o.side, price, quantity].join(":"),
            time,
            exchange: "binance",
            asset: assetName,
            symbol: o.symbol,
            side: opposite(o.side),
            quantity,
            price,
            value: price * quantity,
            currency: "USDT",
          });
        });
        track(
          "binance",
          Promise.resolve(ws.subscribeAllLiquidationOrders("usdm")),
        );
      }

      if (selected.includes("bybit")) {
        const ws = new BybitWebsocket({}, quietLogger);
        closers.push(() => ws.closeAll());
        ws.on("exception", () => console.error("Bybit WebSocket error."));
        ws.on("update", (message: unknown) => {
          if (
            !isRecord(message) ||
            !s(message.topic).startsWith("allLiquidation.")
          )
            return;
          for (const item of arr(message.data)) {
            if (!isRecord(item)) continue;
            const symbol = s(item.s);
            const assetName = symbol.slice(0, -4);
            const time = n(item.T);
            const price = n(item.p);
            const quantity = n(item.v);
            if (
              !assets.includes(assetName) ||
              !validTrade(time, price, quantity)
            )
              continue;
            emit({
              id: [symbol, time, s(item.S), price, quantity, ++sequence].join(
                ":",
              ),
              time,
              exchange: "bybit",
              asset: assetName,
              symbol,
              side:
                s(item.S).toLowerCase() === "buy"
                  ? "long"
                  : s(item.S).toLowerCase() === "sell"
                    ? "short"
                    : "unknown",
              quantity,
              price,
              value: price * quantity,
              currency: "USDT",
            });
          }
        });
        track(
          "bybit",
          Promise.all(
            ws.subscribeV5(
              assets.map((a) => "allLiquidation." + a + "USDT"),
              "linear",
            ),
          ),
        );
      }

      if (selected.includes("okx")) {
        const rest = new OkxClient();
        const instruments = new Map<
          string,
          { asset: string; multiplier: number }
        >();
        if (assets.includes("ALL")) {
          const result = await rest.getInstruments({ instType: "SWAP" });
          for (const instrument of result) {
            if (
              instrument.ctType !== "linear" ||
              !instrument.instId.endsWith("-USDT-SWAP")
            )
              continue;
            const multiplier =
              Number(instrument.ctVal) * Number(instrument.ctMult || "1");
            if (Number.isFinite(multiplier) && multiplier > 0)
              instruments.set(instrument.instId, {
                asset: instrument.instId.split("-")[0] ?? instrument.instId,
                multiplier,
              });
          }
        }
        await Promise.all(
          assets
            .filter((a) => a !== "ALL")
            .map(async (a) => {
              try {
                const result = await rest.getInstruments({
                  instType: "SWAP",
                  instId: a + "-USDT-SWAP",
                });
                const instrument = result[0];
                if (!instrument || instrument.ctType !== "linear") {
                  console.error("OKX: no linear USDT swap for " + a);
                  return;
                }
                const multiplier =
                  Number(instrument.ctVal) * Number(instrument.ctMult || "1");
                if (Number.isFinite(multiplier) && multiplier > 0)
                  instruments.set(instrument.instId, { asset: a, multiplier });
              } catch (e) {
                failures++;
                console.error("OKX " + a + ": " + errorText(e));
              }
            }),
        );
        if (instruments.size) {
          const ws = new OkxWebsocket({}, quietLogger);
          closers.push(() => ws.closeAll());
          ws.on("exception", () => console.error("OKX WebSocket error."));
          ws.on("update", (message: unknown) => {
            if (!isRecord(message) || !isRecord(message.arg)) return;
            if (message.arg.channel !== "liquidation-orders") return;
            for (const item of arr(message.data)) {
              if (!isRecord(item)) continue;
              const symbol = s(item.instId);
              const instrument = instruments.get(symbol);
              if (!instrument) continue;
              for (const detail of arr(item.details)) {
                if (!isRecord(detail)) continue;
                const time = n(detail.ts);
                const price = n(detail.bkPx);
                const quantity = n(detail.sz) * instrument.multiplier;
                if (!validTrade(time, price, quantity)) continue;
                const pos = s(detail.posSide);
                emit({
                  id: [symbol, time, ++sequence].join(":"),
                  time,
                  exchange: "okx",
                  asset: instrument.asset,
                  symbol,
                  side:
                    pos === "long" || pos === "short"
                      ? pos
                      : opposite(s(detail.side)),
                  quantity,
                  price,
                  value: price * quantity,
                  currency: "USDT",
                });
              }
            }
          });
          track(
            "okx",
            Promise.all(
              ws.subscribe([
                { channel: "liquidation-orders", instType: "SWAP" },
              ]),
            ),
          );
        }
      }

      await Promise.all(starts);
      await stopped;
    } finally {
      clearTimeout(timer);
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
      for (const close of closers) close();
      await writes;
    }
    if (writeError) throw writeError;
    console.error("Stream finished.");
    if (failures) process.exitCode = 1;
    return;
  }

  if (command === "summary") {
    const data = (await readSaved(need(v.input, "input"))).filter(
      (l) =>
        filter(l) &&
        (!v.asset || assets.includes(l.asset.toUpperCase())) &&
        (!v.exchange ||
          list(v.exchange, (x) => x.toLowerCase()).includes(l.exchange)),
    );
    const rows = summarise(
      data,
      v.group ?? "exchange",
      integer(v.minutes, "minutes", 60, 1),
    );
    const text = render(rows, format);
    if (v.out) await save(v.out, text);
    else process.stdout.write(text);
    return;
  }

  if (command === "serve") {
    const input = need(v.input, "input");
    const port = integer(v.port, "port", 3000, 1);
    if (port > 65535) throw new Error("Invalid port.");
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== "GET") {
          res.writeHead(405).end("Method not allowed");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname === "/") {
          res
            .writeHead(200, { "content-type": "text/html; charset=utf-8" })
            .end(dashboard);
          return;
        }
        if (url.pathname !== "/api/liquidations") {
          res.writeHead(404).end("Not found");
          return;
        }
        const exchange = url.searchParams.get("exchange");
        const position = url.searchParams.get("side");
        const data = (await readSaved(input))
          .filter(
            (l) =>
              (!exchange || l.exchange === exchange) &&
              (!position || l.side === position),
          )
          .sort((a, b) => b.time - a.time);
        const csv = url.searchParams.get("format") === "csv";
        res
          .writeHead(200, {
            "content-type": csv
              ? "text/csv; charset=utf-8"
              : "application/json",
            "cache-control": "no-store",
          })
          .end(
            render(
              (csv ? data : data.slice(0, 500)).map(row),
              csv ? "csv" : "json",
            ),
          );
      } catch (e) {
        res
          .writeHead(502, { "content-type": "text/plain; charset=utf-8" })
          .end(errorText(e));
      }
    });
    server.listen(port, "127.0.0.1", () =>
      console.error("Dashboard: http://127.0.0.1:" + port),
    );
    return;
  }

  throw new Error(usage);
}

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crypto liquidations</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Crypto liquidations</h1><p><select id="exchange" aria-label="Exchange"><option value="">All exchanges</option><option>hyperliquid</option><option>binance</option><option>bybit</option><option>okx</option><option>bitget</option><option>htx</option></select> <select id="side" aria-label="Side"><option value="">All sides</option><option>long</option><option>short</option></select> <a id="csv" href="/api/liquidations?format=csv">Download CSV</a></p><main><table><thead></thead><tbody></tbody></table></main><pre id="errors"></pre><script>let sequence=0;async function load(){const id=++sequence;const q=new URLSearchParams();for(const k of ["exchange","side"]){const v=document.getElementById(k).value;if(v)q.set(k,v)}document.getElementById("csv").href="/api/liquidations?"+q.toString()+(q.toString()?"&":"")+"format=csv";try{const r=await fetch("/api/liquidations?"+q);if(!r.ok)throw new Error(await r.text());const rows=await r.json();if(id!==sequence)return;document.getElementById("errors").textContent="";const cols=rows.length?Object.keys(rows[0]).filter(k=>k!=="id"):[];for(const [target,items,tag] of [[document.querySelector("thead"),[cols],"th"],[document.querySelector("tbody"),rows.map(r=>cols.map(k=>r[k])),"td"]]){target.replaceChildren();for(const item of items){const tr=document.createElement("tr");for(const value of item){const cell=document.createElement(tag);cell.textContent=value??"";tr.append(cell)}target.append(tr)}}}catch(e){if(id===sequence)document.getElementById("errors").textContent=String(e)}}for(const k of ["exchange","side"])document.getElementById(k).addEventListener("change",load);load();setInterval(load,5000);</script></html>';

if (
  /^crypto-liquidations-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
    setTimeout(() => process.exit(), 100).unref();
  });
}
