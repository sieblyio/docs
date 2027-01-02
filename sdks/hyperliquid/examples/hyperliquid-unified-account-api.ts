import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  type SetUserAbstractionRequest,
  type UserAbstraction,
} from "@siebly/hyperliquid-api";

type Mode = SetUserAbstractionRequest["abstraction"];
const modes: readonly Mode[] = [
  "unifiedAccount",
  "portfolioMargin",
  "disabled",
];

const descriptions: Record<UserAbstraction, string> = {
  default: "No account mode has been explicitly selected.",
  disabled: "Standard account: Spot and perpetual balances are separate.",
  unifiedAccount:
    "Unified account: Spot and perpetual trading share collateral.",
  portfolioMargin:
    "Portfolio margin: Spot and perpetual trading share collateral under portfolio margin.",
  dexAbstraction:
    "Discontinued DEX abstraction mode. Hyperliquid recommends a unified account or portfolio margin.",
};

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    user: { type: "string" },
    mode: { type: "string" },
    coin: { type: "string" },
    "all-dexes": { type: "boolean", default: false },
    out: { type: "string" },
    file: { type: "string" },
    interval: { type: "string", default: "30" },
    samples: { type: "string", default: "3" },
    testnet: { type: "boolean", default: false },
    execute: { type: "boolean", default: false },
  },
});

interface Report {
  time: string;
  network: string;
  user: string;
  mode: UserAbstraction;
  description: string;
  spot: {
    coin: string;
    token: number;
    total: number;
    hold: number;
    availableAfterMaintenance: number | null;
  }[];
  perpetuals: {
    dex: string;
    accountValue: number;
    positionValue: number;
    marginUsed: number;
    maintenanceMargin: number;
    withdrawable: number;
    positions: {
      coin: string;
      size: number;
      marginMode: string;
      leverage: number;
      marginUsed: number;
      liquidationPrice: number | null;
      unrealisedPnl: number;
    }[];
  }[];
  activeAsset: {
    coin: string;
    markPrice: number;
    availableToTrade: [number, number];
    maxTradeSizes: [number, number];
    leverage: number;
  } | null;
}

function num(value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n))
    throw new Error("Invalid numeric value: " + value);
  return n;
}

function integer(
  value: string | undefined,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(name + " must be an integer from " + min + " to " + max);
  return n;
}

