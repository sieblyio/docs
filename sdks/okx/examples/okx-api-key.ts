import { isIP } from "node:net";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  RestClient,
  WebsocketClient,
  type APICredentials,
  type APIMarket,
  type AccountConfiguration,
  type RestClientOptions,
} from "okx-api";

export type Environment = "demo" | "live";
export type Profile = "read-only" | "trade";
export type Transport = RestClientOptions["customFetchFn"];

export interface Connection {
  environment: Environment;
  market: APIMarket;
}

const advice = new Map<string, string>([
  ["50011", "Rate limit reached. Wait before running the check again."],
  ["50100", "The API key is frozen. Review the key and account in OKX."],
  [
    "50101",
    "The API key does not match the environment. Use a demo key with demo trading and a live key with live trading.",
  ],
  ["50102", "The request timestamp expired. Synchronise the server clock."],
  ["50103", "The API key is missing. Check the API key variable."],
  ["50104", "The passphrase is missing. Check the passphrase variable."],
  [
    "50105",
    "The passphrase is incorrect. Use the passphrase chosen for this API key, not your account password.",
  ],
  ["50106", "The signature is missing. Check the API secret."],
  [
    "50110",
    "The request IP address is not in the key whitelist. Check the server outbound IP address.",
  ],
  ["50111", "The API key is invalid. Check the API key variable."],
  ["50112", "The request timestamp is invalid. Synchronise the server clock."],
  [
    "50113",
    "The signature is invalid. Use the secret issued with this API key and remove accidental whitespace.",
  ],
  ["50114", "Authorisation failed. Check the key and its permissions."],
  [
    "50119",
    "The API key does not exist in this region. Check the region and whether the key was deleted.",
  ],
  [
    "50030",
    "You do not have permission for this request. Check the key permissions and account.",
  ],
]);

export class OkxCheckError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function apiError(code: string): OkxCheckError {
  return new OkxCheckError(
    "OKX " +
      code +
      ": " +
      (advice.get(code) ??
        "The request failed. See the OKX API error reference."),
    code,
  );
}

export function describeError(error: unknown): string {
  if (error instanceof OkxCheckError) return error.message;
  const outer = record(error);
  const body = record(record(outer?.response)?.data) ?? outer;
  const code = body?.code;
  if (
    (typeof code === "string" || typeof code === "number") &&
    /^\d{5}$/.test(String(code))
  ) {
    return apiError(String(code)).message;
  }
  if (typeof error === "string") {
    const http = /status code (\d{3})/.exec(error);
    if (http?.[1]) {
      return (
        "OKX returned HTTP " +
        http[1] +
        ". Check regional access or reduce the request rate."
      );
    }
  }
  return "The OKX request failed. Check the network connection, credentials, region and environment.";
}

function credentialNames(environment: Environment, replacement = false) {
  const prefix =
    (environment === "demo" ? "OKX_DEMO" : "OKX") + (replacement ? "_NEW" : "");
  return {
    apiKey: prefix + "_API_KEY",
    apiSecret: prefix + "_API_SECRET",
    apiPass: prefix + "_API_PASSPHRASE",
  };
}

export function loadCredentials(
  environment: Environment,
  replacement = false,
  env: NodeJS.ProcessEnv = process.env,
): APICredentials {
  const names = credentialNames(environment, replacement);
  const read = (name: string): string => {
    const value = env[name];
    if (!value) throw new OkxCheckError("Set " + name + ".");
    if (value.trim() !== value) {
      throw new OkxCheckError(
        "Remove leading or trailing whitespace from " + name + ".",
      );
    }
    return value;
  };
  const credentials: APICredentials = {
    apiKey: read(names.apiKey),
    apiSecret: read(names.apiSecret),
    apiPass: read(names.apiPass),
  };
  if (environment === "demo") {
    const liveKeys = [env.OKX_API_KEY, env.OKX_NEW_API_KEY];
    if (liveKeys.includes(credentials.apiKey)) {
      throw new OkxCheckError(
        "The demo API key is the same as a live API key. Create a separate key in OKX Demo Trading.",
      );
    }
  }
  return credentials;
}

