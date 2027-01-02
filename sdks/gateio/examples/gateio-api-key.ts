import { isIP } from "node:net";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  RestClient,
  WebsocketClient,
  type AccountDetail,
  type AccountMainKey,
  type CustomFetch,
  type FuturesSettle,
  type SubAccountAPIKey,
} from "gateio-api";

export type ClientOptions = NonNullable<
  ConstructorParameters<typeof RestClient>[0]
>;
export type Transport = CustomFetch;

export interface Credentials {
  apiKey: string;
  apiSecret: string;
}

export interface Policy {
  allowed: string[];
  expectedIps?: string[];
  expectedUid?: string;
}

export interface Report {
  problems: string[];
  notices: string[];
}

const trading = [
  "spot",
  "margin",
  "futures",
  "delivery",
  "options",
  "unified",
  "earn",
];

const advice = new Map<string, string>([
  [
    "INVALID_KEY",
    "The API key is invalid. Use an APIv4 key created for this environment and check whether it expired or was deleted.",
  ],
  [
    "INVALID_CREDENTIALS",
    "The credentials are invalid. Check that the API key and secret belong together.",
  ],
  [
    "INVALID_SIGNATURE",
    "The signature is invalid. Check that the secret belongs to this API key.",
  ],
  [
    "MISSING_REQUIRED_HEADER",
    "A required authentication header is missing. Check both credential variables.",
  ],
  [
    "REQUEST_EXPIRED",
    "The timestamp expired. Run clock and synchronise the server clock.",
  ],
  [
    "IP_FORBIDDEN",
    "Access from this IP address is forbidden. Check the server's outbound IP address and the key whitelist.",
  ],
  [
    "READ_ONLY",
    "The API key is read-only. Check whether the application needs write access.",
  ],
  [
    "FORBIDDEN",
    "Access denied. Check the key permissions, account type and whether the product is enabled.",
  ],
  [
    "TOO_MANY_REQUESTS",
    "Rate limit reached. Wait before running the check again.",
  ],
]);

export class GateioCheckError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function describeError(error: unknown): string {
  if (error instanceof GateioCheckError) return error.message;
  const e = record(error);
  const body = record(e?.body);
  const label = body?.label;
  if (typeof label === "string" && advice.has(label))
    return "Gate.io " + label + ": " + advice.get(label);
  const code = e?.code;
  if (code === 429)
    return "Gate.io rate limit reached. Wait before running the check again.";
  if (code === 401 || code === 403)
    return "Gate.io rejected the request. Check the API key, secret, permissions and IP whitelist.";
  if (typeof code === "number" && code >= 500 && code <= 599)
    return "Gate.io reported a server error. Wait before running the check again.";
  return "Gate.io check failed. Check the network connection, credentials and environment.";
}

function invalid(what: string): never {
  throw new GateioCheckError("Gate.io returned an invalid " + what + ".");
}

function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) return invalid(what);
  return value;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new GateioCheckError("Set " + name + ".");
  if (value !== value.trim())
    throw new GateioCheckError(
      name + " contains leading or trailing whitespace.",
    );
  if (/[\u0000-\u0020\u007f]/.test(value))
    throw new GateioCheckError(
      name + " contains whitespace or a control character.",
    );
  if (/^(your_|replace_|changeme$)/i.test(value) || /^<.*>$/.test(value))
    throw new GateioCheckError(name + " still contains a placeholder.");
  return value;
}

export function loadCredentials(
  env: NodeJS.ProcessEnv,
  replacement = false,
): Credentials {
  const prefix = replacement ? "GATEIO_NEW_" : "GATEIO_";
  return {
    apiKey: required(env, prefix + "API_KEY"),
    apiSecret: required(env, prefix + "API_SECRET"),
  };
}

export function readTestnet(env: NodeJS.ProcessEnv): boolean {
  const value = env.GATEIO_USE_TESTNET ?? "false";
  if (value === "true") return true;
  if (value === "false") return false;
  throw new GateioCheckError("GATEIO_USE_TESTNET must be true or false.");
}

function normaliseIp(ip: string): string | undefined {
  const family = isIP(ip);
  if (!family || ip.includes("%")) return undefined;
  if (family === 4) return ip === "0.0.0.0" ? undefined : ip;
  const normalised = new URL("http://[" + ip + "]/").hostname.slice(1, -1);
  return normalised === "::" ? undefined : normalised;
}

function parseIps(value: string): string[] | undefined {
  if (!value) return undefined;
  const result: string[] = [];
  for (const part of value.split(",")) {
    const ip = normaliseIp(part.trim());
    if (!ip) return undefined;
    if (!result.includes(ip)) result.push(ip);
  }
  return result;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((v) => y.has(v));
}

