import { writeFile, rename } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import {
  RestClient,
  type PortfolioEntry,
  type UserFill,
  type UserFunding,
  type UserNonFundingLedgerUpdate,
} from "@siebly/hyperliquid-api";

const DAY = 86_400_000;

export interface StatementEvent {
  time: number;
  source: "fill" | "funding" | "ledger";
  kind: string;
  coin: string | null;
  amount: string | null;
  currency: string | null;
  hash: string;
  details:
    | UserFill
    | UserFunding["delta"]
    | UserNonFundingLedgerUpdate["delta"];
}

interface Range {
  startTime: number;
  endTime: number;
}

interface Collected<T> {
  rows: T[];
  pages: number;
  complete: boolean;
}

// #region pagination
async function collect<T extends { time: number }>(
  range: Range,
  limit: number,
  maxPages: number,
  fetchPage: (range: Range) => Promise<T[]>,
): Promise<Collected<T>> {
  const rows: T[] = [];
  let cursor = range.startTime;
  let overlap = new Map<string, number>();

  for (let page = 1; page <= maxPages; page++) {
    if (page > 1) await sleep(150);
    const batch = await fetchPage({
      startTime: cursor,
      endTime: range.endTime,
    });
    if (!Array.isArray(batch))
      throw new Error("Hyperliquid returned an invalid history response.");
    if (batch.length === 0) return { rows, pages: page, complete: true };

    let added = 0;
    for (const row of batch) {
      const key = JSON.stringify(row);
      const repeated = overlap.get(key) ?? 0;
      if (page > 1 && row.time === cursor && repeated > 0) {
        overlap.set(key, repeated - 1);
        continue;
      }
      if (row.time >= range.startTime && row.time <= range.endTime) {
        rows.push(row);
        added++;
      }
    }

    const previous = cursor;
    const last = Math.max(...batch.map((row) => row.time));
    if (batch.length < limit) return { rows, pages: page, complete: true };

    overlap = new Map<string, number>();
    for (const row of rows) {
      if (row.time === last) {
        const key = JSON.stringify(row);
        overlap.set(key, (overlap.get(key) ?? 0) + 1);
      }
    }
    cursor = last;
    if (last < previous || (last === previous && added === 0)) {
      return { rows, pages: page, complete: false };
    }
  }
  return { rows, pages: maxPages, complete: false };
}
// #endregion pagination

function ledgerFields(delta: UserNonFundingLedgerUpdate["delta"]) {
  if (delta.type === "vaultWithdraw") {
    return { amount: delta.netWithdrawnUsd, currency: "USD" };
  }
  if ("token" in delta && "amount" in delta && delta.amount !== undefined) {
    return { amount: delta.amount, currency: delta.token ?? null };
  }
  if ("usdc" in delta) return { amount: delta.usdc, currency: "USDC" };
  if ("accountValue" in delta)
    return { amount: delta.accountValue, currency: "USDC" };
  return { amount: null, currency: null };
}

function sum(values: number[]): number {
  return Number(values.reduce((total, value) => total + value, 0).toFixed(8));
}