export function restClient(
  connection: Connection,
  credentials?: APICredentials,
  transport?: Transport,
): RestClient {
  return new RestClient(
    {
      market: connection.market,
      demoTrading: connection.environment === "demo",
      ...(credentials ?? {}),
      ...(transport ? { customFetchFn: transport } : {}),
    },
    transport ? {} : { timeout: 15_000 },
  );
}

function list(value: string): string[] {
  return value
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export interface KeyReport {
  readOnly: boolean;
  subaccount: boolean;
  permissions: string[];
  whitelistedAddresses: number;
  accountMode: string;
  positionMode: string;
  problems: string[];
}

const accountModes = new Map<string, string>([
  ["1", "Spot mode"],
  ["2", "Futures mode"],
  ["3", "Multi-currency margin mode"],
  ["4", "Portfolio margin mode"],
]);

const positionModes = new Map<string, string>([
  ["net_mode", "Net mode"],
  ["long_short_mode", "Long/short mode"],
]);

export function auditKey(
  info: AccountConfiguration,
  profile: Profile,
  expectedIps: string[] = [],
): KeyReport {
  const problems: string[] = [];
  const permissions = list(typeof info.perm === "string" ? info.perm : "");
  const ips = list(typeof info.ip === "string" ? info.ip : "");
  const allowed =
    profile === "trade"
      ? new Set(["read_only", "trade"])
      : new Set(["read_only"]);

  if (!permissions.includes("read_only")) {
    problems.push("OKX did not report Read permission for this key.");
  }
  if (profile === "trade" && !permissions.includes("trade")) {
    problems.push("The trade profile requires Trade permission.");
  }
  for (const permission of permissions) {
    if (!allowed.has(permission)) {
      problems.push(
        "Permission " +
          permission +
          " is not allowed by the " +
          profile +
          " profile.",
      );
    }
  }
  if (ips.length === 0) {
    problems.push(
      "The key has no IP whitelist. Bind it to your server IP addresses.",
    );
  } else if (
    ips.some((ip) => isIP(ip) === 0 || ip === "0.0.0.0" || ip === "::")
  ) {
    problems.push(
      "The IP whitelist contains an unrestricted or unexpected entry.",
    );
  }
  if (expectedIps.length > 0) {
    const actual = new Set(ips.map(normaliseIp));
    const expected = new Set(expectedIps.map(normaliseIp));
    if (
      [...actual].some((ip) => !expected.has(ip)) ||
      [...expected].some((ip) => !actual.has(ip))
    ) {
      problems.push("The key IP whitelist does not match OKX_EXPECTED_IPS.");
    }
  }
  return {
    readOnly: permissions.length === 1 && permissions[0] === "read_only",
    subaccount: Boolean(info.mainUid && info.uid && info.mainUid !== info.uid),
    permissions,
    whitelistedAddresses: ips.length,
    accountMode: accountModes.get(info.acctLv) ?? "Unknown",
    positionMode: positionModes.get(info.posMode) ?? "Unknown",
    problems,
  };
}

function normaliseIp(ip: string): string {
  if (isIP(ip) === 6) return new URL("http://[" + ip + "]").hostname;
  return ip;
}

export async function inspectKey(
  client: RestClient,
  profile: Profile,
  expectedIps: string[] = [],
): Promise<{ info: AccountConfiguration; report: KeyReport }> {
  const result = await client.getAccountConfiguration();
  const info = Array.isArray(result) ? result[0] : undefined;
  if (!info) {
    throw new OkxCheckError("OKX returned no account configuration.");
  }
  return { info, report: auditKey(info, profile, expectedIps) };
}

export async function checkStream(
  connection: Connection,
  credentials: APICredentials,
  timeoutMs = 15_000,
) {
  const ws = new WebsocketClient(
    {
      accounts: [credentials],
      market: connection.market,
      demoTrading: connection.environment === "demo",
    },
    { trace: () => {}, info: () => {}, error: () => {} },
  );
  try {
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => {
        fail(
          new OkxCheckError(
            "Timed out waiting for the private WebSocket subscription.",
          ),
        );
      }, timeoutMs);
      const finish = (error?: OkxCheckError) => {
        clearTimeout(timer);
        if (error) fail(error);
        else done();
      };
      ws.on("response", (message: unknown) => {
        const event = record(message);
        const arg = record(event?.arg);
        if (event?.event === "subscribe" && arg?.channel === "account") {
          finish();
        }
      });
      ws.on("exception", (message: unknown) => {
        const event = record(message);
        const code = event?.code;
        if (
          (typeof code === "string" || typeof code === "number") &&
          /^\d{5}$/.test(String(code))
        ) {
          finish(
            new OkxCheckError(
              "Private WebSocket error " +
                String(code) +
                ". Check the key, passphrase, secret, IP whitelist, region and environment.",
              String(code),
            ),
          );
        } else {
          finish(
            new OkxCheckError(
              "Private WebSocket error. Check the key, passphrase, secret, IP whitelist, region and environment.",
            ),
          );
        }
      });
      try {
        void Promise.all(ws.subscribe([{ channel: "account" }], true)).catch(
          () => {
            finish(
              new OkxCheckError(
                "Could not subscribe to the private WebSocket stream.",
              ),
            );
          },
        );
      } catch {
        finish(
          new OkxCheckError(
            "Could not subscribe to the private WebSocket stream.",
          ),
        );
      }
    });
  } finally {
    ws.closeAll(true);
  }
  return {
    ...connection,
    privateStream: "subscribed",
    problems: [] as string[],
  };
}