export function sameKey(returned: unknown, configured: string): boolean {
  if (typeof returned !== "string" || !returned) return false;
  if (returned === configured) return true;
  if (!/^[A-Za-z0-9]{4,}\*+[A-Za-z0-9]*$/.test(returned)) return false;
  const start = returned.slice(0, returned.indexOf("*"));
  const end = returned.slice(returned.lastIndexOf("*") + 1);
  return (
    configured.length > start.length + end.length - 1 &&
    configured.startsWith(start) &&
    configured.endsWith(end)
  );
}

function uid(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
    return String(value);
  if (typeof value === "string" && /^[1-9][0-9]*$/.test(value)) return value;
  return undefined;
}

export function auditRestrictions(
  ips: unknown,
  pairs: unknown,
  account: unknown,
  policy: Policy,
) {
  const problems: string[] = [];
  const notices: string[] = [];
  const addresses = ips == null ? [] : ips;
  if (!Array.isArray(addresses)) return invalid("IP whitelist");
  const normalised: string[] = [];
  let broad = 0;
  for (const address of addresses) {
    const ip =
      typeof address === "string" ? normaliseIp(address.trim()) : undefined;
    if (ip) normalised.push(ip);
    else broad++;
  }
  if (addresses.length === 0)
    problems.push(
      "No IP whitelist is set. Bind the key to the server's outbound IP address.",
    );
  if (broad > 0)
    problems.push(
      "The IP whitelist contains an entry that is not an individual IP address.",
    );
  if (
    policy.expectedIps &&
    (broad > 0 || !sameSet(normalised, policy.expectedIps))
  )
    problems.push("The IP whitelist differs from GATEIO_EXPECTED_IPS.");
  const id = uid(account);
  if (!id) return invalid("account identifier");
  if (policy.expectedUid && id !== policy.expectedUid)
    problems.push("The key belongs to a different Gate.io account.");
  const restricted = pairs == null ? [] : pairs;
  if (
    !Array.isArray(restricted) ||
    restricted.some((p) => typeof p !== "string")
  )
    return invalid("currency pair list");
  if (restricted.length === 0)
    notices.push(
      "No currency pair restriction is reported. Add the pairs the application trades if it places orders.",
    );
  return {
    whitelistedAddresses: addresses.length,
    restrictedPairs: restricted.length,
    problems,
    notices,
  };
}

export function auditDetail(value: AccountDetail, policy: Policy) {
  const detail = record(value);
  if (!detail) return invalid("account detail");
  const report = auditRestrictions(
    detail.ip_whitelist,
    detail.currency_pairs,
    detail.user_id,
    policy,
  );
  const mode = record(detail.key)?.mode;
  return {
    ...report,
    mode: mode === 1 ? "classic" : mode === 2 ? "unified" : "unknown",
  };
}

export function auditKey(
  value: unknown,
  policy: Policy,
  kind: "main" | "subaccount",
) {
  const key = record(value);
  if (!key) return invalid("API key record");
  const main = value as AccountMainKey;
  const sub = value as SubAccountAPIKey;
  const base = auditRestrictions(
    kind === "main" ? main.ip_whitelist : sub.ip_whitelist,
    kind === "main" ? main.currency_pairs : [],
    kind === "main" ? main.user_id : sub.user_id,
    policy,
  );
  const problems = [...base.problems];
  const notices = kind === "main" ? [...base.notices] : [];
  if (key.state !== 1)
    problems.push(
      "The API key is not active. Review its status in Gate.io API Management.",
    );
  const permissions: { name: string; access: "read" | "write" }[] = [];
  const perms = list(key.perms, "permission list");
  for (const entry of perms) {
    const p = record(entry);
    if (
      !p ||
      typeof p.name !== "string" ||
      !/^[a-z][a-z0-9_]{0,40}$/.test(p.name) ||
      typeof p.read_only !== "boolean"
    )
      return invalid("API key permission");
    permissions.push({
      name: p.name,
      access: p.read_only ? "read" : "write",
    });
    if (!p.read_only && !policy.allowed.includes(p.name))
      problems.push(
        "Write permission " + p.name + " exceeds the allowed policy.",
      );
  }
  if (permissions.length === 0)
    notices.push("No permissions are reported for this key.");
  const updated = kind === "main" ? main.last_access : sub.last_access;
  let lastAccess: string | null = null;
  const raw: unknown = updated;
  if (raw !== undefined && raw !== null && raw !== "" && raw !== 0) {
    let date: Date | undefined;
    if (
      typeof raw === "number" ||
      (typeof raw === "string" && /^[0-9]+$/.test(raw))
    ) {
      const n = Number(raw);
      date = new Date(n < 1e12 ? n * 1000 : n);
    } else if (typeof raw === "string") date = new Date(raw);
    if (date && !Number.isNaN(date.getTime())) lastAccess = date.toISOString();
    else notices.push("The last access time could not be read.");
  }
  return {
    active: key.state === 1,
    readOnly: permissions.every((p) => p.access === "read"),
    permissions,
    whitelistedAddresses: base.whitelistedAddresses,
    ...(kind === "main" ? { restrictedPairs: base.restrictedPairs } : {}),
    lastAccess,
    problems,
    notices,
  };
}

