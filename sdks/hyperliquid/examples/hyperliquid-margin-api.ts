import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  type PerpAsset,
  type PerpMarginTable,
  type PerpMarginTier,
  type PerpPosition,
  type UpdateIsolatedMarginRequest,
  type UpdateLeverageRequest,
} from "@siebly/hyperliquid-api";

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

const round = (n: number): number => Number(n.toFixed(8));
const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

function need(value: string | undefined, name: string): string {
  if (value === undefined || value.trim() === "")
    throw new Error("Missing --" + name + ".");
  return value.trim();
}

interface Tier {
  lowerBound: number;
  upperBound: number | null;
  maxLeverage: number;
  maintenanceRate: number;
  maintenanceDeduction: number;
}

interface Market {
  coin: string;
  dex: string;
  collateral: string;
  asset: PerpAsset;
  tiers: Tier[];
  markPrice: number | null;
  isolatedOnly: boolean;
  strictIsolated: boolean;
}

function buildTiers(input: PerpMarginTier[]): Tier[] {
  const sorted = [...input].sort(
    (a, b) => Number(a.lowerBound) - Number(b.lowerBound),
  );
  const tiers: Tier[] = [];
  for (const item of sorted) {
    const lowerBound = Number(item.lowerBound);
    const maintenanceRate = 1 / (2 * item.maxLeverage);
    const previous = tiers[tiers.length - 1];
    const maintenanceDeduction = previous
      ? previous.maintenanceDeduction +
        lowerBound * (maintenanceRate - previous.maintenanceRate)
      : 0;
    if (previous) previous.upperBound = lowerBound;
    tiers.push({
      lowerBound,
      upperBound: null,
      maxLeverage: item.maxLeverage,
      maintenanceRate,
      maintenanceDeduction,
    });
  }
  if (!tiers.length) throw new Error("Margin table has no tiers.");
  return tiers;
}

function tierFor(market: Market, notional: number): Tier {
  let selected = market.tiers[0];
  if (!selected) throw new Error("No margin tier for " + market.coin);
  for (const tier of market.tiers) {
    if (notional >= tier.lowerBound) selected = tier;
  }
  return selected;
}

function maintenance(market: Market, notional: number): number {
  const tier = tierFor(market, notional);
  return Math.max(
    0,
    notional * tier.maintenanceRate - tier.maintenanceDeduction,
  );
}