const markets: APIMarket[] = ["GLOBAL", "OPENAPI_GLOBAL", "EEA", "US"];

function isMarket(value: string): value is APIMarket {
  return (markets as string[]).includes(value);
}

export async function run(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  transport?: Transport,
): Promise<{ output: unknown; failed: boolean }> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        env: { type: "string", default: "demo" },
        market: { type: "string" },
        profile: { type: "string", default: "read-only" },
        balances: { type: "boolean", default: false },
        subaccount: { type: "boolean", default: false },
      },
    });
  } catch {
    throw new OkxCheckError(
      "Invalid command options. Use clock, check, rotate, subaccounts or stream.",
    );
  }
  const { values, positionals } = parsed;
  const command = positionals[0] ?? "clock";
  if (
    positionals.length > 1 ||
    !["clock", "check", "rotate", "subaccounts", "stream"].includes(command)
  ) {
    throw new OkxCheckError(
      "Use one command: clock, check, rotate, subaccounts or stream.",
    );
  }
  const environment = values.env;
  if (environment !== "demo" && environment !== "live") {
    throw new OkxCheckError("--env must be demo or live.");
  }
  const market = (values.market ?? env.OKX_MARKET ?? "GLOBAL").toUpperCase();
  if (!isMarket(market)) {
    throw new OkxCheckError(
      "Set the market to GLOBAL, OPENAPI_GLOBAL, EEA or US.",
    );
  }
  const profile = values.profile;
  if (profile !== "read-only" && profile !== "trade") {
    throw new OkxCheckError("--profile must be read-only or trade.");
  }
  if (values.balances && command !== "check") {
    throw new OkxCheckError("--balances is available only with check.");
  }
  if (values.subaccount && !["check", "rotate", "stream"].includes(command)) {
    throw new OkxCheckError(
      "--subaccount is available only with check, rotate or stream.",
    );
  }
  const expectedIps = list(env.OKX_EXPECTED_IPS ?? "");
  if (
    expectedIps.some((ip) => isIP(ip) === 0 || ip === "0.0.0.0" || ip === "::")
  ) {
    throw new OkxCheckError(
      "OKX_EXPECTED_IPS must contain specific IPv4 or IPv6 addresses.",
    );
  }

  const connection: Connection = { environment, market };
  if (command === "clock") {
    const client = restClient(connection, undefined, transport);
    const before = Date.now();
    const server = await client.getServerTime();
    const after = Date.now();
    const differenceMs = Math.round(server - (before + after) / 2);
    const problems =
      Math.abs(differenceMs) >= 5_000
        ? [
            "The local clock differs from OKX by at least 5 seconds. Synchronise it with NTP.",
          ]
        : [];
    return {
      output: {
        ...connection,
        serverTime: new Date(server).toISOString(),
        differenceMs,
        roundTripMs: after - before,
        problems,
      },
      failed: problems.length > 0,
    };
  }

  const credentials = loadCredentials(environment, false, env);
  const client = restClient(connection, credentials, transport);

  const requireSubaccount = (report: KeyReport) => {
    if (values.subaccount && !report.subaccount) {
      report.problems.push(
        "This key does not belong to a subaccount. Use credentials created under the intended subaccount.",
      );
    }
  };

  if (command === "subaccounts") {
    const main = await inspectKey(client, profile, expectedIps);
    if (main.report.subaccount) {
      throw new OkxCheckError(
        "Listing subaccounts requires a key from the main account.",
      );
    }
    const subs = await client.getSubAccountList({ limit: "100" });
    return {
      output: {
        ...connection,
        profile,
        mainKey: main.report,
        subaccounts: subs.map((sub) => ({
          name: sub.subAcct,
          enabled: sub.enable,
          twoFactorEnabled: sub.gAuth,
        })),
        ...(subs.length === 100
          ? {
              note: "OKX returned 100 subaccounts. There may be more; review the full list in OKX.",
            }
          : {}),
        problems: main.report.problems,
      },
      failed: main.report.problems.length > 0,
    };
  }

  if (command === "rotate") {
    const nextCredentials = loadCredentials(environment, true, env);
    if (nextCredentials.apiKey === credentials.apiKey) {
      throw new OkxCheckError(
        "The replacement API key is the same as the current API key.",
      );
    }
    const current = await inspectKey(client, profile, expectedIps);
    const nextClient = restClient(connection, nextCredentials, transport);
    const next = await inspectKey(nextClient, profile, expectedIps);
    requireSubaccount(next.report);
    if (
      !current.info.uid ||
      !next.info.uid ||
      current.info.uid !== next.info.uid
    ) {
      next.report.problems.push(
        "The current and replacement keys do not belong to the same account.",
      );
    }
    return {
      output: {
        ...connection,
        profile,
        currentProblems: current.report.problems,
        replacement: next.report,
        addedPermissions: next.report.permissions.filter(
          (permission) => !current.report.permissions.includes(permission),
        ),
        removedPermissions: current.report.permissions.filter(
          (permission) => !next.report.permissions.includes(permission),
        ),
      },
      failed: next.report.problems.length > 0,
    };
  }

  const { report } = await inspectKey(client, profile, expectedIps);
  requireSubaccount(report);

  if (command === "stream") {
    if (report.problems.length > 0) {
      return {
        output: {
          ...connection,
          profile,
          ...report,
          privateStream: "not checked",
        },
        failed: true,
      };
    }
    return {
      output: await checkStream(connection, credentials),
      failed: false,
    };
  }

  if (values.balances) {
    await client.getBalance();
    await client.getBalances();
  }
  return {
    output: {
      ...connection,
      profile,
      ...report,
      ...(values.balances
        ? { tradingBalanceAccess: true, fundingBalanceAccess: true }
        : {}),
    },
    failed: report.problems.length > 0,
  };
}

async function main() {
  try {
    const { output, failed } = await run(process.argv.slice(2));
    console.log(JSON.stringify(output, null, 2));
    if (failed) process.exitCode = 2;
  } catch (error) {
    console.error(describeError(error));
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  void main();
}
