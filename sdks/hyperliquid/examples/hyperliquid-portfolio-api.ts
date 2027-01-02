import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  type PortfolioEntry,
  type PortfolioPeriod,
} from "@siebly/hyperliquid-api";

const periods: readonly PortfolioPeriod[] = [
  "day",
  "week",
  "month",
  "allTime",
  "perpDay",
  "perpWeek",
  "perpMonth",
  "perpAllTime",
];

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    user: { type: "string" },
    period: { type: "string", default: "month" },
    testnet: { type: "boolean", default: false },
    subaccounts: { type: "boolean", default: false },
    "all-dexes": { type: "boolean", default: false },
    out: { type: "string" },
  },
});

function address(value: string): string {
  const a = value.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a))
    throw new Error("Invalid Hyperliquid account address: " + value);
  return a;
}

function numeric(value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n))
    throw new Error("Invalid numeric value: " + value);
  return n;
}

async function main(): Promise<void> {
  const command = positionals[0] ?? "show";
  if (
    positionals.length > 1 ||
    !["show", "csv", "json", "html"].includes(command)
  )
    throw new Error("Usage: show | csv | json | html");
  if (command !== "show" && !v.out)
    throw new Error("Specify --out with the output filename");
  const period = periods.find((p) => p === v.period);
  if (!period)
    throw new Error("--period must be one of: " + periods.join(", "));
  const input = v.user ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!input) throw new Error("Pass --user or set HYPERLIQUID_ACCOUNT_ADDRESS");
  const users = [...new Set(input.split(",").map(address))];
  if (users.length > 10) throw new Error("Use up to ten account addresses");

  const client = new RestClient({ testnet: v.testnet ?? false });
  const accounts: { user: string; name: string; master: string | null }[] =
    users.map((user) => ({ user, name: user, master: null }));

  if (v.subaccounts) {
    for (const user of users) {
      const subs = await client.getSubAccounts({ user });
      for (const sub of subs ?? []) {
        const child = address(sub.subAccountUser);
        if (!accounts.some((a) => a.user === child))
          accounts.push({ user: child, name: sub.name, master: user });
      }
    }
  }
  if (accounts.length > 20)
    throw new Error(
      "This run includes more than 20 accounts. Use fewer master accounts.",
    );

  const dexes = [""];
  if (v["all-dexes"]) {
    for (const dex of await client.getPerpDexs()) {
      if (dex) dexes.push(dex.name);
    }
  }

  const reports = [];
  for (const account of accounts) {
    const user = account.user;
    const mode = await client.getUserAbstraction({ user });
    const balances = await client.getBalances({ user });
    const portfolio: PortfolioEntry[] = await client.getPortfolio({ user });
    const vaults = await client.getUserVaultDeposits({ user });
    const summaries = portfolio.map(([name, data]) => {
      const first = data.accountValueHistory[0];
      const last = data.accountValueHistory.at(-1);
      const pnl = data.pnlHistory.at(-1);
      return {
        period: name,
        start: first ? new Date(first[0]).toISOString() : null,
        end: last ? new Date(last[0]).toISOString() : null,
        startingAccountValue: first ? numeric(first[1]) : null,
        endingAccountValue: last ? numeric(last[1]) : null,
        accountValueChange:
          first && last ? numeric(last[1]) - numeric(first[1]) : null,
        pnl: pnl ? numeric(pnl[1]) : null,
        volume: numeric(data.vlm),
      };
    });

    const perpetuals = [];
    for (const dex of dexes) {
      if (dex) await sleep(120);
      const state = dex
        ? await client.getPerpAccountSummary({ user, dex })
        : balances.perp;
      perpetuals.push({
        dex: dex || "default",
        accountValue: numeric(state.marginSummary.accountValue),
        positionValue: numeric(state.marginSummary.totalNtlPos),
        marginUsed: numeric(state.marginSummary.totalMarginUsed),
        withdrawable: numeric(state.withdrawable),
        positions: state.assetPositions.map(({ position }) => ({
          coin: position.coin,
          size: numeric(position.szi),
          entryPrice:
            position.entryPx == null ? null : numeric(position.entryPx),
          positionValue: numeric(position.positionValue),
          unrealisedPnl: numeric(position.unrealizedPnl),
          liquidationPrice:
            position.liquidationPx == null
              ? null
              : numeric(position.liquidationPx),
        })),
      });
    }

    const selected = portfolio.find(([name]) => name === period)?.[1];
    const pnlByTime = new Map(
      (selected?.pnlHistory ?? []).map(([time, value]) => [
        time,
        numeric(value),
      ]),
    );
    reports.push({
      ...account,
      mode,
      spotBalances: balances.spot.balances.map((b) => ({
        coin: b.coin,
        total: numeric(b.total),
        hold: numeric(b.hold),
      })),
      perpetuals,
      vaults: vaults.map((vault) => ({
        vaultAddress: vault.vaultAddress,
        equity: numeric(vault.equity),
        lockedUntil: new Date(vault.lockedUntilTimestamp).toISOString(),
      })),
      summaries,
      history: (selected?.accountValueHistory ?? []).map(([time, value]) => ({
        time: new Date(time).toISOString(),
        accountValue: numeric(value),
        pnl: pnlByTime.get(time) ?? null,
      })),
    });
  }

  const report = {
    generatedAt: new Date().toISOString(),
    network: v.testnet ? "testnet" : "mainnet",
    period,
    accounts: reports,
  };

  if (command === "show") {
    for (const r of reports) {
      console.log("Account:", r.name, r.user, "mode:", r.mode);
      console.table(r.summaries);
      console.log("Spot balances");
      console.table(r.spotBalances);
      for (const p of r.perpetuals) {
        if (p.dex !== "default" && p.accountValue === 0 && !p.positions.length)
          continue;
        console.log("Perpetual DEX:", p.dex, "account value:", p.accountValue);
        console.table(p.positions);
      }
      console.log("Vault deposits");
      console.table(r.vaults);
    }
    return;
  }

  const escapeHtml = (value: string | number | null): string =>
    String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const csvCell = (value: string | number | null): string =>
    '"' + String(value ?? "").replaceAll('"', '""') + '"';
  const table = (
    headers: string[],
    rows: (string | number | null)[][],
  ): string =>
    "<table><thead><tr>" +
    headers.map((h) => "<th>" + escapeHtml(h) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (row) =>
          "<tr>" +
          row.map((cell) => "<td>" + escapeHtml(cell) + "</td>").join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table>";

  let output: string;
  if (command === "json") {
    output = JSON.stringify(report, null, 2) + "\n";
  } else if (command === "csv") {
    output =
      [
        ["user", "network", "period", "time", "accountValue", "pnl"],
        ...reports.flatMap((r) =>
          r.history.map((h) => [
            r.user,
            report.network,
            period,
            h.time,
            h.accountValue,
            h.pnl,
          ]),
        ),
      ]
        .map((row) => row.map(csvCell).join(","))
        .join("\n") + "\n";
  } else {
    const sections = reports.map((r) => {
      const points = r.history;
      const min = Math.min(...points.map((p) => p.accountValue));
      const max = Math.max(...points.map((p) => p.accountValue));
      const path = points
        .map((p, i) => {
          const x = points.length <= 1 ? 0 : (i / (points.length - 1)) * 800;
          const y =
            max === min
              ? 100
              : 190 - ((p.accountValue - min) / (max - min)) * 180;
          return x.toFixed(2) + "," + y.toFixed(2);
        })
        .join(" ");
      return (
        "<section><h2>" +
        escapeHtml(r.name) +
        "</h2><p>" +
        escapeHtml(r.user) +
        " | Account mode: " +
        escapeHtml(r.mode) +
        "</p>" +
        "<h3>Account value history: " +
        escapeHtml(period) +
        "</h3>" +
        (points.length
          ? "<p>Range: " +
            escapeHtml(min) +
            " to " +
            escapeHtml(max) +
            '</p><svg viewBox="0 0 800 200" role="img" aria-label="Account value history"><polyline fill="none" stroke="#1565c0" stroke-width="2" points="' +
            path +
            '"/></svg>'
          : "<p>No portfolio history returned.</p>") +
        "<h3>Performance by period</h3>" +
        table(
          [
            "Period",
            "Starting account value",
            "Ending account value",
            "PnL",
            "Volume",
          ],
          r.summaries.map((s) => [
            s.period,
            s.startingAccountValue,
            s.endingAccountValue,
            s.pnl,
            s.volume,
          ]),
        ) +
        "<h3>Spot balances</h3>" +
        table(
          ["Token", "Total", "On hold"],
          r.spotBalances.map((b) => [b.coin, b.total, b.hold]),
        ) +
        r.perpetuals
          .filter(
            (p) =>
              p.dex === "default" ||
              p.accountValue !== 0 ||
              p.positions.length > 0,
          )
          .map(
            (p) =>
              "<h3>Perpetual DEX: " +
              escapeHtml(p.dex) +
              "</h3><p>Account value: " +
              escapeHtml(p.accountValue) +
              "</p>" +
              table(
                ["Market", "Size", "Position value", "Unrealised PnL"],
                p.positions.map((x) => [
                  x.coin,
                  x.size,
                  x.positionValue,
                  x.unrealisedPnl,
                ]),
              ),
          )
          .join("") +
        "<h3>Vault deposits</h3>" +
        table(
          ["Vault", "Equity", "Locked until"],
          r.vaults.map((x) => [x.vaultAddress, x.equity, x.lockedUntil]),
        ) +
        "</section>"
      );
    });
    output =
      '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      "<title>Hyperliquid portfolio</title><style>" +
      "body{font-family:system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem}" +
      "table{border-collapse:collapse;width:100%;display:block;overflow:auto}" +
      "th,td{border:1px solid #ddd;padding:.4rem;text-align:left}svg{width:100%}" +
      "</style></head><body><h1>Hyperliquid portfolio</h1><p>" +
      escapeHtml(report.network) +
      " | " +
      escapeHtml(report.generatedAt) +
      "</p>" +
      sections.join("") +
      "</body></html>\n";
  }

  const out = resolve(v.out ?? "");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, output, { flag: "wx", mode: 0o600 });
  console.log("Saved " + reports.length + " account portfolio(s) to " + out);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
