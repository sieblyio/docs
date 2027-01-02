import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  CoinMClient,
  MainClient,
  USDMClient,
  type DailyAccountSnapshotParams,
  type IsolatedMarginAccountAsset,
  type MarginBalance,
  type RestClientOptions,
  type SymbolPrice,
} from "binance";

export const WALLETS = [
  "spot",
  "funding",
  "cross-margin",
  "isolated-margin",
  "usdm",
  "coinm",
] as const;
export type Wallet = (typeof WALLETS)[number];

export interface Holding {
  wallet: Wallet;
  market: string;
  asset: string;
  available: number;
  locked: number;
  liabilities: number;
  unrealisedPnl: number;
  net: number;
}

export interface ValuedHolding extends Holding {
  price: number | null;
  value: number | null;
  allocationPercent: number | null;
}

export interface WalletFailure {
  wallet: Wallet;
  error: string;
}

export interface Snapshot {
  version: 1;
  environment: "production" | "demo";
  capturedAt: string;
  quote: string;
  wallets: Wallet[];
  failures: WalletFailure[];
  pricedTotal: number;
  unpricedAssets: string[];
  holdings: ValuedHolding[];
}

export interface Clients {
  main: Pick<
    MainClient,
    | "getAccountInformation"
    | "getFundingAsset"
    | "queryCrossMarginAccountDetails"
    | "getIsolatedMarginAccountInfo"
    | "getSymbolPriceTicker"
    | "getWalletBalances"
    | "getDailyAccountSnapshot"
  >;
  usdm: Pick<USDMClient, "getAccountInformationV3">;
  coinm: Pick<CoinMClient, "getAccountInformation">;
  publicMain: Pick<MainClient, "getSymbolPriceTicker">;
}

function num(value: string | number | undefined, field: string): number {
  const n = value === undefined || value === "" ? NaN : Number(value);
  if (!Number.isFinite(n))
    throw new Error(`Binance returned an invalid ${field}.`);
  return n;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const e = error as Record<string, unknown>;
    if (typeof e.msg === "string" || typeof e.message === "string") {
      const code = e.code === undefined ? "" : ` (${String(e.code)})`;
      return `${String(e.msg ?? e.message)}${code}`;
    }
  }
  return String(error);
}

function basic(
  wallet: Wallet,
  asset: string,
  available: number,
  locked: number,
): Holding {
  return {
    wallet,
    market: "",
    asset,
    available,
    locked,
    liabilities: 0,
    unrealisedPnl: 0,
    net: available + locked,
  };
}

function marginHolding(
  wallet: "cross-margin" | "isolated-margin",
  market: string,
  b: Pick<
    MarginBalance | IsolatedMarginAccountAsset,
    "asset" | "free" | "locked" | "borrowed" | "interest" | "netAsset"
  >,
): Holding {
  return {
    wallet,
    market,
    asset: b.asset,
    available: num(b.free, "free balance"),
    locked: num(b.locked, "locked balance"),
    liabilities:
      num(b.borrowed, "borrowed amount") + num(b.interest, "interest"),
    unrealisedPnl: 0,
    net: num(b.netAsset, "net margin asset"),
  };
}

export async function readWallet(
  c: Clients,
  wallet: Wallet,
): Promise<Holding[]> {
  const rows: Holding[] = [];
  switch (wallet) {
    case "spot": {
      const account = await c.main.getAccountInformation({
        omitZeroBalances: true,
      });
      for (const b of account.balances) {
        rows.push(
          basic(
            wallet,
            b.asset,
            num(b.free, "free balance"),
            num(b.locked, "locked balance"),
          ),
        );
      }
      break;
    }
    case "funding": {
      for (const b of await c.main.getFundingAsset({})) {
        rows.push(
          basic(
            wallet,
            b.asset,
            num(b.free, "free balance"),
            num(b.locked, "locked balance") +
              num(b.freeze, "frozen balance") +
              num(b.withdrawing, "withdrawing balance"),
          ),
        );
      }
      break;
    }
    case "cross-margin": {
      const account = await c.main.queryCrossMarginAccountDetails();
      for (const b of account.userAssets ?? []) {
        rows.push(marginHolding(wallet, "", b));
      }
      break;
    }
    case "isolated-margin": {
      const account = await c.main.getIsolatedMarginAccountInfo();
      for (const pair of account.assets) {
        rows.push(marginHolding(wallet, pair.symbol, pair.baseAsset));
        rows.push(marginHolding(wallet, pair.symbol, pair.quoteAsset));
      }
      break;
    }
    case "usdm":
    case "coinm": {
      const account =
        wallet === "usdm"
          ? await c.usdm.getAccountInformationV3()
          : await c.coinm.getAccountInformation();
      for (const b of account.assets) {
        rows.push({
          wallet,
          market: "",
          asset: b.asset,
          available: num(b.availableBalance, "available futures balance"),
          locked: 0,
          liabilities: 0,
          unrealisedPnl: num(b.unrealizedProfit, "unrealised PnL"),
          net: num(b.marginBalance, "futures margin balance"),
        });
      }
      break;
    }
  }
  return rows.filter(
    (r) =>
      r.available !== 0 ||
      r.locked !== 0 ||
      r.liabilities !== 0 ||
      r.unrealisedPnl !== 0 ||
      r.net !== 0,
  );
}