export class KeyClient {
  readonly client: RestClient;
  readonly credentials: Credentials;
  constructor(
    credentials: Credentials,
    testnet: boolean,
    transport?: Transport,
  ) {
    this.credentials = credentials;
    const options: ClientOptions = {
      ...credentials,
      useTestnet: testnet,
      ...(transport ? { customFetchFn: transport } : {}),
    };
    this.client = new RestClient(options, { timeout: 10_000 });
  }

  async detail(): Promise<AccountDetail> {
    const detail = await this.client.getAccountDetail();
    if (!record(detail) || !uid(record(detail)?.user_id))
      return invalid("account detail");
    return detail;
  }

  async mainKeys(): Promise<unknown[]> {
    return list(
      await this.client.getAccountMainKeys(),
      "main account key list",
    );
  }

  async check(
    policy: Policy,
    options: {
      permissions?: boolean;
      spot?: boolean;
      futures?: boolean;
      unified?: boolean;
      settle: FuturesSettle;
    },
  ) {
    const detail = await this.detail();
    const report = auditDetail(detail, policy);
    const problems = [...report.problems];
    let permissions: ReturnType<typeof auditKey> | undefined;
    if (options.permissions) {
      const keys = await this.mainKeys();
      const matches = keys.filter((k) =>
        sameKey(record(k)?.key, this.credentials.apiKey),
      );
      if (matches.length !== 1)
        throw new GateioCheckError(
          "Could not identify exactly one matching main account key. Check the key in Gate.io API Management.",
        );
      const match = record(matches[0]);
      if (uid(match?.user_id) !== uid(detail.user_id))
        throw new GateioCheckError(
          "The matching API key belongs to a different Gate.io account.",
        );
      permissions = auditKey(matches[0], policy, "main");
      for (const problem of permissions.problems)
        if (!problems.includes(problem)) problems.push(problem);
    }
    const access: Record<string, unknown> = {};
    if (options.spot) {
      const accounts = list(
        await this.client.getSpotAccounts(),
        "Spot account list",
      );
      for (const a of accounts)
        if (typeof record(a)?.currency !== "string")
          return invalid("Spot account list");
      access.spot = { balances: accounts.length };
    }
    if (options.futures) {
      const account = record(
        await this.client.getFuturesAccount({ settle: options.settle }),
      );
      if (!account || typeof account.currency !== "string")
        return invalid("Futures account");
      access.futures = { settle: options.settle, accessible: true };
    }
    if (options.unified) {
      const account = record(await this.client.getUnifiedAccountInfo());
      if (!account || !record(account.balances))
        return invalid("unified account");
      access.unified = {
        mode:
          typeof account.mode === "string" &&
          [
            "classic",
            "multi_currency",
            "portfolio",
            "single_currency",
          ].includes(account.mode)
            ? account.mode
            : "unknown",
        balances: Object.keys(record(account.balances) ?? {}).length,
      };
    }
    return {
      detail,
      report: {
        mode: report.mode,
        whitelistedAddresses: report.whitelistedAddresses,
        restrictedPairs: report.restrictedPairs,
        ...(permissions
          ? {
              permissions: permissions.permissions,
              readOnly: permissions.readOnly,
              lastAccess: permissions.lastAccess,
            }
          : {}),
        ...access,
        problems,
        notices: [...new Set([...report.notices, ...(permissions?.notices ?? [])])],
      },
    };
  }
}

export interface PrivateStream {
  on(
    event: "response" | "exception" | "reconnect",
    listener: (message: any) => void,
  ): unknown;
  subscribe(topic: "spot.balances", key: "spotV4"): unknown;
  closeAll(force?: boolean): void;
}

