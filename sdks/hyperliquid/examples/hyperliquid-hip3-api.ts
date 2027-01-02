import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  RestClient,
  WebsocketClient,
  type FundingHistory,
  type OpenOrder,
  type PerpDex,
  type PerpMarginTier,
  type SubmitLimitOrderRequest,
} from "@siebly/hyperliquid-api";

const HOUR = 60 * 60 * 1000;

export interface Hip3Dex {
  index: number;
  name: string;
  fullName: string;
  deployer: string | null;
  oracleUpdater: string | null;
  collateral: string;
  markets: number;
  delisted: number;
  volume24h: number;
  openInterestValue: number;
}

export interface Hip3Market {
  dex: string;
  coin: string;
  assetId: number;
  category: string | null;
  displayName: string | null;
  keywords: string[];
  collateral: string;
  delisted: boolean;
  sizeDecimals: number;
  maxLeverage: number;
  isolatedOnly: boolean;
  marginTiers: PerpMarginTier[];
  markPrice: number | null;
  oraclePrice: number | null;
  midPrice: number | null;
  change24hPercent: number | null;
  oracleDifferencePercent: number | null;
  volume24h: number | null;
  openInterest: number | null;
  openInterestValue: number | null;
  hourlyFundingPercent: number | null;
}

interface DexData {
  index: number;
  name: string;
  dex: PerpDex | null;
  response: Awaited<ReturnType<RestClient["getPerpAssetContexts"]>>;
}