export async function readPrices(
  client: Pick<MainClient, "getSymbolPriceTicker">,
): Promise<Map<string, number>> {
  const result = await client.getSymbolPriceTicker();
  const list: SymbolPrice[] = Array.isArray(result) ? result : [result];
  const prices = new Map<string, number>();
  for (const p of list) {
    const price = Number(p.price);
    if (Number.isFinite(price) && price > 0) prices.set(p.symbol, price);
  }
  return prices;
}

function direct(
  prices: Map<string, number>,
  from: string,
  to: string,
): number | null {
  if (from === to) return 1;
  const forward = prices.get(from + to);
  if (forward !== undefined) return forward;
  const reverse = prices.get(to + from);
  return reverse === undefined ? null : 1 / reverse;
}

export function findPrice(
  prices: Map<string, number>,
  asset: string,
  quote: string,
): number | null {
  const immediate = direct(prices, asset, quote);
  if (immediate !== null) return immediate;
  for (const bridge of ["USDT", "USDC", "BTC", "ETH", "BNB"]) {
    if (bridge === asset || bridge === quote) continue;
    const first = direct(prices, asset, bridge);
    const second = direct(prices, bridge, quote);
    if (first !== null && second !== null) return first * second;
  }
  return null;
}

export async function readSnapshot(
  c: Clients,
  options: {
    wallets: Wallet[];
    quote: string;
    environment: Snapshot["environment"];
    allowPartial?: boolean;
  },
): Promise<Snapshot> {
  const failures: WalletFailure[] = [];
  const holdings: Holding[] = [];
  // Read wallets sequentially to avoid a burst of signed requests.
  for (const wallet of options.wallets) {
    try {
      holdings.push(...(await readWallet(c, wallet)));
    } catch (error) {
      const message = errorMessage(error);
      if (!options.allowPartial) throw new Error(`${wallet}: ${message}`);
      failures.push({ wallet, error: message });
    }
  }
  if (failures.length === options.wallets.length) {
    throw new Error(
      `No wallet could be read. ${failures.map((f) => `${f.wallet}: ${f.error}`).join("; ")}`,
    );
  }
  const prices = await readPrices(c.publicMain);
  const unpriced = new Set<string>();
  const valued: ValuedHolding[] = holdings.map((h) => {
    const price = findPrice(prices, h.asset, options.quote);
    if (price === null) unpriced.add(h.asset);
    return {
      ...h,
      price,
      value: price === null ? null : h.net * price,
      allocationPercent: null,
    };
  });
  // Net values can be negative in margin or futures accounts.
  const pricedTotal = valued.reduce((sum, h) => sum + (h.value ?? 0), 0);
  const positiveTotal = valued.reduce(
    (sum, h) => sum + (h.value !== null && h.value > 0 ? h.value : 0),
    0,
  );
  for (const h of valued) {
    if (h.value !== null && positiveTotal > 0) {
      h.allocationPercent = (h.value / positiveTotal) * 100;
    }
  }
  valued.sort((a, b) => {
    if (a.value === null)
      return b.value === null ? a.asset.localeCompare(b.asset) : 1;
    if (b.value === null) return -1;
    return Math.abs(b.value) - Math.abs(a.value);
  });
  return {
    version: 1,
    environment: options.environment,
    capturedAt: new Date().toISOString(),
    quote: options.quote,
    wallets: options.wallets,
    failures,
    pricedTotal,
    unpricedAssets: [...unpriced].sort(),
    holdings: valued,
  };
}

export interface Change {
  wallet: Wallet;
  market: string;
  asset: string;
  beforeQuantity: number;
  afterQuantity: number;
  quantityChange: number;
  beforeValue: number | null;
  afterValue: number | null;
  valueChange: number | null;
}

