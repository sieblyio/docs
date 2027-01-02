import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import {
  DefaultLogger,
  RestClient,
  WebsocketClient,
  type AllMidsResponse,
  type BboEvent,
} from "@siebly/hyperliquid-api";

type Condition = "above" | "below" | "move";

interface Rule {
  id: number;
  market: string;
  coin: string;
  dex: string;
  condition: Condition;
  value: number;
  baseline: number | null;
  previous: number | null;
  lastAlert: number;
  fired: boolean;
}

interface Alert {
  time: string;
  network: "mainnet" | "testnet";
  rule: number;
  market: string;
  condition: Condition;
  threshold: number;
  price: number;
  baseline: number;
  changePercent: number;
}

function parseRule(text: string, id: number): Rule {
  const m = /^(.+?)(>=|<=|~)(\d+(?:\.\d+)?)$/.exec(text.trim());
  if (!m || !m[1] || !m[3]) {
    throw new Error(
      "Invalid rule " + text + ". Use BTC>=100000, ETH<=2000 or HYPE~2.",
    );
  }
  const value = Number(m[3]);
  if (!Number.isFinite(value) || value <= 0)
    throw new Error("Rule values must be positive.");
  return {
    id,
    market: m[1].trim(),
    coin: "",
    dex: "",
    condition: m[2] === ">=" ? "above" : m[2] === "<=" ? "below" : "move",
    value,
    baseline: null,
    previous: null,
    lastAlert: 0,
    fired: false,
  };
}