export async function checkStream(
  credentials: Credentials,
  testnet: boolean,
  timeoutMs = 15_000,
  factory?: () => PrivateStream,
): Promise<{ privateStream: string; problems: string[] }> {
  const logger = { trace: () => {}, info: () => {}, error: () => {} };
  const ws: PrivateStream =
    factory?.() ??
    new WebsocketClient({ ...credentials, useTestnet: testnet }, logger);
  try {
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => {
        fail(
          new GateioCheckError(
            "Timed out waiting for the private WebSocket subscription.",
          ),
        );
      }, timeoutMs);
      const finish = (error?: GateioCheckError) => {
        clearTimeout(timer);
        if (error) fail(error);
        else done();
      };
      ws.on("response", (message: unknown) => {
        const event = record(message);
        if (event?.channel !== "spot.balances" || event.event !== "subscribe")
          return;
        if (event.error || record(event.result)?.status !== "success")
          finish(
            new GateioCheckError(
              "Gate.io rejected the private WebSocket subscription. Check the key and its Spot read permission.",
            ),
          );
        else finish();
      });
      ws.on("exception", () => {
        finish(
          new GateioCheckError(
            "Private WebSocket error. Check the key, secret, environment and IP whitelist.",
          ),
        );
      });
      ws.on("reconnect", () => {
        finish(
          new GateioCheckError(
            "The private WebSocket disconnected before confirming the subscription.",
          ),
        );
      });
      try {
        ws.subscribe("spot.balances", "spotV4");
      } catch {
        finish(
          new GateioCheckError(
            "Could not subscribe to the private WebSocket stream.",
          ),
        );
      }
    });
  } finally {
    ws.closeAll(true);
  }
  return { privateStream: "subscribed", problems: [] };
}

const commands = [
  "clock",
  "local",
  "check",
  "inventory",
  "subaccounts",
  "rotate",
  "stream",
];
const usage =
  "Usage: gateio-api-key.mts <clock|local|check|inventory|subaccounts|rotate|stream> " +
  "[--permissions] [--spot] [--futures] [--unified] [--settle usdt|btc] [--allow spot,futures]";

export interface Result {
  output: unknown;
  failed: boolean;
}

function positiveId(value: unknown): number {
  const id = uid(value);
  const n = Number(id);
  if (!id || !Number.isSafeInteger(n)) return invalid("account identifier");
  return n;
}