function holdingKey(h: Pick<Holding, "wallet" | "market" | "asset">): string {
  return JSON.stringify([h.wallet, h.market, h.asset]);
}

export function compareSnapshots(
  before: Snapshot,
  after: Snapshot,
  asset?: string,
): Change[] {
  if (before.environment !== after.environment) {
    throw new Error("Cannot compare demo and production snapshots.");
  }
  if (before.quote !== after.quote) {
    throw new Error("Both snapshots must use the same quote asset.");
  }
  if (before.failures.length || after.failures.length) {
    throw new Error(
      "Cannot compare partial snapshots. Read every selected wallet first.",
    );
  }
  const left = [...before.wallets].sort().join(",");
  const right = [...after.wallets].sort().join(",");
  if (left !== right)
    throw new Error("Both snapshots must contain the same wallets.");

  const a = new Map(before.holdings.map((h) => [holdingKey(h), h]));
  const b = new Map(after.holdings.map((h) => [holdingKey(h), h]));
  const changes: Change[] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const old = a.get(key);
    const current = b.get(key);
    const h = current ?? old;
    if (!h || (asset && h.asset !== asset)) continue;
    const beforeQuantity = old?.net ?? 0;
    const afterQuantity = current?.net ?? 0;
    const beforeValue = old ? old.value : 0;
    const afterValue = current ? current.value : 0;
    const quantityChange = afterQuantity - beforeQuantity;
    const valueChange =
      beforeValue === null || afterValue === null
        ? null
        : afterValue - beforeValue;
    if (quantityChange === 0 && beforeValue === afterValue) continue;
    changes.push({
      wallet: h.wallet,
      market: h.market,
      asset: h.asset,
      beforeQuantity,
      afterQuantity,
      quantityChange,
      beforeValue,
      afterValue,
      valueChange,
    });
  }
  return changes;
}

type Row = Record<string, string | number | boolean | null>;