function address(value: string): string {
  const a = value.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a))
    throw new Error("Invalid Hyperliquid account address: " + value);
  return a;
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function csvCell(value: string | number | null): string {
  if (value === null) return "";
  let s = String(value);
  if (typeof value === "string" && /^[=+@-]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function append(file: string, text: string, csv: boolean): void {
  const out = resolve(file);
  mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
  const header =
    csv && !existsSync(out)
      ? "time,network,user,mode,section,market,item,value\n"
      : "";
  appendFileSync(out, header + text, { mode: 0o600 });
}

function save(file: string, reports: Report[]): void {
  if (file.endsWith(".csv")) {
    const lines: string[] = [];
    for (const r of reports) {
      const add = (
        section: string,
        market: string,
        item: string,
        value: number | null,
      ) => {
        lines.push(
          [r.time, r.network, r.user, r.mode, section, market, item, value]
            .map(csvCell)
            .join(","),
        );
      };
      for (const b of r.spot) {
        add("spot", "", b.coin + " total", b.total);
        add("spot", "", b.coin + " hold", b.hold);
        if (b.availableAfterMaintenance !== null)
          add(
            "spot",
            "",
            b.coin + " available after maintenance",
            b.availableAfterMaintenance,
          );
      }
      for (const p of r.perpetuals) {
        add("perpetual", p.dex, "account value", p.accountValue);
        add("perpetual", p.dex, "margin used", p.marginUsed);
        add("perpetual", p.dex, "maintenance margin", p.maintenanceMargin);
        for (const pos of p.positions)
          add("position", p.dex, pos.coin, pos.size);
      }
    }
    append(file, lines.map((l) => l + "\n").join(""), true);
  } else if (file.endsWith(".jsonl")) {
    append(file, reports.map((r) => JSON.stringify(r) + "\n").join(""), false);
  } else {
    throw new Error("--out must end in .csv or .jsonl");
  }
}

async function report(client: RestClient, user: string): Promise<Report> {
  const role = await client.getUserRole({ user });
  if (role.role === "agent")
    throw new Error(
      user + " is an API wallet. Read its main account: " + role.data.user,
    );
  const [mode, balances] = await Promise.all([
    client.getUserAbstraction({ user }),
    client.getBalances({ user }),
  ]);
  const available = new Map(
    balances.spot.tokenToAvailableAfterMaintenance ?? [],
  );
  const states = [{ dex: "", state: balances.perp }];
  if (v["all-dexes"]) {
    for (const dex of await client.getPerpDexs()) {
      if (!dex) continue;
      await sleep(150);
      states.push({
        dex: dex.name,
        state: await client.getPerpAccountSummary({ user, dex: dex.name }),
      });
    }
  }
  let activeAsset: Report["activeAsset"] = null;
  if (v.coin) {
    const asset = await client.resolveAsset(v.coin);
    if (asset.kind !== "perp" && asset.kind !== "hip3")
      throw new Error("--coin must be a perpetual market");
    const data = await client.getActiveAssetData({
      user,
      coin: asset.canonicalName,
    });
    activeAsset = {
      coin: data.coin,
      markPrice: num(data.markPx),
      availableToTrade: [
        num(data.availableToTrade[0]),
        num(data.availableToTrade[1]),
      ],
      maxTradeSizes: [num(data.maxTradeSzs[0]), num(data.maxTradeSzs[1])],
      leverage: data.leverage.value,
    };
  }
  return {
    time: new Date().toISOString(),
    network: v.testnet ? "testnet" : "mainnet",
    user,
    mode,
    description: descriptions[mode],
    spot: balances.spot.balances.map((b) => {
      const a = available.get(b.token);
      return {
        coin: b.coin,
        token: b.token,
        total: num(b.total),
        hold: num(b.hold),
        availableAfterMaintenance: a === undefined ? null : num(a),
      };
    }),
    perpetuals: states.map(({ dex, state }) => ({
      dex: dex || "default",
      accountValue: num(state.marginSummary.accountValue),
      positionValue: num(state.marginSummary.totalNtlPos),
      marginUsed: num(state.marginSummary.totalMarginUsed),
      maintenanceMargin: num(state.crossMaintenanceMarginUsed),
      withdrawable: num(state.withdrawable),
      positions: state.assetPositions.map(({ position: p }) => ({
        coin: p.coin,
        size: num(p.szi),
        marginMode: p.leverage.type,
        leverage: p.leverage.value,
        marginUsed: num(p.marginUsed),
        liquidationPrice:
          p.liquidationPx === null ? null : num(p.liquidationPx),
        unrealisedPnl: num(p.unrealizedPnl),
      })),
    })),
    activeAsset,
  };
}

async function main(): Promise<void> {
  const command = positionals[0] ?? "show";
  if (
    positionals.length > 1 ||
    !["show", "record", "switch", "read"].includes(command)
  )
    throw new Error("Usage: show | record | switch | read");

  if (command === "read") {
    if (!v.file || !v.file.endsWith(".jsonl"))
      throw new Error("Pass --file with a saved .jsonl recording");
    const rows: Report[] = readFileSync(v.file, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as Report);
    console.table(
      rows.map((r, i) => {
        const previous = rows
          .slice(0, i)
          .reverse()
          .find((p) => p.user === r.user && p.network === r.network);
        return {
          time: r.time,
          network: r.network,
          user: r.user,
          mode: r.mode,
          modeChanged: previous ? previous.mode !== r.mode : false,
          spotTokens: r.spot.length,
          openPositions: r.perpetuals.reduce(
            (n, p) => n + p.positions.length,
            0,
          ),
        };
      }),
    );
    return;
  }

  const input = v.user ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!input) throw new Error("Pass --user or set HYPERLIQUID_ACCOUNT_ADDRESS");
  const users = [...new Set(input.split(",").map(address))];
  if (users.length > 10) throw new Error("Use up to ten account addresses");
  const testnet = v.testnet ?? false;
  const client = new RestClient({ testnet });

  if (command === "switch") {
    if (users.length !== 1)
      throw new Error("Change the account mode for one account at a time");
    const user = users[0]!;
    const target = modes.find((m) => m === v.mode);
    if (!target) throw new Error("--mode must be one of: " + modes.join(", "));
    const role = await client.getUserRole({ user });
    if (role.role !== "user")
      throw new Error(
        "The account must be a master user account; resolved role: " +
          role.role,
      );
    const current = await client.getUserAbstraction({ user });
    if (current === target) {
      print({ user, current, changed: false, message: "Already in this mode" });
      return;
    }
    const request: SetUserAbstractionRequest = { abstraction: target, user };
    print({
      network: testnet ? "testnet" : "mainnet",
      current,
      request,
      submitted: false,
    });
    if (!v.execute) {
      console.error("Preview only. Add --execute to submit this change.");
      return;
    }
    const privateKey = process.env.HYPERLIQUID_OWNER_PRIVATE_KEY;
    if (!privateKey) throw new Error("Set HYPERLIQUID_OWNER_PRIVATE_KEY");
    const owner = new RestClient({ testnet, accountAddress: user, privateKey });
    const response = await owner.setUserAbstraction(request);
    if (response.status === "err") throw new Error(response.response);
    const updated = await client.getUserAbstraction({ user });
    print({ submitted: true, response, previous: current, current: updated });
    if (updated !== target)
      throw new Error(
        "The exchange accepted the request, but the account now reports " +
          updated,
      );
    return;
  }

  if (v.out && !/\.(csv|jsonl)$/.test(v.out))
    throw new Error("--out must end in .csv or .jsonl");
  if (command === "record" && !v.out) throw new Error("record requires --out");
  const samples =
    command === "record" ? integer(v.samples, "--samples", 1, 1000) : 1;
  const interval = integer(v.interval, "--interval", 5, 86400);

  for (let sample = 0; sample < samples; sample++) {
    if (sample > 0) await sleep(interval * 1000);
    const reports: Report[] = [];
    for (const user of users) {
      try {
        reports.push(await report(client, user));
      } catch (error) {
        process.exitCode = 1;
        console.error(
          user +
            ": " +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    if (v.out) {
      if (reports.length) save(v.out, reports);
      console.log("Saved " + reports.length + " account report(s) to " + v.out);
    } else print(reports);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