function number(value: string, name: string, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max + ".",
    );
  }
  return n;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      rule: { type: "string", multiple: true },
      seconds: { type: "string", default: "0" },
      cooldown: { type: "string", default: "60" },
      repeat: { type: "boolean", default: false },
      log: { type: "string" },
      testnet: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(
      'Usage: node hyperliquid-price-alerts-api.mts --rule "BTC>=100000" --rule "ETH~1" [--repeat] [--cooldown 60] [--seconds 60] [--log alerts.jsonl] [--testnet] [--check]',
    );
    return;
  }
  if (!values.rule?.length)
    throw new Error("Supply at least one --rule. Use --help for examples.");
  if (values.rule.length > 20) throw new Error("Use up to 20 rules.");
  const seconds = number(values.seconds, "seconds", 0, 604800);
  const cooldown = number(values.cooldown, "cooldown", 0, 86400);
  const webhook = process.env.ALERT_WEBHOOK_URL;
  if (webhook) {
    const u = new URL(webhook);
    if (
      u.protocol !== "https:" &&
      !(
        u.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(u.hostname)
      )
    ) {
      throw new Error(
        "ALERT_WEBHOOK_URL must use HTTPS or a local HTTP address.",
      );
    }
  }
  const rest = new RestClient({ testnet: values.testnet }, { timeout: 10_000 });
  const rules = values.rule.map((r, i) => parseRule(r, i + 1));
  for (const r of rules) {
    const asset = await rest.resolveAsset(r.market);
    r.coin = await rest.nameToCoin(r.market);
    if (asset.kind === "hip3") r.dex = r.coin.split(":")[0] ?? "";
  }
  const dexes = [...new Set(rules.map((r) => r.dex))];

  if (values.check) {
    for (const dex of dexes) {
      const mids = await rest.getAllMids(dex ? { dex } : {});
      for (const r of rules.filter((x) => x.dex === dex)) {
        const price = Number(mids[r.coin]);
        if (!Number.isFinite(price) || price <= 0)
          throw new Error("No mid price for " + r.market);
        const matched =
          r.condition === "above"
            ? price >= r.value
            : r.condition === "below"
              ? price <= r.value
              : false;
        console.log(
          JSON.stringify({
            rule: r.id,
            market: r.market,
            coin: r.coin,
            price,
            condition: r.condition,
            threshold: r.value,
            matched: r.condition === "move" ? null : matched,
          }),
        );
      }
    }
    return;
  }

  if (values.log) await mkdir(dirname(values.log), { recursive: true });
  const ws = new WebsocketClient(
    { testnet: values.testnet },
    {
      ...DefaultLogger,
      trace() {},
      info() {},
      error(...args: unknown[]) {
        console.error(...args);
      },
    },
  );
  let stopped = false;
  let queue = Promise.resolve();
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });

  async function deliver(alert: Alert): Promise<void> {
    const line = JSON.stringify(alert);
    console.log(line);
    if (values.log) await appendFile(values.log, line + "\n", { mode: 0o600 });
    if (webhook) {
      const response = await fetch(webhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: line,
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      if (!response.ok)
        throw new Error("Webhook returned HTTP " + response.status);
      await response.body?.cancel();
    }
  }

  function evaluate(dex: string, mids: AllMidsResponse): void {
    if (stopped || !mids) return;
    for (const r of rules) {
      if (r.dex !== dex || r.fired) continue;
      const raw = mids[r.coin];
      if (raw === undefined) continue;
      const price = Number(raw);
      if (!Number.isFinite(price) || price <= 0) continue;
      const initial = r.baseline === null;
      if (r.baseline === null) r.baseline = price;
      let trigger = false;
      if (r.condition === "above") {
        trigger = initial
          ? price >= r.value
          : r.previous !== null && r.previous < r.value && price >= r.value;
      } else if (r.condition === "below") {
        trigger = initial
          ? price <= r.value
          : r.previous !== null && r.previous > r.value && price <= r.value;
      } else {
        trigger = Math.abs((price - r.baseline) / r.baseline) * 100 >= r.value;
      }
      r.previous = price;
      if (!trigger) continue;

      const now = Date.now();
      if (values.repeat && r.lastAlert && now - r.lastAlert < cooldown * 1000)
        continue;
      const alert: Alert = {
        time: new Date(now).toISOString(),
        network: values.testnet ? "testnet" : "mainnet",
        rule: r.id,
        market: r.market,
        condition: r.condition,
        threshold: r.value,
        price,
        baseline: r.baseline,
        changePercent: Number(
          (((price - r.baseline) / r.baseline) * 100).toFixed(4),
        ),
      };
      r.lastAlert = now;
      if (values.repeat) {
        if (r.condition === "move") r.baseline = price;
      } else {
        r.fired = true;
      }
      queue = queue
        .then(() => deliver(alert))
        .catch((error: unknown) => {
          console.error(error instanceof Error ? error.message : String(error));
          process.exitCode = 1;
        });
    }
    if (rules.every((r) => r.fired)) finish();
  }

  const stop = (): void => finish();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const timer = seconds ? setTimeout(stop, seconds * 1000) : undefined;
  let polling = false;
  let lastMessage = Date.now();
  let poll: NodeJS.Timeout | undefined;

  try {
    for (const dex of dexes) {
      evaluate(dex, await rest.getAllMids(dex ? { dex } : {}));
    }
    if (!rules.every((r) => r.fired)) {
      ws.on("exception", (event: unknown) =>
        console.error("WebSocket error:", event),
      );
      ws.on("message", (event) => {
        if (event.channel !== "bbo") return;
        const data = event.data as unknown as BboEvent & { coin: string };
        const [bid, offer] = data.bbo;
        if (!bid || !offer) return;
        const mid = (Number(bid.px) + Number(offer.px)) / 2;
        if (!Number.isFinite(mid) || mid <= 0) return;
        lastMessage = Date.now();
        for (const dex of new Set(
          rules.filter((r) => r.coin === data.coin).map((r) => r.dex),
        )) {
          evaluate(dex, { [data.coin]: String(mid) });
        }
      });
      const coins = [...new Set(rules.map((r) => r.coin))];
      for (const coin of coins) await ws.subscribe({ type: "bbo", coin });
      poll = setInterval(() => {
        if (polling || stopped || Date.now() - lastMessage < 30_000) return;
        polling = true;
        void (async () => {
          for (const dex of dexes)
            evaluate(dex, await rest.getAllMids(dex ? { dex } : {}));
        })()
          .catch((error: unknown) => {
            console.error(
              "Fallback price request failed:",
              error instanceof Error ? error.message : String(error),
            );
          })
          .finally(() => {
            polling = false;
          });
      }, 15_000);
      await finished;
    }
  } finally {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (poll) clearInterval(poll);
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    ws.closeAll();
    await queue;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