export function toCsv(rows: Row[]): string {
  const first = rows[0];
  if (!first) return "";
  const keys = Object.keys(first);
  const cell = (v: Row[string] | undefined): string => {
    if (v === null || v === undefined) return "";
    let s = String(v);
    // Prevent text exported from the API being interpreted as a spreadsheet formula.
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.split('"').join('""') + '"' : s;
  };
  return (
    [
      keys.map(cell).join(","),
      ...rows.map((r) => keys.map((k) => cell(r[k])).join(",")),
    ].join("\n") + "\n"
  );
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseWallet(value: string): Wallet {
  const w = WALLETS.find((item) => item === value);
  if (!w)
    throw new Error(
      `Unknown wallet ${value}. Choose from ${WALLETS.join(", ")}.`,
    );
  return w;
}

function parseWallets(value: string): Wallet[] {
  if (value === "all") return [...WALLETS];
  return [...new Set(value.split(",").map((v) => parseWallet(v.trim())))];
}

function parseAsset(value: string): string {
  const asset = value.trim().toUpperCase();
  if (!/^[\p{L}\p{N}]{1,30}$/u.test(asset))
    throw new Error(`Invalid asset: ${value}`);
  return asset;
}

export function loadSnapshot(path: string): Snapshot {
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (
    !isObject(data) ||
    data.version !== 1 ||
    (data.environment !== "production" && data.environment !== "demo") ||
    typeof data.quote !== "string" ||
    !Array.isArray(data.wallets) ||
    !Array.isArray(data.failures) ||
    !Array.isArray(data.holdings)
  ) {
    throw new Error(`${path} is not a complete JSON balance snapshot.`);
  }
  for (const w of data.wallets) parseWallet(String(w));
  for (const h of data.holdings) {
    if (
      !isObject(h) ||
      typeof h.wallet !== "string" ||
      typeof h.market !== "string" ||
      typeof h.asset !== "string" ||
      typeof h.net !== "number" ||
      !Number.isFinite(h.net) ||
      !(
        h.value === null ||
        (typeof h.value === "number" && Number.isFinite(h.value))
      )
    ) {
      throw new Error(`${path} contains an invalid holding.`);
    }
    parseWallet(h.wallet);
  }
  return data as unknown as Snapshot;
}

function createClients(demo: boolean): Clients {
  const key = process.env.BINANCE_API_KEY;
  const secret = process.env.BINANCE_API_SECRET;
  if (!key || !secret) {
    throw new Error(
      "Set BINANCE_API_KEY and BINANCE_API_SECRET for private account commands.",
    );
  }
  const options: RestClientOptions = {
    api_key: key,
    api_secret: secret,
    ...(demo ? { demoTrading: true } : {}),
  };
  return {
    main: new MainClient(options),
    usdm: new USDMClient(options),
    coinm: new CoinMClient(options),
    publicMain: new MainClient(demo ? { demoTrading: true } : {}),
  };
}

function finiteOption(value: string, name: string): number {
  const n = value.trim() === "" ? NaN : Number(value);
  if (!Number.isFinite(n) || n < 0)
    throw new Error(`--${name} must be a non-negative number.`);
  return n;
}

const HELP = `Usage: node binance-account-balance-api.mts <command> [options]

Commands:
  balances    Read Spot and Funding balances; choose more wallets with --wallets
  summary     Read the wallet valuations reported by Binance
  history     Read Binance daily account snapshots
  compare     Compare two saved JSON snapshots, or a saved snapshot with current balances
  prices      Read public prices without an API key

Options:
  --wallets <list>   spot,funding,cross-margin,isolated-margin,usdm,coinm or all
  --quote <asset>    Valuation asset (default USDT)
  --asset <asset>    Filter balances or changes by asset
  --min-value <n>    Hide holdings whose absolute value is below n; keep unpriced assets
  --allow-partial    Continue if some wallets fail, and list the failures
  --type <type>      Daily snapshot type: SPOT, MARGIN or FUTURES (default SPOT)
  --limit <n>        Number of daily snapshots, from 1 to 30 (default 7)
  --before <file>    Earlier JSON snapshot
  --after <file>     Later JSON snapshot
  --assets <list>    Assets for the public prices command (default BTC,ETH,SOL)
  --format <format>  json, csv or table (default json)
  --out <file>       Save output to a new file; extension .json or .csv selects the format
  --demo             Use Binance Demo Trading for Spot, USD-M Futures or COIN-M Futures
  --help             Show this help
`;

export async function main(args: string[]): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      wallets: { type: "string" },
      quote: { type: "string" },
      asset: { type: "string" },
      "min-value": { type: "string" },
      "allow-partial": { type: "boolean" },
      type: { type: "string" },
      limit: { type: "string" },
      before: { type: "string" },
      after: { type: "string" },
      assets: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      demo: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (v.help || positionals.length === 0) {
    process.stdout.write(HELP);
    return;
  }
  if (positionals.length !== 1)
    throw new Error("Specify one command. Use --help for usage.");
  const command = positionals[0];
  const extension = v.out ? extname(v.out).toLowerCase() : "";
  const format = v.format ?? (extension === ".csv" ? "csv" : "json");
  if (!["json", "csv", "table"].includes(format)) {
    throw new Error("--format must be json, csv or table.");
  }
  const demo = v.demo ?? false;
  const environment = demo ? "demo" : "production";
  const asset = v.asset ? parseAsset(v.asset) : undefined;
  let rows: Row[] = [];
  let data: unknown;

  const savedBefore =
    command === "compare" && v.before ? loadSnapshot(v.before) : undefined;
  const quote = parseAsset(v.quote ?? savedBefore?.quote ?? "USDT");
  const wallets = v.wallets
    ? parseWallets(v.wallets)
    : savedBefore
      ? [...savedBefore.wallets]
      : (["spot", "funding"] as Wallet[]);

  if (demo) {
    if (
      command !== "prices" &&
      command !== "balances" &&
      command !== "compare"
    ) {
      throw new Error("--demo supports prices, balances and compare only.");
    }
    if (command === "balances" || (command === "compare" && !v.after)) {
      if (!v.wallets && !savedBefore) wallets.splice(0, wallets.length, "spot");
      const unsupported = wallets.filter(
        (w) => !["spot", "usdm", "coinm"].includes(w),
      );
      if (unsupported.length) {
        throw new Error(
          `Demo mode in this program supports spot, usdm and coinm, not ${unsupported.join(", ")}.`,
        );
      }
    }
  }

  if (command === "prices") {
    const prices = await readPrices(
      new MainClient(demo ? { demoTrading: true } : {}),
    );
    rows = (v.assets ?? "BTC,ETH,SOL").split(",").map((item) => {
      const name = parseAsset(item);
      return { asset: name, quote, price: findPrice(prices, name, quote) };
    });
    data = rows;
  } else if (command === "balances") {
    const minValue =
      v["min-value"] === undefined
        ? 0
        : finiteOption(v["min-value"], "min-value");
    const snapshot = await readSnapshot(createClients(demo), {
      wallets,
      quote,
      environment,
      allowPartial: v["allow-partial"] ?? false,
    });
    const filtered: ValuedHolding[] = snapshot.holdings.filter(
      (h) =>
        (!asset || h.asset === asset) &&
        (h.value === null || Math.abs(h.value) >= minValue),
    );
    rows = filtered.map((h) => ({ ...h }));
    if (v.out && format === "json" && (asset || minValue > 0)) {
      throw new Error(
        "Save unfiltered JSON snapshots without --asset or --min-value so they can be compared later.",
      );
    }
    data = { ...snapshot, holdings: filtered };
    for (const f of snapshot.failures) {
      process.stderr.write(`Could not read ${f.wallet}: ${f.error}\n`);
    }
    process.stderr.write(
      `Total value of priced assets across selected wallets: ${snapshot.pricedTotal.toFixed(8)} ${quote}\n`,
    );
    if (snapshot.unpricedAssets.length) {
      process.stderr.write(
        `No price found for: ${snapshot.unpricedAssets.join(", ")}\n`,
      );
    }
    if (snapshot.failures.length) process.exitCode = 2;
  } else if (command === "compare") {
    if (!savedBefore)
      throw new Error("Specify --before with a saved JSON snapshot.");
    const after =
      v.after !== undefined
        ? loadSnapshot(v.after)
        : await readSnapshot(createClients(demo), {
            wallets,
            quote,
            environment,
            allowPartial: v["allow-partial"] ?? false,
          });
    rows = compareSnapshots(savedBefore, after, asset).map((c) => ({ ...c }));
    data = rows;
  } else if (command === "summary") {
    const c = createClients(false);
    const summary = await c.main.getWalletBalances(
      v.quote ? { quoteAsset: quote } : {},
    );
    rows = summary.map((w) => ({
      wallet: String(w.walletName),
      active: w.activate,
      value: num(w.balance, "wallet valuation"),
      quote: v.quote ? quote : "BTC",
    }));
    data = rows;
  } else if (command === "history") {
    const type = (v.type ?? "SPOT").toUpperCase();
    if (type !== "SPOT" && type !== "MARGIN" && type !== "FUTURES") {
      throw new Error("--type must be SPOT, MARGIN or FUTURES.");
    }
    const limit = v.limit === undefined ? 7 : finiteOption(v.limit, "limit");
    if (!Number.isInteger(limit) || limit < 1 || limit > 30) {
      throw new Error("--limit must be an integer from 1 to 30.");
    }
    const params: DailyAccountSnapshotParams = { type, limit };
    const history =
      await createClients(false).main.getDailyAccountSnapshot(params);
    if (Number(history.code) !== 200) {
      throw new Error(`Binance daily snapshot request failed: ${history.msg}`);
    }
    rows = [...history.snapshotVos]
      .sort((a, b) => a.updateTime - b.updateTime)
      .flatMap((s): Row[] => {
        const time = new Date(s.updateTime).toISOString();
        if ("assets" in s.data) {
          return s.data.assets
            .filter((a) => !asset || a.asset === asset)
            .map((a) => ({
              time,
              type: s.type,
              asset: a.asset,
              walletBalance: num(
                a.walletBalance,
                "historical futures wallet balance",
              ),
              marginBalance: num(
                a.marginBalance,
                "historical futures margin balance",
              ),
            }));
        }
        return [
          {
            time,
            type: s.type,
            totalAssetOfBtc:
              "totalAssetOfBtc" in s.data
                ? num(s.data.totalAssetOfBtc, "snapshot value")
                : null,
            totalNetAssetOfBtc:
              "totalNetAssetOfBtc" in s.data
                ? num(s.data.totalNetAssetOfBtc, "net snapshot value")
                : null,
          },
        ];
      });
    data = rows;
  } else {
    throw new Error(`Unknown command: ${command}. Use --help for usage.`);
  }

  if (v.out) {
    mkdirSync(dirname(resolve(v.out)), { recursive: true, mode: 0o700 });
    const output =
      format === "csv"
        ? toCsv(rows)
        : format === "json"
          ? JSON.stringify(data, null, 2) + "\n"
          : null;
    if (output === null)
      throw new Error("Use --format json or csv when saving output.");
    writeFileSync(v.out, output, { encoding: "utf8", mode: 0o600, flag: "wx" });
    process.stderr.write(`Saved ${v.out}\n`);
  } else if (format === "table") {
    const display = rows.map((r) =>
      Object.fromEntries(
        Object.entries(r).map(([k, value]) => [
          k,
          typeof value === "number" ? Number(value.toFixed(8)) : value,
        ]),
      ),
    );
    console.table(display);
  } else if (format === "csv") {
    process.stdout.write(toCsv(rows));
  } else {
    process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`Error: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  });
}