// #region statement
export function createHyperliquidStatements(
  options: { testnet?: boolean; maxPages?: number } = {},
) {
  const testnet = options.testnet ?? false;
  const maxPages = options.maxPages ?? 10;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100) {
    throw new Error("maxPages must be an integer from 1 to 100.");
  }
  const client = new RestClient({ testnet }, { timeout: 15_000 });

  async function getStatement(
    user: string,
    startTime: number,
    endTime: number = Date.now(),
  ) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(user)) {
      throw new Error(
        "Pass a public account address: 0x followed by 40 hex digits.",
      );
    }
    if (
      !Number.isSafeInteger(startTime) ||
      !Number.isSafeInteger(endTime) ||
      startTime < 0 ||
      startTime > endTime ||
      endTime - startTime > 366 * DAY
    ) {
      throw new Error(
        "Choose a time range of up to 366 days, with the start before the end.",
      );
    }
    const range = { startTime, endTime };
    const fills = await collect<UserFill>(range, 2000, maxPages, (r) =>
      client.getUserFillsByTime({ user, ...r, aggregateByTime: false }),
    );
    const funding = await collect<UserFunding>(range, 500, maxPages, (r) =>
      client.getUserFundingHistory({ user, ...r }),
    );
    const ledger = await collect<UserNonFundingLedgerUpdate>(
      range,
      2000,
      maxPages,
      (r) => client.getUserNonFundingLedgerUpdates({ user, ...r }),
    );
    const portfolio: PortfolioEntry[] = await client.getPortfolio({ user });

    const events: StatementEvent[] = [
      ...fills.rows.map(
        (fill): StatementEvent => ({
          time: fill.time,
          source: "fill",
          kind: fill.dir,
          coin: fill.coin,
          amount: String(Number(fill.px) * Number(fill.sz)),
          currency: null,
          hash: fill.hash,
          details: fill,
        }),
      ),
      ...funding.rows.map(
        (entry): StatementEvent => ({
          time: entry.time,
          source: "funding",
          kind: "funding",
          coin: entry.delta.coin,
          amount: entry.delta.usdc,
          currency: "USDC",
          hash: entry.hash,
          details: entry.delta,
        }),
      ),
      ...ledger.rows.map(
        (entry): StatementEvent => ({
          time: entry.time,
          source: "ledger",
          kind: entry.delta.type,
          coin: "token" in entry.delta ? entry.delta.token ?? null : null,
          ...ledgerFields(entry.delta),
          hash: entry.hash,
          details: entry.delta,
        }),
      ),
    ].sort((a, b) => a.time - b.time);

    const tradingCosts: Record<string, number> = {};
    for (const fill of fills.rows) {
      tradingCosts[fill.feeToken] = Number(
        ((tradingCosts[fill.feeToken] ?? 0) + Number(fill.fee)).toFixed(8),
      );
    }
    const ledgerCounts: Record<string, number> = {};
    for (const entry of ledger.rows) {
      ledgerCounts[entry.delta.type] =
        (ledgerCounts[entry.delta.type] ?? 0) + 1;
    }

    const summary = {
      closedPnl: sum(fills.rows.map((fill) => Number(fill.closedPnl))),
      fundingReceived: sum(
        funding.rows.map((entry) => Number(entry.delta.usdc)),
      ),
      tradingCostsByToken: tradingCosts,
      depositsUsdc: sum(
        ledger.rows.map(({ delta }) =>
          delta.type === "deposit" ? Number(delta.usdc) : 0,
        ),
      ),
      withdrawalsUsdc: sum(
        ledger.rows.map(({ delta }) =>
          delta.type === "withdraw" ? Number(delta.usdc) : 0,
        ),
      ),
      ledgerCounts,
    };

    const collection = {
      fills: {
        rows: fills.rows.length,
        pages: fills.pages,
        complete: fills.complete,
      },
      funding: {
        rows: funding.rows.length,
        pages: funding.pages,
        complete: funding.complete,
      },
      ledger: {
        rows: ledger.rows.length,
        pages: ledger.pages,
        complete: ledger.complete,
      },
    };

    return {
      network: testnet ? "testnet" : "mainnet",
      user,
      startTime,
      endTime,
      collection,
      summary,
      portfolio: Object.fromEntries(
        portfolio.map(([period, snapshot]) => [
          period,
          {
            accountValueHistory: snapshot.accountValueHistory.filter(
              ([time]) => time >= startTime && time <= endTime,
            ),
            pnlHistory: snapshot.pnlHistory.filter(
              ([time]) => time >= startTime && time <= endTime,
            ),
          },
        ]),
      ),
      events,
    };
  }

  async function getStatements(
    user: string,
    startTime: number,
    endTime: number,
    includeSubaccounts = false,
  ) {
    const statements = [await getStatement(user, startTime, endTime)];
    if (includeSubaccounts) {
      const subs = (await client.getSubAccounts({ user })) ?? [];
      for (const sub of subs) {
        statements.push(
          await getStatement(sub.subAccountUser, startTime, endTime),
        );
      }
    }
    return statements;
  }

  return { getStatement, getStatements };
}
// #endregion statement