export async function run(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  transport?: Transport,
  streamFactory?: () => PrivateStream,
): Promise<Result> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        permissions: { type: "boolean" },
        spot: { type: "boolean" },
        futures: { type: "boolean" },
        unified: { type: "boolean" },
        settle: { type: "string" },
        allow: { type: "string" },
      },
    });
  } catch {
    throw new GateioCheckError(usage);
  }
  const { values, positionals } = parsed;
  const command = positionals[0];
  if (positionals.length !== 1 || !command || !commands.includes(command))
    throw new GateioCheckError(usage);
  const isCheck = command === "check" || command === "rotate";
  if (
    !isCheck &&
    (values.permissions || values.spot || values.futures || values.unified)
  )
    throw new GateioCheckError(
      "--permissions, --spot, --futures and --unified are available for check and rotate.",
    );
  if (values.settle !== undefined && !values.futures)
    throw new GateioCheckError("--settle requires --futures.");
  const settle = values.settle ?? "usdt";
  if (settle !== "usdt" && settle !== "btc")
    throw new GateioCheckError("--settle must be usdt or btc.");
  if (
    values.allow !== undefined &&
    ((isCheck && !values.permissions) ||
      ["clock", "local", "stream"].includes(command))
  )
    throw new GateioCheckError(
      "--allow requires inventory, subaccounts, or check or rotate with --permissions.",
    );

  const allowed =
    values.allow === undefined
      ? []
      : [...new Set(values.allow.split(",").map((p) => p.trim()))];
  if (allowed.some((p) => !trading.includes(p)))
    throw new GateioCheckError(
      "--allow accepts only " + trading.join(", ") + ".",
    );
  const testnet = readTestnet(env);
  const environment = testnet ? "testnet" : "live";
  const result = (
    output: Record<string, unknown>,
    problems: string[],
  ): Result => ({
    output: { environment, ...output },
    failed: problems.length > 0,
  });

  const policy: Policy = { allowed };
  if (env.GATEIO_EXPECTED_IPS !== undefined) {
    const ips = parseIps(env.GATEIO_EXPECTED_IPS);
    if (!ips)
      throw new GateioCheckError(
        "GATEIO_EXPECTED_IPS must contain comma-separated individual IP addresses.",
      );
    policy.expectedIps = ips;
  }
  if (env.GATEIO_EXPECTED_UID !== undefined) {
    if (!uid(env.GATEIO_EXPECTED_UID))
      throw new GateioCheckError(
        "GATEIO_EXPECTED_UID must be a positive integer.",
      );
    policy.expectedUid = env.GATEIO_EXPECTED_UID;
  }

  if (command === "clock") {
    const client = new RestClient(
      {
        useTestnet: testnet,
        ...(transport ? { customFetchFn: transport } : {}),
      },
      { timeout: 10_000 },
    );
    const before = Date.now();
    const server = record(await client.getServerTime())?.server_time;
    const after = Date.now();
    if (typeof server !== "number" || !Number.isFinite(server) || server <= 0)
      return invalid("server time");
    const differenceMs = Math.round(server - (before + after) / 2);
    const problems =
      Math.abs(differenceMs) >= 5_000
        ? ["Synchronise the server clock before sending signed requests."]
        : [];
    return result({ differenceMs, problems }, problems);
  }

  const credentials = loadCredentials(env, false);
  const replacement =
    command === "rotate" ? loadCredentials(env, true) : undefined;
  if (
    replacement &&
    (replacement.apiKey === credentials.apiKey ||
      replacement.apiSecret === credentials.apiSecret)
  )
    throw new GateioCheckError(
      "The replacement must be a newly created key with a different API key and secret.",
    );
  if (command === "local")
    return result(
      {
        credentials: "present",
        whitelistedAddresses: policy.expectedIps?.length ?? null,
      },
      [],
    );

  if (command === "stream") {
    const stream = await checkStream(
      credentials,
      testnet,
      15_000,
      streamFactory,
    );
    return result({ ...stream }, stream.problems);
  }

  const client = new KeyClient(credentials, testnet, transport);
  if (command === "check") {
    const checked = await client.check(policy, {
      permissions: values.permissions ?? false,
      spot: values.spot ?? false,
      futures: values.futures ?? false,
      unified: values.unified ?? false,
      settle,
    });
    return result(checked.report, checked.report.problems);
  }

  if (command === "rotate" && replacement) {
    const current = await client.detail();
    const next = new KeyClient(replacement, testnet, transport);
    const nextDetail = await next.detail();
    if (uid(current.user_id) !== uid(nextDetail.user_id))
      throw new GateioCheckError(
        "The replacement key belongs to a different Gate.io account.",
      );
    const checked = await next.check(policy, {
      permissions: values.permissions ?? false,
      spot: values.spot ?? false,
      futures: values.futures ?? false,
      unified: values.unified ?? false,
      settle,
    });
    return result(
      {
        replacement: checked.report,
        sameAccount: true,
        ready: checked.report.problems.length === 0,
      },
      checked.report.problems,
    );
  }

  if (command === "inventory") {
    const keys = await client.mainKeys();
    const reports = keys.map((key, index) => ({
      index: index + 1,
      current: sameKey(record(key)?.key, credentials.apiKey),
      ...auditKey(key, policy, "main"),
    }));
    const problems = reports.flatMap((r) =>
      r.problems.map((p) => "Key " + r.index + ": " + p),
    );
    return result({ keys: reports, problems }, problems);
  }

  if (command === "subaccounts") {
    if (policy.expectedUid) {
      const detail = await client.detail();
      if (uid(detail.user_id) !== policy.expectedUid)
        throw new GateioCheckError(
          "The key belongs to a different Gate.io account.",
        );
    }
    const subs = list(await client.client.getSubAccounts(), "sub-account list");
    const reports = [];
    const problems: string[] = [];
    for (const [index, value] of subs.entries()) {
      const id = positiveId(record(value)?.user_id);
      const keys = list(
        await client.client.getSubAccountApiKeys({ user_id: id }),
        "sub-account key list",
      );
      const audited = keys.map((key, keyIndex) => {
        const report = auditKey(
          key,
          { ...policy, expectedUid: String(id) },
          "subaccount",
        );
        return { index: keyIndex + 1, ...report };
      });
      for (const report of audited)
        for (const problem of report.problems)
          problems.push(
            "Sub-account " +
              (index + 1) +
              ", key " +
              report.index +
              ": " +
              problem,
          );
      reports.push({ index: index + 1, keys: audited });
    }
    return result({ subaccounts: reports, problems }, problems);
  }
  throw new GateioCheckError(usage);
}

async function main() {
  try {
    const result = await run(process.argv.slice(2));
    console.log(JSON.stringify(result.output, null, 2));
    process.exitCode = result.failed ? 1 : 0;
  } catch (error) {
    console.error(describeError(error));
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
)
  await main();