function num(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function limited<T, R>(
  items: T[],
  concurrency: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  return results;
}

export class HyperliquidHip3 {
  readonly client: RestClient;
  constructor(readonly testnet = false) {
    this.client = new RestClient({ testnet }, { timeout: 20_000 });
  }

  async selectDexs(
    selected?: string,
  ): Promise<Array<Omit<DexData, 'response'>>> {
    const all = await this.client.getPerpDexs();
    const entries = all.flatMap((dex, index): Array<Omit<DexData, 'response'>> => {
      if (dex) return [{ index, name: dex.name, dex }];
      if (index === 0 && selected === "main") {
        return [{ index, name: "main", dex: null }];
      }
      return [];
    });
    if (!selected) return entries;
    const found = entries.filter((entry) => entry.name === selected);
    if (!found.length) {
      throw new Error(
        "Unknown HIP-3 DEX: " +
          selected +
          ". Available: " +
          entries.map((entry) => entry.name).join(", "),
      );
    }
    return found;
  }

  async snapshot(selected?: string) {
    const entries = await this.selectDexs(selected);
    const [spot, annotations] = await Promise.all([
      this.client.getSpotMetadata(),
      this.client.getConcisePerpAnnotations(),
    ]);
    const tokens = new Map(
      spot.tokens.map((token) => [token.index, token.name]),
    );
    const notes = new Map(annotations);
    const warnings: string[] = [];
    const data = await limited(
      entries,
      3,
      async (entry): Promise<DexData | null> => {
        try {
          const response = await this.client.getPerpAssetContexts(
            entry.dex ? { dex: entry.name } : {},
          );
          return { ...entry, response };
        } catch (error) {
          warnings.push(
            entry.name +
              ": " +
              (error instanceof Error ? error.message : String(error)),
          );
          return null;
        }
      },
    );

    const dexs: Hip3Dex[] = [];
    const markets: Hip3Market[] = [];
    for (const entry of data) {
      if (!entry) continue;
      const [meta, contexts] = entry.response;
      const collateral =
        tokens.get(meta.collateralToken) ?? "token:" + meta.collateralToken;
      const list: Hip3Market[] = meta.universe.map((asset, index) => {
        const ctx = contexts[index];
        const delisted = asset.isDelisted === true;
        const markPrice = delisted ? null : num(ctx?.markPx);
        const oraclePrice = delisted ? null : num(ctx?.oraclePx);
        const previous = num(ctx?.prevDayPx);
        const openInterest = delisted ? null : num(ctx?.openInterest);
        const funding = delisted ? null : num(ctx?.funding);
        const note = notes.get(asset.name);
        return {
          dex: entry.name,
          coin: asset.name,
          assetId:
            entry.index === 0 ? index : 100_000 + entry.index * 10_000 + index,
          category: note?.category ?? null,
          displayName: note?.displayName ?? null,
          keywords: note?.keywords ?? [],
          collateral,
          delisted,
          sizeDecimals: asset.szDecimals,
          maxLeverage: asset.maxLeverage,
          isolatedOnly:
            asset.marginMode === "noCross" ||
            asset.marginMode === "strictIsolated" ||
            asset.onlyIsolated === true,
          marginTiers:
            meta.marginTables.find(([id]) => id === asset.marginTableId)?.[1]
              .marginTiers ?? [],
          markPrice,
          oraclePrice,
          midPrice: delisted ? null : num(ctx?.midPx),
          change24hPercent:
            markPrice !== null && previous
              ? ((markPrice - previous) / previous) * 100
              : null,
          oracleDifferencePercent:
            markPrice !== null && oraclePrice
              ? ((markPrice - oraclePrice) / oraclePrice) * 100
              : null,
          volume24h: delisted ? null : num(ctx?.dayNtlVlm),
          openInterest,
          openInterestValue:
            markPrice !== null && openInterest !== null
              ? markPrice * openInterest
              : null,
          hourlyFundingPercent: funding === null ? null : funding * 100,
        };
      });
      const active = list.filter((market) => !market.delisted);
      markets.push(...list);
      dexs.push({
        index: entry.index,
        name: entry.name,
        fullName: entry.dex?.fullName ?? "Hyperliquid",
        deployer: entry.dex?.deployer ?? null,
        oracleUpdater: entry.dex?.oracleUpdater ?? null,
        collateral,
        markets: active.length,
        delisted: list.length - active.length,
        volume24h: active.reduce((sum, m) => sum + (m.volume24h ?? 0), 0),
        openInterestValue: active.reduce(
          (sum, m) => sum + (m.openInterestValue ?? 0),
          0,
        ),
      });
    }
    return { time: new Date().toISOString(), dexs, markets, warnings };
  }

  async market(coin: string) {
    const parts = coin.split(":");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error(
        "Use a prefixed HIP-3 market name, for example xyz:TSLA.",
      );
    }
    const [dex, ticker] = parts;
    const entries = await this.selectDexs(dex);
    const entry = entries[0];
    const [[meta, contexts], resolved] = await Promise.all([
      this.client.getPerpAssetContexts({ dex }),
      this.client.resolveAsset(coin),
    ]);
    const index = meta.universe.findIndex(
      (asset) =>
        asset.name === coin ||
        asset.name.toLowerCase() === (dex + ":" + ticker).toLowerCase(),
    );
    if (index < 0 || resolved.kind !== "hip3") {
      throw new Error("Unknown HIP-3 market: " + coin);
    }
    return {
      dex,
      dexIndex: entry.index,
      asset: meta.universe[index],
      context: contexts[index],
      resolved,
      collateralToken: meta.collateralToken,
      marginTiers:
        meta.marginTables.find(
          ([id]) => id === meta.universe[index].marginTableId,
        )?.[1].marginTiers ?? [],
    };
  }

  async details(coin: string) {
    const market = await this.market(coin);
    const name = market.asset.name;
    const [annotation, limits, status, capped] = await Promise.all([
      this.client.getPerpAnnotation({ coin: name }),
      this.client.getPerpDexLimits({ dex: market.dex }),
      this.client.getPerpDexStatus({ dex: market.dex }),
      this.client.getPerpsAtOpenInterestCap({ dex: market.dex }),
    ]);
    const cap = limits.coinToOiCap.find(([c]) => c === name)?.[1] ?? null;
    const mark = num(market.context?.markPx);
    const oi = num(market.context?.openInterest);
    const oiValue = mark !== null && oi !== null ? mark * oi : null;
    const book = market.asset.isDelisted
      ? null
      : await this.client.getOrderBook({ coin: name });
    const bids = book?.levels[0] ?? [];
    const asks = book?.levels[1] ?? [];
    const bestBid = num(bids[0]?.px);
    const bestAsk = num(asks[0]?.px);
    const depth = (levels: typeof bids) =>
      levels
        .slice(0, 10)
        .reduce((sum, l) => sum + Number(l.px) * Number(l.sz), 0);
    const bidDepth = depth(bids);
    const askDepth = depth(asks);
    return {
      coin: name,
      assetId: market.resolved.assetId,
      sizeDecimals: market.asset.szDecimals,
      maxLeverage: market.asset.maxLeverage,
      marginMode:
        market.asset.marginMode ??
        (market.asset.onlyIsolated ? "isolated" : "cross or isolated"),
      marginTiers: market.marginTiers,
      delisted: market.asset.isDelisted === true,
      annotation,
      context: market.context ?? null,
      limits: {
        marketOpenInterestCap: cap,
        dexOpenInterestCap: limits.totalOiCap,
        maxTransfer: limits.maxTransferNtl,
        marketCapUsedPercent:
          oiValue !== null && Number(cap) > 0
            ? (oiValue / Number(cap)) * 100
            : null,
        atOpenInterestCap: capped.includes(name),
        dexNetDeposits: status.totalNetDeposit,
      },
      orderBook: {
        bestBid,
        bestAsk,
        spreadPercent:
          bestBid !== null && bestAsk !== null && bestBid + bestAsk > 0
            ? ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 100
            : null,
        bidDepth,
        askDepth,
        imbalance:
          bidDepth + askDepth > 0
            ? (bidDepth - askDepth) / (bidDepth + askDepth)
            : null,
        bids: bids.slice(0, 5),
        asks: asks.slice(0, 5),
      },
    };
  }

  async account(input: string, selected?: string) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(input)) {
      throw new Error(
        "Set --user or HYPERLIQUID_ACCOUNT_ADDRESS to a public account address.",
      );
    }
    const role = await this.client.getUserRole({ user: input });
    const user = role.role === "agent" ? role.data.user : input;
    const dexs = await this.selectDexs(selected);
    const accounts = await limited(dexs, 3, async ({ name }) => {
      const [summary, orders] = await Promise.all([
        this.client.getPerpAccountSummary({
          user,
          dex: name === "main" ? "" : name,
        }),
        this.client.getOpenOrders({ user, dex: name === "main" ? "" : name }),
      ]);
      return {
        dex: name,
        accountValue: summary.marginSummary.accountValue,
        marginUsed: summary.marginSummary.totalMarginUsed,
        withdrawable: summary.withdrawable,
        positions: summary.assetPositions.map(({ position }) => position),
        openOrders: orders,
      };
    });
    return { user, accounts };
  }

  async funding(coin: string, days: number) {
    const market = await this.market(coin);
    const end = Date.now();
    let start = end - days * 24 * HOUR;
    const records = new Map<number, FundingHistory>();
    let complete = true;
    for (let page = 0; page < 20; page++) {
      const batch = await this.client.getFundingHistory({
        coin: market.asset.name,
        startTime: start,
        endTime: end,
      });
      if (!batch.length) break;
      let latest = start;
      for (const record of batch) {
        if (record.time >= start && record.time <= end) {
          records.set(record.time, record);
        }
        latest = Math.max(latest, record.time);
      }
      if (latest <= start) {
        if (batch.some((r) => r.time === start)) {
          start += 1;
          if (batch.length < 500) break;
          continue;
        }
        break;
      }
      start = latest + 1;
      if (batch.length < 500 || start > end) break;
      if (page === 19) complete = false;
    }
    const history = [...records.values()].sort((a, b) => a.time - b.time);
    return {
      coin: market.asset.name,
      complete,
      settlements: history.length,
      cumulativeFundingPercent: history.reduce(
        (sum, r) => sum + Number(r.fundingRate) * 100,
        0,
      ),
      positiveSettlements: history.filter((r) => Number(r.fundingRate) > 0)
        .length,
      negativeSettlements: history.filter((r) => Number(r.fundingRate) < 0)
        .length,
      history,
    };
  }
}