export type HyperliquidStatement = Awaited<
  ReturnType<ReturnType<typeof createHyperliquidStatements>["getStatement"]>
>;

// #region csv
function csvCell(value: string | number | null): string {
  let text = value === null ? "" : String(value);
  // Prevent spreadsheet applications from treating text as a formula.
  if (typeof value === "string" && /^[=+@\t\r]/.test(text)) text = "'" + text;
  if (
    typeof value === "string" &&
    text.startsWith("-") &&
    !Number.isFinite(Number(text))
  ) {
    text = "'" + text;
  }
  return '"' + text.replaceAll('"', '""') + '"';
}

export function statementCsv(statements: HyperliquidStatement[]): string {
  const lines = [
    [
      "account",
      "time_utc",
      "source",
      "type",
      "coin",
      "amount",
      "currency",
      "transaction_hash",
      "details",
    ]
      .map(csvCell)
      .join(","),
  ];
  for (const statement of statements) {
    for (const event of statement.events) {
      lines.push(
        [
          statement.user,
          new Date(event.time).toISOString(),
          event.source,
          event.kind,
          event.coin,
          event.amount,
          event.currency,
          event.hash,
          JSON.stringify(event.details),
        ]
          .map(csvCell)
          .join(","),
      );
    }
  }
  return lines.join("\n") + "\n";
}
// #endregion csv

function parseDate(value: string, name: string): number {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(value + "T00:00:00Z")
    : NaN;
  if (
    !Number.isFinite(date) ||
    new Date(date).toISOString().slice(0, 10) !== value
  ) {
    throw new Error("--" + name + " must be a date in YYYY-MM-DD format.");
  }
  return date;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      output: { type: "string", default: "hyperliquid-statement.json" },
      subaccounts: { type: "boolean", default: false },
      testnet: { type: "boolean", default: false },
    },
  });
  const user = positionals[0] ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!user || positionals.length > 1) {
    throw new Error(
      "Usage: hyperliquid-account-statement.mts ADDRESS [--days 7 | --from YYYY-MM-DD --to YYYY-MM-DD] [--output file.json|file.csv] [--subaccounts] [--testnet]",
    );
  }
  let end = Date.now();
  let start: number;
  if (values.from || values.to) {
    if (!values.from || !values.to || values.days) {
      throw new Error("Use --from and --to together, or use --days.");
    }
    start = parseDate(values.from, "from");
    end = parseDate(values.to, "to") - 1;
  } else {
    const days = Number(values.days ?? "7");
    if (!Number.isInteger(days) || days < 1 || days > 366) {
      throw new Error("--days must be an integer from 1 to 366.");
    }
    start = end - days * DAY;
  }
  const output = values.output!;
  if (!/\.(json|csv)$/i.test(output))
    throw new Error("--output must end in .json or .csv.");

  const api = createHyperliquidStatements({
    testnet: values.testnet || process.env.HYPERLIQUID_TESTNET === "true",
  });
  const statements = await api.getStatements(
    user,
    start,
    end,
    values.subaccounts,
  );
  const content = /\.csv$/i.test(output)
    ? statementCsv(statements)
    : JSON.stringify(statements, null, 2) + "\n";
  const temporary = output + "." + process.pid + ".tmp";
  await writeFile(temporary, content, { mode: 0o600 });
  await rename(temporary, output);

  console.table(
    statements.map((s) => ({
      account: s.user,
      events: s.events.length,
      closedPnl: s.summary.closedPnl,
      fundingReceived: s.summary.fundingReceived,
      depositsUsdc: s.summary.depositsUsdc,
      withdrawalsUsdc: s.summary.withdrawalsUsdc,
      complete: Object.values(s.collection).every((c) => c.complete),
    })),
  );
  console.log("Saved", output);
  if (
    statements.some((s) => Object.values(s.collection).some((c) => !c.complete))
  ) {
    console.error("Some history is incomplete. Choose a shorter date range.");
    process.exitCode = 2;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
