import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  MainClient,
  type GetFlexibleRewardsHistoryParams,
  type SimpleEarnFlexibleProduct,
  type SimpleEarnLockedProduct,
} from "binance";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    type: { type: "string" },
    asset: { type: "string" },
    available: { type: "boolean" },
    sort: { type: "string" },
    product: { type: "string" },
    days: { type: "string" },
    limit: { type: "string" },
    pages: { type: "string" },
    out: { type: "string" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

const help = `Usage: node binance-earn-api.mts <command> [options]

Commands:
  products    List flexible and locked Binance Simple Earn products
  account     Read the Simple Earn account and open positions
  rewards     Download flexible and locked reward history
  rates       Download historical APRs for --product
  staking     Read ETH and SOL staking holdings

Options:
  --type flexible|locked|all   Product or position type (default all)
  --asset USDT                 Filter by asset
  --available                  Show only products available for subscription
  --sort apr|asset|duration    Sort products (default apr)
  --product ID                 Flexible product ID for rates
  --days 30                    History in days, from 1 to 30
  --limit 50                   Maximum displayed rows
  --pages 20                   Maximum pages per collection
  --out file.json|file.csv     Save results
  --json                       Print JSON
  --help                       Show this help
`;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

function integer(
  name: string,
  value: string | undefined,
  fallback: number,
  max: number,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new Error("--" + name + " must be an integer from 1 to " + max + ".");
  }
  return n;
}

function number(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function percent(value: unknown): number | null {
  const n = number(value);
  return n === null ? null : Number((n * 100).toFixed(6));
}

function iso(value: unknown): string | null {
  const n = number(value);
  if (n === null || n <= 0) return null;
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Binance returned an unexpected record.");
  }
  return value as Record<string, unknown>;
}

function cell(value: unknown): Cell {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  return null;
}

const warnings: string[] = [];
const maxPages = integer("pages", values.pages, 20, 1000);

async function paginate<T>(
  name: string,
  load: (page: {
    current: number;
    size: number;
  }) => Promise<{ rows: T[]; total: number | string }>,
): Promise<T[]> {
  const rows: T[] = [];
  const size = 100;
  for (let current = 1; current <= maxPages; current++) {
    const page = await load({ current, size });
    if (!Array.isArray(page.rows))
      throw new Error("Binance returned no rows for " + name + ".");
    rows.push(...page.rows);
    const total = number(page.total);
    if (
      page.rows.length === 0 ||
      (total !== null ? rows.length >= total : page.rows.length < size)
    ) {
      return rows;
    }
  }
  warnings.push(
    name +
      ": stopped after " +
      maxPages +
      " pages; increase --pages to read more.",
  );
  return rows;
}

function totals(rows: Row[], assetKey: string, amountKey: string): Row[] {
  const sums = new Map<string, number>();
  for (const row of rows) {
    const asset = String(row[assetKey] ?? "unknown");
    const amount = number(row[amountKey]);
    if (amount !== null) sums.set(asset, (sums.get(asset) ?? 0) + amount);
  }
  return [...sums]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([asset, amount]) => ({ asset, amount: Number(amount.toFixed(12)) }));
}