type Row = Record<string, unknown>;

function toCsv(rows: Row[]): string {
  if (!rows.length) return "";
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return "";
    let text =
      typeof value === "object" ? JSON.stringify(value) : String(value);
    if (typeof value === "string" && /^[=+@\t\r\n-]/.test(text)) {
      text = "'" + text;
    }
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return (
    [
      keys.map(cell).join(","),
      ...rows.map((row) => keys.map((key) => cell(row[key])).join(",")),
    ].join("\n") + "\n"
  );
}

function isRows(value: unknown): value is Row[] {
  return (
    Array.isArray(value) &&
    value.every((v) => typeof v === "object" && v !== null && !Array.isArray(v))
  );
}

function positive(
  value: string | undefined,
  fallback: number | undefined,
  name: string,
) {
  const n = value === undefined ? fallback : Number(value);
  if (n === undefined || !Number.isFinite(n) || n <= 0) {
    throw new Error("--" + name + " must be a positive number.");
  }
  return n;
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error("Missing --" + name + ".");
  return value;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[c];
  });
}

const help = `Usage: node hyperliquid-hip3-api.mts <command> [options]

Commands:
  dexs                         List HIP-3 DEXs and their totals
  markets                      Search and filter HIP-3 markets
  compare --search TSLA        Compare markets for the same underlying
  market --coin xyz:TSLA       Read metadata, margin tiers, caps and order book
  history --coin xyz:TSLA      Read candles, recent trades and paginated funding
  account --user 0x...         Read positions and open orders on HIP-3 DEXs
  stream --coin xyz:TSLA       Stream order books and trades as JSON Lines
  serve                        Serve a read-only dashboard on localhost
  order --coin xyz:TSLA        Preview a post-only limit order
  cancel --coin xyz:TSLA       Preview cancellation of one open order

Options:
  --dex xyz  --search TSLA  --category stocks  --sort volume|oi|change|funding
  --min-volume 1000  --all  --days 7
  --format json|csv|table  --out file
  --seconds 30  --record events.jsonl  --port 3000
  --side buy|sell  --price 100  --size 0.2  --reduce-only
  --oid 123  --send  --testnet
`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dex: { type: "string" },
      coin: { type: "string" },
      search: { type: "string" },
      category: { type: "string" },
      sort: { type: "string", default: "volume" },
      "min-volume": { type: "string" },
      all: { type: "boolean", default: false },
      days: { type: "string" },
      user: { type: "string" },
      format: { type: "string", default: "json" },
      out: { type: "string" },
      seconds: { type: "string" },
      record: { type: "string" },
      port: { type: "string" },
      side: { type: "string" },
      price: { type: "string" },
      size: { type: "string" },
      "reduce-only": { type: "boolean", default: false },
      oid: { type: "string" },
      send: { type: "boolean", default: false },
      testnet: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(help);
    return;
  }
  if (positionals.length > 1)
    throw new Error("Unexpected positional argument.");
  if (!["json", "csv", "table"].includes(values.format)) {
    throw new Error("--format must be json, csv or table.");
  }
  if (!["volume", "oi", "change", "funding"].includes(values.sort)) {
    throw new Error("--sort must be volume, oi, change or funding.");
  }
  const hip3 = new HyperliquidHip3(values.testnet);
  const client = hip3.client;
  const accountInput = values.user ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;

  function filter(markets: Hip3Market[]) {
    const search = values.search?.toLowerCase();
    const category = values.category?.toLowerCase();
    const minimum =
      values["min-volume"] === undefined ? 0 : Number(values["min-volume"]);
    if (!Number.isFinite(minimum) || minimum < 0) {
      throw new Error("--min-volume must be zero or a positive number.");
    }
    const field = {
      volume: "volume24h",
      oi: "openInterestValue",
      change: "change24hPercent",
      funding: "hourlyFundingPercent",
    }[values.sort as "volume" | "oi" | "change" | "funding"] as
      | "volume24h"
      | "openInterestValue"
      | "change24hPercent"
      | "hourlyFundingPercent";
    return markets
      .filter((m) => values.all || !m.delisted)
      .filter((m) => !category || m.category?.toLowerCase() === category)
      .filter((m) => minimum === 0 || (m.volume24h ?? 0) >= minimum)
      .filter(
        (m) =>
          !search ||
          [m.coin, m.displayName ?? "", ...m.keywords].some((text) =>
            text.toLowerCase().includes(search),
          ),
      )
      .sort((a, b) => (b[field] ?? -Infinity) - (a[field] ?? -Infinity) || 0);
  }

  async function output(data: unknown, csvRows?: Row[]) {
    let text: string;
    if (values.format === "csv") {
      const rows = csvRows ?? (isRows(data) ? data : null);
      if (!rows)
        throw new Error("CSV requires a list. Use --format json or table.");
      text = toCsv(rows);
    } else if (values.format === "table") {
      const rows = csvRows ?? data;
      if (!values.out) {
        if (isRows(rows)) {
          console.table(
            rows.map((row) =>
              Object.fromEntries(
                Object.entries(row).filter(
                  ([, v]) => typeof v !== "object" || v === null,
                ),
              ),
            ),
          );
        } else {
          console.dir(rows, { depth: null });
        }
        return;
      }
      throw new Error("Use --format json or csv with --out.");
    } else {
      text = JSON.stringify(data, null, 2) + "\n";
    }
    if (values.out) {
      await mkdir(dirname(values.out), { recursive: true });
      await writeFile(values.out, text);
      console.error("Saved " + values.out);
    } else {
      process.stdout.write(text);
    }
  }

  if (values.send && command !== "order" && command !== "cancel") {
    throw new Error("--send is only valid for order and cancel.");
  }

  if (command === "dexs" || command === "markets" || command === "compare") {
    const snapshot = await hip3.snapshot(values.dex);
    for (const warning of snapshot.warnings) console.error(warning);
    if (snapshot.warnings.length) process.exitCode = 1;
    if (command === "dexs") {
      await output(
        snapshot.dexs,
        snapshot.dexs.map((d) => ({ ...d })),
      );
      return;
    }
    if (command === "markets") {
      const markets = filter(snapshot.markets);
      await output(
        markets,
        markets.map((m) => ({ ...m })),
      );
      return;
    }
    const groups = new Map<string, Hip3Market[]>();
    for (const market of filter(snapshot.markets)) {
      const ticker = market.coin.split(":")[1]?.toUpperCase();
      if (!ticker) continue;
      const group = groups.get(ticker) ?? [];
      group.push(market);
      groups.set(ticker, group);
    }
    const comparisons: Row[] = [];
    for (const [ticker, markets] of groups) {
      if (markets.length < 2 && !values.search) continue;
      const priced = markets.filter(
        (m) => m.markPrice !== null && m.markPrice > 0,
      );
      const prices = priced.map((m) => m.markPrice as number);
      const low = prices.length ? Math.min(...prices) : null;
      const high = prices.length ? Math.max(...prices) : null;
      for (const m of markets) {
        comparisons.push({
          ticker,
          coin: m.coin,
          category: m.category,
          collateral: m.collateral,
          markPrice: m.markPrice,
          midPrice: m.midPrice,
          hourlyFundingPercent: m.hourlyFundingPercent,
          volume24h: m.volume24h,
          priceRangePercent:
            low !== null && high !== null ? ((high - low) / low) * 100 : null,
        });
      }
    }
    await output(comparisons);
    return;
  }

  if (command === "market") {
    await output(await hip3.details(required(values.coin, "coin")));
    return;
  }

  if (command === "history") {
    const days = positive(values.days, 3, "days");
    if (days > 90) throw new Error("--days must be at most 90.");
    const market = await hip3.market(required(values.coin, "coin"));
    const coin = market.asset.name;
    const end = Date.now();
    const [candles, trades, funding] = await Promise.all([
      client.getCandles({
        coin,
        interval: days <= 7 ? "1h" : "1d",
        startTime: end - days * 24 * HOUR,
        endTime: end,
      }),
      market.asset.isDelisted
        ? Promise.resolve([])
        : client.getRecentTrades({ coin }),
      hip3.funding(coin, days),
    ]);
    if (!funding.complete) process.exitCode = 1;
    await output(
      {
        coin,
        closedCandles: candles.filter((candle) => candle.T < end),
        recentTrades: trades,
        funding,
      },
      funding.history.map((record) => ({
        time: new Date(record.time).toISOString(),
        coin: record.coin,
        fundingRate: record.fundingRate,
        premium: record.premium,
      })),
    );
    return;
  }

  if (command === "account") {
    const result = await hip3.account(
      required(accountInput, "user"),
      values.dex,
    );
    await output(
      result,
      result.accounts.flatMap((a) =>
        a.positions.map((p) => ({
          dex: a.dex,
          coin: p.coin,
          size: p.szi,
          entryPrice: p.entryPx,
          positionValue: p.positionValue,
          marginUsed: p.marginUsed,
          liquidationPrice: p.liquidationPx,
          unrealizedPnl: p.unrealizedPnl,
        })),
      ),
    );
    return;
  }

  if (command === "stream") {
    const market = await hip3.market(required(values.coin, "coin"));
    if (market.asset.isDelisted) throw new Error("This market is delisted.");
    const coin = market.asset.name;
    const seconds = positive(values.seconds, 30, "seconds");
    const ws = new WebsocketClient({ testnet: values.testnet });
    const events: string[] = [];
    const seen = new Set<string>();
    await new Promise<void>((resolve, reject) => {
      let stopped = false;
      const timer = setTimeout(() => stop(), seconds * 1000);
      function onSignal() {
        stop();
      }
      function stop(error?: unknown) {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        ws.closeAll();
        if (error) reject(error);
        else resolve();
      }
      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);
      const emit = (event: unknown) => {
        const line = JSON.stringify(event);
        console.log(line);
        if (values.record) events.push(line);
      };
      ws.on("exception", (event) => {
        console.error(event);
        process.exitCode = 1;
      });
      ws.on("message", (event) => {
        if (stopped) return;
        if (event.channel === "l2Book" && event.data.coin === coin) {
          const [bids, asks] = event.data.levels;
          emit({
            channel: "orderBook",
            coin,
            time: event.data.time,
            bestBid: bids[0]?.px ?? null,
            bestAsk: asks[0]?.px ?? null,
            bids: bids.slice(0, 5),
            asks: asks.slice(0, 5),
          });
        } else if (event.channel === "trades") {
          for (const trade of event.data) {
            if (trade.coin !== coin) continue;
            const key = trade.time + ":" + trade.tid;
            if (seen.has(key)) continue;
            seen.add(key);
            if (seen.size > 10_000) {
              const first = seen.values().next().value;
              if (first !== undefined) seen.delete(first);
            }
            emit({
              channel: "trade",
              coin,
              time: trade.time,
              id: trade.tid,
              side: trade.side === "B" ? "buy" : "sell",
              price: trade.px,
              size: trade.sz,
            });
          }
        }
      });
      Promise.all([
        ws.subscribe({ type: "l2Book", coin }),
        ws.subscribe({ type: "trades", coin }),
      ]).catch((error: unknown) => stop(error));
    });
    if (values.record) {
      await mkdir(dirname(values.record), { recursive: true });
      await writeFile(
        values.record,
        events.length ? events.join("\n") + "\n" : "",
      );
    }
    return;
  }

  if (command === "serve") {
    const port = positive(values.port, 3000, "port");
    if (!Number.isInteger(port) || port > 65535)
      throw new Error("Invalid port.");
    await hip3.selectDexs(values.dex);
    type Snapshot = Awaited<ReturnType<HyperliquidHip3["snapshot"]>>;
    let cached: { at: number; data: Promise<Snapshot> } | undefined;
    const getSnapshot = () => {
      if (!cached || Date.now() - cached.at > 15_000) {
        const data = hip3.snapshot(values.dex);
        const entry = { at: Date.now(), data };
        cached = entry;
        data.catch(() => {
          if (cached === entry) cached = undefined;
        });
      }
      return cached.data;
    };
    const server = createServer(async (request, response) => {
      try {
        if (request.method !== "GET") {
          response.writeHead(405).end("Method not allowed");
          return;
        }
        const url = new URL(request.url ?? "/", "http://localhost");
        if (url.pathname !== "/" && url.pathname !== "/api/markets") {
          response.writeHead(404).end("Not found");
          return;
        }
        const snapshot = await getSnapshot();
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        const markets = filter(snapshot.markets).filter(
          (m) =>
            !q ||
            [m.coin, m.displayName ?? "", m.category ?? "", ...m.keywords].some(
              (v) => v.toLowerCase().includes(q),
            ),
        );
        if (url.pathname === "/api/markets") {
          response
            .writeHead(200, {
              "content-type": "application/json; charset=utf-8",
            })
            .end(JSON.stringify({ ...snapshot, markets }));
          return;
        }
        const fmt = (n: number | null) =>
          n === null
            ? ""
            : n.toLocaleString("en-GB", { maximumFractionDigits: 4 });
        const rows = markets
          .map(
            (m) =>
              "<tr><td>" +
              [m.coin, m.category ?? "", m.collateral]
                .map(escapeHtml)
                .join("</td><td>") +
              "</td><td>" +
              [
                m.markPrice,
                m.change24hPercent,
                m.volume24h,
                m.openInterestValue,
                m.hourlyFundingPercent,
                m.maxLeverage,
              ]
                .map(fmt)
                .join("</td><td>") +
              "</td></tr>",
          )
          .join("");
        const dexs = snapshot.dexs
          .map(
            (d) =>
              "<li>" +
              escapeHtml(
                d.fullName +
                  " (" +
                  d.name +
                  "): " +
                  d.markets +
                  " markets, collateral " +
                  d.collateral,
              ) +
              "</li>",
          )
          .join("");
        const warnings = snapshot.warnings
          .map((w) => "<p>Incomplete data: " + escapeHtml(w) + "</p>")
          .join("");
        const reload = q ? "" : '<meta http-equiv="refresh" content="30">';
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy":
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
        });
        response.end(
          '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
            reload +
            "<title>Hyperliquid HIP-3 markets</title><style>" +
            "body{font-family:system-ui;margin:2rem}table{border-collapse:collapse;width:100%}" +
            "td,th{padding:.4rem;border-bottom:1px solid #ddd;text-align:left}</style></head><body>" +
            "<h1>Hyperliquid HIP-3 markets</h1><p>Updated " +
            escapeHtml(snapshot.time) +
            "</p>" +
            warnings +
            "<details><summary>Deployed DEXs</summary><ul>" +
            dexs +
            '</ul></details><form><p><input name="q" placeholder="Search markets" value="' +
            escapeHtml(q) +
            '"> <button>Search</button></p></form><table><thead><tr><th>Market</th>' +
            "<th>Category</th><th>Collateral</th><th>Mark price</th><th>24h change %</th>" +
            "<th>24h volume</th><th>Open interest value</th><th>Hourly funding %</th>" +
            "<th>Max leverage</th></tr></thead><tbody>" +
            rows +
            "</tbody></table></body></html>",
        );
      } catch (error) {
        console.error(error);
        if (!response.headersSent) response.writeHead(500);
        response.end("Unable to read market data");
      }
    });
    server.listen(port, "127.0.0.1", () => {
      console.log("Hyperliquid HIP-3 dashboard: http://127.0.0.1:" + port);
    });
    return;
  }

  if (command === "order" || command === "cancel") {
    const market = await hip3.market(required(values.coin, "coin"));
    const coin = market.asset.name;
    const user = required(accountInput, "user");
    if (!/^0x[0-9a-fA-F]{40}$/.test(user))
      throw new Error("Invalid account address.");
    let order: SubmitLimitOrderRequest | undefined;
    let orderToCancel: OpenOrder | undefined;

    if (command === "order") {
      if (market.asset.isDelisted) throw new Error("This market is delisted.");
      const side = required(values.side, "side");
      if (side !== "buy" && side !== "sell") {
        throw new Error("--side must be buy or sell.");
      }
      const price = required(values.price, "price");
      const size = required(values.size, "size");
      const decimal = /^(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$/;
      for (const [name, value] of [
        ["price", price],
        ["size", size],
      ]) {
        if (
          !decimal.test(value) ||
          !(Number(value) > 0) ||
          !Number.isFinite(Number(value))
        ) {
          throw new Error(
            "--" +
              name +
              " must be a positive decimal string without trailing fractional zeroes.",
          );
        }
      }
      if ((size.split(".")[1]?.length ?? 0) > market.asset.szDecimals) {
        throw new Error(
          "Size supports at most " +
            market.asset.szDecimals +
            " decimal places.",
        );
      }
      const priceDecimals = Math.max(0, 6 - market.asset.szDecimals);
      const fractional = price.split(".")[1] ?? "";
      const significant = price.replace(".", "").replace(/^0+/, "").length;
      if (
        fractional.length > priceDecimals ||
        (fractional.length > 0 && significant > 5)
      ) {
        throw new Error(
          "Price must have at most 5 significant figures and " +
            priceDecimals +
            " decimal places, or be an integer.",
        );
      }
      order = {
        symbol: coin,
        side,
        price,
        size,
        postOnly: true,
        reduceOnly: values["reduce-only"],
        clientOrderId: "0x" + randomBytes(16).toString("hex"),
      };
    } else {
      const oid = positive(values.oid, undefined, "oid");
      if (!Number.isSafeInteger(oid)) throw new Error("Invalid --oid.");
      const orders = await client.getOpenOrders({ user, dex: market.dex });
      orderToCancel = orders.find((o) => o.oid === oid && o.coin === coin);
      if (!orderToCancel)
        throw new Error("No matching open order for this account and market.");
    }

    const preview = {
      network: values.testnet ? "testnet" : "mainnet",
      user,
      assetId: market.resolved.assetId,
      action: command,
      request: order ?? { coin, oid: orderToCancel?.oid },
      ...(order ? { notional: Number(order.price) * Number(order.size) } : {}),
    };
    if (!values.send) {
      await output({ dryRun: true, ...preview });
      return;
    }
    const privateKey = required(
      process.env.HYPERLIQUID_API_WALLET_KEY,
      "HYPERLIQUID_API_WALLET_KEY environment variable",
    );
    const role = await client.getUserRole({ user });
    if (
      role.role === "agent" ||
      role.role === "subAccount" ||
      role.role === "vault"
    ) {
      throw new Error("Use the main account address for this order example.");
    }
    const signer = new RestClient(
      { testnet: values.testnet, accountAddress: user, privateKey },
      { timeout: 20_000 },
    );
    if (
      (await signer.getAccountAddress()).toLowerCase() !== user.toLowerCase()
    ) {
      throw new Error(
        "The signing wallet does not belong to the requested account.",
      );
    }
    console.error(JSON.stringify(preview));
    let result;
    try {
      result = order
        ? await signer.submitLimitOrder(order)
        : await signer.cancelOrders({
            cancels: [{ a: coin, o: orderToCancel!.oid }],
          });
    } catch (error) {
      throw new Error(
        "The request outcome is unknown. Check open orders and order history before retrying. " +
          (error instanceof Error ? error.message : String(error)),
      );
    }
    await output(result);
    if (
      result.status !== "ok" ||
      result.response.data?.statuses.some(
        (status) =>
          typeof status === "object" && status !== null && "error" in status,
      )
    ) {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error("Unknown command: " + command + ". Use --help.");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