async function loadMarkets(
  client: RestClient,
  dexInput: string | undefined,
): Promise<Market[]> {
  const requested = (dexInput ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  let dexes: string[];
  if (requested.includes("all")) {
    dexes = (await client.getPerpDexs()).map((d) => d?.name ?? "");
  } else if (requested.length) {
    dexes = [...new Set(requested.map((d) => (d === "main" ? "" : d)))];
  } else {
    dexes = [""];
  }
  const spot = await client.getSpotMetadata();
  const batches: Market[][] = [];
  // Limit concurrency to avoid bursts when reading every HIP-3 DEX.
  for (let start = 0; start < dexes.length; start += 3) {
    const group = await Promise.all(
      dexes.slice(start, start + 3).map(async (dex) => {
        const [meta, contexts] = await client.getPerpAssetContexts(
          dex ? { dex } : {},
        );
        const tables = new Map<number, PerpMarginTable>(meta.marginTables);
        const missing = [
          ...new Set(
            meta.universe
              .filter(
                (a) =>
                  !a.isDelisted &&
                  a.marginTableId >= 50 &&
                  !tables.has(a.marginTableId),
              )
              .map((a) => a.marginTableId),
          ),
        ];
        for (const id of missing) {
          tables.set(id, await client.getMarginTable({ id }));
        }
        const collateral =
          spot.tokens.find((t) => t.index === meta.collateralToken)?.name ??
          String(meta.collateralToken);
        const result: Market[] = [];
        meta.universe.forEach((asset, i) => {
          if (asset.isDelisted) return;
          const raw =
            asset.marginTableId < 50
              ? [{ lowerBound: "0", maxLeverage: asset.marginTableId }]
              : tables.get(asset.marginTableId)?.marginTiers;
          if (!raw)
            throw new Error("Missing margin table for " + asset.name + ".");
          const mark = Number(contexts[i]?.markPx);
          result.push({
            coin: asset.name,
            dex: dex || "main",
            collateral,
            asset,
            tiers: buildTiers(raw),
            markPrice: Number.isFinite(mark) && mark > 0 ? mark : null,
            isolatedOnly:
              asset.onlyIsolated === true ||
              asset.marginMode === "noCross" ||
              asset.marginMode === "strictIsolated",
            strictIsolated: asset.marginMode === "strictIsolated",
          });
        });
        return result;
      }),
    );
    batches.push(...group);
  }
  return batches.flat();
}

async function loadMarket(client: RestClient, input: string): Promise<Market> {
  const resolved = await client.resolveAsset(input);
  if (resolved.kind !== "perp" && resolved.kind !== "hip3")
    throw new Error(input + " is not a perpetual market.");
  const dex =
    resolved.kind === "hip3" ? resolved.canonicalName.split(":")[0] : "main";
  const markets = await loadMarkets(client, dex);
  const market = markets.find((m) => m.coin === resolved.canonicalName);
  if (!market) throw new Error("Market is not available: " + input);
  return market;
}

function marketRow(m: Market): Row {
  return {
    coin: m.coin,
    dex: m.dex,
    collateral: m.collateral,
    maxLeverage: m.asset.maxLeverage,
    marginMode: m.strictIsolated
      ? "strict isolated"
      : m.isolatedOnly
        ? "isolated only"
        : "cross or isolated",
    marginTableId: m.asset.marginTableId,
    tiers: m.tiers.length,
    markPrice: m.markPrice,
  };
}

function filterMarkets(markets: Market[], coins?: string): Market[] {
  const wanted = (coins ?? "")
    .split(",")
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
  if (!wanted.length) return markets;
  return markets.filter((m) => wanted.includes(m.coin.toLowerCase()));
}

function wallet(value: string | undefined): string {
  const address = value ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address))
    throw new Error(
      "Set --wallet or HYPERLIQUID_ACCOUNT_ADDRESS to a public wallet address.",
    );
  return address;
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      coin: { type: "string" },
      dex: { type: "string" },
      wallet: { type: "string" },
      size: { type: "string" },
      notional: { type: "string" },
      leverage: { type: "string" },
      margin: { type: "string" },
      amount: { type: "string" },
      minLeverage: { type: "string" },
      before: { type: "string" },
      samples: { type: "string" },
      every: { type: "string" },
      threshold: { type: "string" },
      port: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      testnet: { type: "boolean" },
      execute: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  const usage =
    "Usage: node hyperliquid-margin-api.mts <markets|tiers|calculate|compare|account|availability|watch|serve|set-leverage|adjust-margin> [options]";
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const testnet = v.testnet ?? false;
  const client = new RestClient({ testnet }, { timeout: 15_000 });
  const format =
    v.format ??
    (v.out
      ? extname(v.out) === ".csv"
        ? "csv"
        : extname(v.out) === ".jsonl"
          ? "jsonl"
          : "json"
      : "table");
  render([], format);
  const changes = command === "set-leverage" || command === "adjust-margin";
  if (v.execute && !changes)
    throw new Error(
      "--execute is only valid for set-leverage or adjust-margin.",
    );
  let rows: Row[] = [];

  const account = async (): Promise<Row[]> => {
    const user = wallet(v.wallet);
    const markets = await loadMarkets(client, v.dex ?? "all");
    const dexes = [...new Set(markets.map((m) => m.dex))];
    const threshold = positive(v.threshold, "threshold", 10);
    const result: Row[] = [];
    for (let start = 0; start < dexes.length; start += 3) {
      const group = await Promise.all(
        dexes.slice(start, start + 3).map(async (dex) => {
          const state = await client.getPerpAccountSummary({
            user,
            ...(dex === "main" ? {} : { dex }),
          });
          const local = markets.filter((m) => m.dex === dex);
          const collateral = local[0]?.collateral ?? "";
          const out: Row[] = [];
          const accountValue = Number(state.marginSummary.accountValue);
          if (
            state.assetPositions.length === 0 &&
            accountValue === 0 &&
            dex !== "main"
          )
            return out;
          const crossMaintenance = Number(state.crossMaintenanceMarginUsed);
          const crossValue = Number(state.crossMarginSummary.accountValue);
          out.push({
            type: "account",
            dex,
            collateral,
            coin: null,
            side: null,
            marginMode: null,
            leverage: null,
            notional: round(Number(state.marginSummary.totalNtlPos)),
            marginUsed: round(Number(state.marginSummary.totalMarginUsed)),
            maintenanceMargin: round(crossMaintenance),
            accountValue: round(accountValue),
            withdrawable: round(Number(state.withdrawable)),
            crossMaintenanceRatioPercent:
              crossValue > 0
                ? round((crossMaintenance / crossValue) * 100)
                : null,
            liquidationPrice: null,
            liquidationDistancePercent: null,
            alert: false,
          });
          for (const { position } of state.assetPositions) {
            const m = local.find((x) => x.coin === position.coin);
            const notional = Math.abs(Number(position.positionValue));
            const liquidation =
              position.liquidationPx === null
                ? null
                : Number(position.liquidationPx);
            const distance =
              liquidation !== null && m?.markPrice
                ? (Math.abs(m.markPrice - liquidation) / m.markPrice) * 100
                : null;
            out.push({
              type: "position",
              dex,
              collateral,
              coin: position.coin,
              side: Number(position.szi) < 0 ? "short" : "long",
              marginMode: position.leverage.type,
              leverage: position.leverage.value,
              notional: round(notional),
              marginUsed: round(Number(position.marginUsed)),
              maintenanceMargin: m ? round(maintenance(m, notional)) : null,
              accountValue: null,
              withdrawable: null,
              crossMaintenanceRatioPercent: null,
              liquidationPrice: liquidation,
              liquidationDistancePercent:
                distance === null ? null : round(distance),
              alert: distance !== null && distance <= threshold,
            });
          }
          return out;
        }),
      );
      result.push(...group.flat());
    }
    return result;
  };

  if (command === "markets") {
    let markets = filterMarkets(await loadMarkets(client, v.dex), v.coin);
    if (v.minLeverage !== undefined) {
      const min = positive(v.minLeverage, "minLeverage");
      markets = markets.filter((m) => m.asset.maxLeverage >= min);
    }
    if (v.margin !== undefined) {
      if (v.margin !== "cross" && v.margin !== "isolated")
        throw new Error("--margin must be cross or isolated.");
      if (v.margin === "cross")
        markets = markets.filter((m) => !m.isolatedOnly);
      else markets = markets.filter((m) => m.isolatedOnly);
    }
    rows = markets.map(marketRow);
  } else if (command === "tiers") {
    const m = await loadMarket(client, need(v.coin, "coin"));
    rows = m.tiers.map((t, i) => ({
      coin: m.coin,
      collateral: m.collateral,
      tier: i + 1,
      fromNotional: t.lowerBound,
      toNotional: t.upperBound,
      maxLeverage: t.maxLeverage,
      initialMarginPercentAtMaxLeverage: round(100 / t.maxLeverage),
      maintenanceMarginPercent: round(t.maintenanceRate * 100),
      maintenanceDeduction: round(t.maintenanceDeduction),
    }));
  } else if (command === "calculate") {
    const m = await loadMarket(client, need(v.coin, "coin"));
    if ((v.size === undefined) === (v.notional === undefined))
      throw new Error("Set exactly one of --size or --notional.");
    if (m.markPrice === null) throw new Error("No mark price for " + m.coin);
    const notional =
      v.notional !== undefined
        ? positive(v.notional, "notional")
        : positive(v.size, "size") * m.markPrice;
    const tier = tierFor(m, notional);
    const max = Math.min(tier.maxLeverage, m.asset.maxLeverage);
    let leverages: number[];
    if (v.leverage !== undefined) {
      const leverage = integer(v.leverage, "leverage", undefined, 1);
      if (leverage > max)
        throw new Error(
          "Maximum leverage for this " + m.coin + " position is " + max + ".",
        );
      leverages = [leverage];
    } else {
      leverages = [...new Set([1, 2, 3, 5, 10, 20, 40, max])]
        .filter((l) => l <= max)
        .sort((a, b) => a - b);
    }
    const maint = maintenance(m, notional);
    rows = leverages.map((leverage) => {
      const initial = notional / leverage;
      return {
        coin: m.coin,
        collateral: m.collateral,
        markPrice: m.markPrice,
        size: round(notional / (m.markPrice ?? 1)),
        notional: round(notional),
        leverage,
        maxLeverageForTier: max,
        initialMargin: round(initial),
        maintenanceMargin: round(maint),
        initialMarginAboveMaintenance: round(initial - maint),
      };
    });
  } else if (command === "compare") {
    const saved: unknown = JSON.parse(
      await readFile(need(v.before, "before"), "utf8"),
    );
    if (!Array.isArray(saved))
      throw new Error("Use a JSON snapshot created by the markets command.");
    const previous = new Map<string, Map<string, unknown>>();
    for (const item of saved) {
      if (typeof item !== "object" || item === null)
        throw new Error("Invalid markets snapshot.");
      const entry = new Map<string, unknown>(Object.entries(item));
      const coin = entry.get("coin");
      if (typeof coin !== "string")
        throw new Error("Invalid markets snapshot.");
      previous.set(coin, entry);
    }
    const current = filterMarkets(await loadMarkets(client, v.dex), v.coin).map(
      marketRow,
    );
    for (const row of current) {
      const coin = String(row.coin);
      const before = previous.get(coin);
      previous.delete(coin);
      if (!before) {
        rows.push({
          coin,
          field: "market",
          previous: null,
          current: "added",
        });
        continue;
      }
      for (const field of [
        "collateral",
        "maxLeverage",
        "marginMode",
        "marginTableId",
        "tiers",
      ]) {
        const oldValue = before.get(field);
        const newValue = row[field] ?? null;
        if (oldValue !== newValue)
          rows.push({
            coin,
            field,
            previous:
              typeof oldValue === "string" ||
              typeof oldValue === "number" ||
              typeof oldValue === "boolean"
                ? oldValue
                : null,
            current: newValue,
          });
      }
    }
    for (const coin of previous.keys())
      rows.push({
        coin,
        field: "market",
        previous: "listed",
        current: "removed",
      });
  } else if (command === "account") {
    rows = await account();
  } else if (command === "availability") {
    const user = wallet(v.wallet);
    const coins = (v.coin ?? "BTC")
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    const abstraction = await client.getUserAbstraction({ user });
    for (const input of coins) {
      const resolved = await client.resolveAsset(input);
      if (resolved.kind !== "perp" && resolved.kind !== "hip3")
        throw new Error(input + " is not a perpetual market.");
      const data = await client.getActiveAssetData({
        user,
        coin: resolved.canonicalName,
      });
      rows.push({
        coin: resolved.canonicalName,
        accountAbstraction: abstraction,
        marginMode: data.leverage.type,
        leverage: data.leverage.value,
        markPrice: Number(data.markPx),
        availableToBuy: Number(data.availableToTrade[0]),
        availableToSell: Number(data.availableToTrade[1]),
        maxBuySize: Number(data.maxTradeSzs[0]),
        maxSellSize: Number(data.maxTradeSzs[1]),
      });
    }
  } else if (command === "watch") {
    const samples = integer(v.samples, "samples", 10, 1);
    const every = integer(v.every, "every", 15, 5);
    if (format !== "jsonl" && format !== "table")
      throw new Error("watch supports table or jsonl output.");
    if (v.out) await mkdir(dirname(v.out), { recursive: true });
    for (let i = 0; i < samples; i++) {
      const time = new Date().toISOString();
      const snapshot = (await account()).map((r) => ({ time, ...r }));
      const text = render(snapshot, format);
      if (v.out) await appendFile(v.out, text);
      else process.stdout.write(text);
      if (i + 1 < samples) await sleep(every * 1000);
    }
    return;
  } else if (command === "serve") {
    const port = integer(v.port, "port", 3000, 1);
    if (port > 65535) throw new Error("Invalid port.");
    let cache: { time: number; data: Promise<Market[]> } | undefined;
    const getMarkets = async (): Promise<Market[]> => {
      if (!cache || Date.now() - cache.time > 30000)
        cache = { time: Date.now(), data: loadMarkets(client, v.dex) };
      try {
        return await cache.data;
      } catch (e) {
        cache = undefined;
        throw e;
      }
    };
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
        let data: Row[];
        if (url.pathname === "/api/markets") {
          data = filterMarkets(
            await getMarkets(),
            url.searchParams.get("coin") ?? undefined,
          ).map(marketRow);
        } else {
          res.writeHead(404).end("Not found");
          return;
        }
        const csv = url.searchParams.get("format") === "csv";
        res
          .writeHead(200, {
            "content-type": csv
              ? "text/csv; charset=utf-8"
              : "application/json",
            "cache-control": "no-store",
          })
          .end(render(data, csv ? "csv" : "json"));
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
  } else if (changes) {
    const user = wallet(v.wallet);
    const m = await loadMarket(client, need(v.coin, "coin"));
    const state = await client.getPerpAccountSummary({
      user,
      ...(m.dex === "main" ? {} : { dex: m.dex }),
    });
    const position: PerpPosition | undefined = state.assetPositions.find(
      (p) => p.position.coin === m.coin,
    )?.position;
    let leverageRequest: UpdateLeverageRequest | undefined;
    let marginRequest: UpdateIsolatedMarginRequest | undefined;
    let requestedValue: string | number;

    if (command === "set-leverage") {
      const leverage = integer(
        need(v.leverage, "leverage"),
        "leverage",
        undefined,
        1,
      );
      const mode = need(v.margin, "margin");
      if (mode !== "cross" && mode !== "isolated")
        throw new Error("--margin must be cross or isolated.");
      if (mode === "cross" && m.isolatedOnly)
        throw new Error(m.coin + " only supports isolated margin.");
      const notional = position
        ? Math.abs(Number(position.positionValue))
        : v.notional !== undefined
          ? positive(v.notional, "notional")
          : 0;
      const max = Math.min(
        m.asset.maxLeverage,
        tierFor(m, notional).maxLeverage,
      );
      if (leverage > max)
        throw new Error("Maximum leverage for " + m.coin + " is " + max + ".");
      leverageRequest = {
        asset: m.coin,
        isCross: mode === "cross",
        leverage,
      };
      requestedValue = leverage;
    } else {
      if (!position || Number(position.szi) === 0)
        throw new Error("No open position in " + m.coin + ".");
      if (position.leverage.type !== "isolated")
        throw new Error(m.coin + " is not an isolated position.");
      const raw = need(v.amount, "amount");
      if (!/^-?\d+(\.\d{1,6})?$/.test(raw))
        throw new Error(
          "--amount must be a decimal with at most 6 decimal places. Use a negative value to remove margin.",
        );
      const amount = Number(raw);
      const ntli = Math.round(amount * 1_000_000);
      if (ntli === 0 || !Number.isSafeInteger(ntli))
        throw new Error("--amount is out of range.");
      if (amount < 0 && m.strictIsolated)
        throw new Error(
          m.coin + " uses strict isolated margin; margin cannot be removed.",
        );
      marginRequest = {
        asset: m.coin,
        isBuy: Number(position.szi) > 0,
        ntli,
      };
      requestedValue = amount;
    }

    let status = "preview";
    if (v.execute) {
      const role = await client.getUserRole({ user });
      if (role.role === "vault" || role.role === "subAccount")
        throw new Error("This program changes margin only for a main account.");
      const privateKey = process.env.HYPERLIQUID_API_WALLET_KEY;
      if (!privateKey) throw new Error("Set HYPERLIQUID_API_WALLET_KEY.");
      const signer = new RestClient(
        { testnet, accountAddress: user, privateKey },
        { timeout: 15_000 },
      );
      if (
        (await signer.getAccountAddress()).toLowerCase() !== user.toLowerCase()
      )
        throw new Error(
          "The signing wallet does not belong to the requested account.",
        );
      const result = leverageRequest
        ? await signer.updateLeverage(leverageRequest)
        : marginRequest
          ? await signer.updateIsolatedMargin(marginRequest)
          : undefined;
      if (!result) throw new Error("No margin change was prepared.");
      if (result.status !== "ok")
        throw new Error("Margin change failed: " + JSON.stringify(result));
      status = "submitted";
    }
    rows.push({
      status,
      network: testnet ? "testnet" : "mainnet",
      wallet: user,
      coin: m.coin,
      action: command,
      currentMarginMode: position?.leverage.type ?? null,
      currentLeverage: position?.leverage.value ?? null,
      requestedMarginMode: leverageRequest
        ? leverageRequest.isCross
          ? "cross"
          : "isolated"
        : "isolated",
      requestedValue,
      currentPositionMargin: position ? Number(position.marginUsed) : null,
    });
  } else {
    throw new Error(usage);
  }

  const text = render(rows, format);
  if (v.out) {
    await mkdir(dirname(v.out), { recursive: true });
    await writeFile(v.out, text);
  } else process.stdout.write(text);
}

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hyperliquid margin and leverage</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Hyperliquid margin and leverage</h1><p><input id="q" aria-label="Filter markets" placeholder="Filter markets"></p><p><a href="/api/markets?format=csv">Download markets as CSV</a></p><main><table><thead></thead><tbody></tbody></table></main><pre id="errors"></pre><script>let rows=[];function draw(){const q=document.getElementById("q").value.toLowerCase();const shown=rows.filter(r=>String(r.coin).toLowerCase().includes(q));const cols=rows.length?Object.keys(rows[0]):[];for(const [target,items,tag] of [[document.querySelector("thead"),[cols],"th"],[document.querySelector("tbody"),shown.map(r=>cols.map(k=>r[k])),"td"]]){target.replaceChildren();for(const item of items){const tr=document.createElement("tr");for(const value of item){const cell=document.createElement(tag);cell.textContent=value??"";tr.append(cell)}target.append(tr)}}}async function load(){try{const r=await fetch("/api/markets");if(!r.ok)throw new Error(await r.text());rows=await r.json();document.getElementById("errors").textContent="";draw()}catch(e){document.getElementById("errors").textContent=String(e)}}document.getElementById("q").addEventListener("input",draw);load();setInterval(load,30000);</script></html>';

if (
  /^hyperliquid-margin-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