function csv(rows: Row[]): string {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  if (!columns.length) return "";
  const encode = (value: Cell | undefined): string => {
    if (value === undefined || value === null) return "";
    let text = String(value);
    if (typeof value === "string" && /^[=+\-@\t\r]/.test(text))
      text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return (
    [
      columns.map(encode).join(","),
      ...rows.map((row) => columns.map((key) => encode(row[key])).join(",")),
    ].join("\n") + "\n"
  );
}

function flexibleProduct(p: SimpleEarnFlexibleProduct): Row {
  return {
    type: "flexible",
    productId: p.productId,
    asset: p.asset,
    aprPct: percent(p.latestAnnualPercentageRate),
    bonusAprPct: percent(p.airDropPercentageRate),
    tieredAprs: JSON.stringify(
      Object.fromEntries(
        Object.entries(p.tierAnnualPercentageRate ?? {}).map(([tier, rate]) => [
          tier,
          percent(rate),
        ]),
      ),
    ),
    durationDays: null,
    rewardAsset: p.asset,
    minPurchase: number(p.minPurchaseAmount),
    available: p.canPurchase && !p.isSoldOut,
    canRedeem: p.canRedeem,
    status: p.status,
  };
}

function lockedProduct(p: SimpleEarnLockedProduct): Row {
  return {
    type: "locked",
    productId: p.projectId,
    asset: p.detail.asset,
    aprPct: percent(p.detail.apr),
    bonusAprPct: percent(p.detail.extraRewardAPR),
    tieredAprs: null,
    durationDays: number(p.detail.duration),
    rewardAsset: p.detail.rewardAsset,
    minPurchase: number(p.quota.minimum),
    available: !p.detail.isSoldOut && p.detail.status === "PURCHASING",
    canRedeem: null,
    status: p.detail.status,
  };
}

async function main(): Promise<void> {
  const command = positionals[0];
  if (values.help || !command) {
    console.log(help);
    return;
  }
  if (
    positionals.length > 1 ||
    !["products", "account", "rewards", "rates", "staking"].includes(command)
  ) {
    throw new Error("Unknown command. Use --help.");
  }
  const type = values.type ?? "all";
  if (!["flexible", "locked", "all"].includes(type))
    throw new Error("--type must be flexible, locked or all.");
  const sort = values.sort ?? "apr";
  if (!["apr", "asset", "duration"].includes(sort))
    throw new Error("--sort must be apr, asset or duration.");
  const limit = integer("limit", values.limit, 50, 100000);
  const days = integer("days", values.days, 30, 30);
  const asset = values.asset?.trim().toUpperCase();
  const filter = asset ? { asset } : {};
  if (command === "rates" && !values.product)
    throw new Error("Pass --product with a flexible product ID.");
  if (values.out && !/\.(json|csv)$/i.test(values.out))
    throw new Error("--out must end in .json or .csv.");

  const client = new MainClient(
    {
      api_key: required("BINANCE_API_KEY"),
      api_secret: required("BINANCE_API_SECRET"),
    },
    { timeout: 15_000 },
  );

  const endTime = Date.now();
  const startTime = endTime - days * 86_400_000;
  let rows: Row[] = [];
  let summary: Record<string, unknown> = {};

  if (command === "products") {
    if (type !== "locked") {
      const products = await paginate("flexible products", (page) =>
        client.getFlexibleSavingProducts({ ...filter, ...page }),
      );
      rows.push(...products.map(flexibleProduct));
    }
    if (type !== "flexible") {
      const products = await paginate("locked products", (page) =>
        client.getSimpleEarnLockedProductList({ ...filter, ...page }),
      );
      rows.push(...products.map(lockedProduct));
    }
    if (values.available) rows = rows.filter((row) => row.available === true);
    rows.sort((a, b) => {
      if (sort === "asset")
        return String(a.asset).localeCompare(String(b.asset));
      const key = sort === "duration" ? "durationDays" : "aprPct";
      const x = number(a[key]);
      const y = number(b[key]);
      if (x === null) return y === null ? 0 : 1;
      if (y === null) return -1;
      return sort === "duration" ? x - y : y - x;
    });
  } else if (command === "account") {
    const account = await client.getSimpleEarnAccount();
    if (type !== "locked") {
      const positions = await paginate<unknown>("flexible positions", (page) =>
        client.getFlexibleProductPosition({ ...filter, ...page }),
      );
      for (const value of positions) {
        const p = record(value);
        rows.push({
          type: "flexible",
          positionId: null,
          productId: cell(p.productId),
          asset: cell(p.asset),
          amount: number(p.totalAmount),
          aprPct: percent(p.latestAnnualPercentageRate),
          cumulativeRewards: number(
            p.cumulativeTotalRewards ?? p.cumulativeRealTimeRewards,
          ),
          autoRenew:
            typeof p.autoSubscribe === "boolean" ? p.autoSubscribe : null,
          redeemDate: null,
        });
      }
    }
    if (type !== "flexible") {
      const positions = await paginate("locked positions", (page) =>
        client.getLockedProductPosition({ ...filter, ...page }),
      );
      for (const p of positions) {
        rows.push({
          type: "locked",
          positionId: p.positionId,
          productId: p.projectId,
          asset: p.asset,
          amount: number(p.amount),
          aprPct: percent(p.APY),
          cumulativeRewards: null,
          autoRenew: p.isAutoRenew,
          redeemDate: iso(p.redeemDate),
        });
      }
    }
    summary = {
      totalUsdt: number(account.totalAmountInUSDT),
      flexibleUsdt: number(account.totalFlexibleAmountInUSDT),
      lockedUsdt: number(account.totalLockedinUSDT),
      totalsByAsset: totals(rows, "asset", "amount"),
    };
  } else if (command === "rewards") {
    if (type !== "locked") {
      const history: GetFlexibleRewardsHistoryParams = {
        ...filter,
        startTime,
        endTime,
        type: "ALL",
      };
      const rewards = await paginate("flexible rewards", (page) =>
        client.getFlexibleRewardsHistory({ ...history, ...page }),
      );
      for (const r of rewards) {
        rows.push({
          time: iso(r.time),
          type: "flexible",
          productId: r.projectId,
          asset: r.asset,
          amount: number(r.rewards),
          rewardType: r.type,
        });
      }
    }
    if (type !== "flexible") {
      const rewards = await paginate("locked rewards", (page) =>
        client.getLockedRewardsHistory({
          ...filter,
          startTime,
          endTime,
          ...page,
        }),
      );
      for (const r of rewards) {
        rows.push({
          time: iso(r.time),
          type: "locked",
          productId: r.positionId,
          asset: r.asset,
          amount: number(r.amount),
          rewardType: r.type,
        });
      }
    }
    rows.sort((a, b) => String(b.time).localeCompare(String(a.time)));
    summary = {
      start: iso(startTime),
      end: iso(endTime),
      totalsByAsset: totals(rows, "asset", "amount"),
    };
  } else if (command === "rates") {
    const productId = values.product ?? "";
    const rates = await paginate("rate history", (page) =>
      client.getRateHistory({ productId, startTime, endTime, ...page }),
    );
    rows = rates
      .map((r) => ({
        time: iso(r.time),
        productId: r.productId,
        asset: r.asset,
        aprPct: percent(r.annualPercentageRate),
      }))
      .sort((a, b) => String(a.time).localeCompare(String(b.time)));
    const aprs = rows.flatMap((r) =>
      typeof r.aprPct === "number" ? [r.aprPct] : [],
    );
    if (aprs.length) {
      summary = {
        minimumAprPct: Math.min(...aprs),
        maximumAprPct: Math.max(...aprs),
        averageAprPct: Number(
          (aprs.reduce((a, b) => a + b, 0) / aprs.length).toFixed(6),
        ),
      };
    }
  } else if (command === "staking") {
    if (!asset || asset === "ETH") {
      const eth = await client.getEthStakingAccountV2();
      rows.push({
        asset: "ETH",
        amount: number(eth.holdingInETH),
        tokenA: "WBETH",
        tokenAAmount: number(eth.holdings.wbethAmount),
        tokenB: "BETH",
        tokenBAmount: number(eth.holdings.bethAmount),
        rewardsLast30Days: number(eth.thirtyDaysProfitInETH),
      });
    }
    if (!asset || asset === "SOL") {
      const sol = await client.getSolStakingAccount();
      rows.push({
        asset: "SOL",
        amount: number(sol.holdingInSOL),
        tokenA: "BNSOL",
        tokenAAmount: number(sol.bnsolAmount),
        tokenB: null,
        tokenBAmount: null,
        rewardsLast30Days: number(sol.thirtyDaysProfitInSOL),
      });
    }
    if (asset && asset !== "ETH" && asset !== "SOL")
      throw new Error("Staking supports --asset ETH or SOL.");
  }

  if (values.out) {
    await mkdir(dirname(resolve(values.out)), { recursive: true });
    const content = values.out.toLowerCase().endsWith(".csv")
      ? csv(rows)
      : JSON.stringify(
          {
            capturedAt: iso(Date.now()),
            command,
            complete: warnings.length === 0,
            rows,
            summary,
            warnings,
          },
          null,
          2,
        ) + "\n";
    await writeFile(values.out, content, { mode: 0o600 });
  }
  if (values.json) {
    console.log(
      JSON.stringify(
        { rows: rows.slice(0, limit), count: rows.length, summary, warnings },
        null,
        2,
      ),
    );
  } else {
    console.table(rows.slice(0, limit));
    if (rows.length > limit)
      console.log("Showing " + limit + " of " + rows.length + " rows.");
    if (Object.keys(summary).length)
      console.log(JSON.stringify(summary, null, 2));
    if (values.out)
      console.log("Saved " + rows.length + " rows to " + values.out);
    for (const warning of warnings) console.error(warning);
  }
  if (warnings.length) process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
