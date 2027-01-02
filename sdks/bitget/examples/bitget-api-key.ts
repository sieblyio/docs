import { isIP } from "node:net";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  RestClientV2,
  RestClientV3,
  WebsocketClientV2,
  WebsocketClientV3,
  WS_KEY_MAP,
  type AccountInfoV3,
  type AccountPermissionV3,
  type APIResponse,
  type RestClientOptions,
  type SpotAccountInfoV2,
} from "bitget-api";

export type Account = "uta" | "classic";
export type Environment = "live" | "demo";
export type Profile = "read-only" | "trade";
export type Product = "spot" | "futures" | "spot-futures";
export type Transport = NonNullable<RestClientOptions["customFetchFn"]>;

export interface Credentials {
  apiKey: string;
  apiSecret: string;
  apiPass: string;
}

export interface Connection {
  account: Account;
  environment: Environment;
}

export interface Policy {
  profile: Profile;
  product?: Product;
  management?: boolean;
  expectedIps?: string[];
  expectedUid?: string;
  subaccount?: boolean;
}

export interface KeyReport {
  readOnly: boolean;
  subaccount: boolean;
  permissions: string[];
  whitelistedAddresses: number;
  problems: string[];
}

const advice = new Map<string, string>([
  ["40001", "The API key is missing. Check the API key variable."],
  ["40002", "The API secret is missing. Check the API secret variable."],
  ["40003", "The signature is missing. Check the API secret."],
  [
    "40006",
    "The API key is invalid. Check the API key, environment and whether the key was deleted.",
  ],
  ["40008", "The request timestamp expired. Synchronise the server clock."],
  [
    "40009",
    "The signature is invalid. Use the secret issued with this API key.",
  ],
  [
    "40084",
    "This account uses Classic mode. Run the check with --account classic.",
  ],
  [
    "25245",
    "This account is not in Unified Trading Account mode. Select the account family that matches your Bitget account.",
  ],
  ["429", "Rate limit reached. Wait before running the check again."],
]);

export class BitgetCheckError extends Error {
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

function numericCode(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const code = String(value);
  return /^\d{3,6}$/.test(code) ? code : undefined;
}

function apiError(code: string): BitgetCheckError {
  return new BitgetCheckError(
    "Bitget " +
      code +
      ": " +
      (advice.get(code) ??
        "The request failed. Check the API key, secret, passphrase, IP whitelist, permissions, account family and environment."),
    code,
  );
}

export function describeError(error: unknown): string {
  if (error instanceof BitgetCheckError) return error.message;
  const outer = record(error);
  const body = record(outer?.body);
  const code =
    numericCode(body?.code) ??
    numericCode(record(record(outer?.response)?.data)?.code) ??
    numericCode(outer?.code);
  if (code) return apiError(code).message;
  return "The Bitget request failed. Check the network connection, credentials, IP whitelist, account family and environment.";
}

function dataOf<T>(response: APIResponse<T>): T {
  const value = record(response);
  if (!value)
    throw new BitgetCheckError("Bitget returned an invalid response.");
  if (response.code !== "00000") {
    const code = numericCode(response.code);
    throw code
      ? apiError(code)
      : new BitgetCheckError("Bitget returned an invalid response.");
  }
  if (response.data === null || response.data === undefined) {
    throw new BitgetCheckError("Bitget returned no data.");
  }
  return response.data;
}

export function loadCredentials(
  environment: Environment,
  replacement = false,
  env: NodeJS.ProcessEnv = process.env,
): Credentials {
  const prefix =
    (environment === "demo" ? "BITGET_DEMO" : "BITGET") +
    (replacement ? "_NEW" : "");
  const read = (suffix: string): string => {
    const name = prefix + "_" + suffix;
    const value = env[name];
    if (!value) throw new BitgetCheckError("Set " + name + ".");
    if (value.trim() !== value) {
      throw new BitgetCheckError(
        "Remove leading or trailing whitespace from " + name + ".",
      );
    }
    if (/[\r\n\x00-\x1f\x7f]/.test(value)) {
      throw new BitgetCheckError(name + " contains a control character.");
    }
    if (/^your[_-]/.test(value)) {
      throw new BitgetCheckError(
        "Replace the placeholder value in " + name + ".",
      );
    }
    return value;
  };
  const credentials: Credentials = {
    apiKey: read("API_KEY"),
    apiSecret: read("API_SECRET"),
    apiPass: read("API_PASSPHRASE"),
  };
  if (environment === "demo") {
    if (
      [env.BITGET_API_KEY, env.BITGET_NEW_API_KEY].includes(
        credentials.apiKey,
      ) ||
      [env.BITGET_API_SECRET, env.BITGET_NEW_API_SECRET].includes(
        credentials.apiSecret,
      )
    ) {
      throw new BitgetCheckError(
        "Demo credentials reuse a live credential. Create a separate key in Bitget Demo mode.",
      );
    }
  }
  return credentials;
}

function clientOptions(
  connection: Connection,
  credentials?: Credentials,
  transport?: Transport,
): RestClientOptions {
  return {
    demoTrading: connection.environment === "demo",
    ...(credentials ?? {}),
    ...(transport ? { customFetchFn: transport } : {}),
  };
}

function validIp(ip: string): boolean {
  const family = isIP(ip);
  if (!family || ip.includes("%")) return false;
  const n = normaliseIp(ip);
  return n !== "0.0.0.0" && n !== "[::]" && n !== "[::ffff:0:0]";
}

function normaliseIp(ip: string): string {
  if (isIP(ip) === 6) return new URL("http://[" + ip + "]").hostname;
  return ip;
}

export function parseIps(value: string): string[] {
  if (value.trim() === "") return [];
  return value.split(/[,\s]+/).map((item) => item.trim());
}

const utaKnown: readonly AccountPermissionV3[] = [
  "uta_mgt",
  "uta_trade",
  "withdraw",
  "copy_futures_position",
  "copy_futures_order",
];

const classicRead = [
  "coor",
  "cpor",
  "stor",
  "smor",
  "ttor",
  "wtor",
  "taxr",
  "chor",
  "p2pr",
  "pllr",
];
const classicKnown = [
  ...classicRead,
  "coow",
  "cpow",
  "stow",
  "smow",
  "ttow",
  "wtow",
  "wwow",
  "chow",
  "p2pw",
  "p2p",
  "pllw",
  "taxw",
];

interface Metadata {
  userId: string;
  parentId: string | number;
  ips: string;
  permissions: string[];
}

function commonAudit(
  info: Metadata,
  policy: Policy,
  allowed: Set<string>,
  known: readonly string[],
  problems: string[],
): KeyReport {
  const permissions = Array.isArray(info.permissions) ? info.permissions : [];
  if (!Array.isArray(info.permissions) || info.permissions.length === 0) {
    problems.push("Bitget did not report any permissions for this key.");
  }
  for (const permission of permissions) {
    if (typeof permission !== "string" || !known.includes(permission)) {
      problems.push(
        "The key has an unrecognised permission. Review it in Bitget.",
      );
    } else if (!allowed.has(permission)) {
      problems.push(
        "Permission " +
          permission +
          " is not allowed by the " +
          policy.profile +
          " profile.",
      );
    }
  }

  const rawIps = info.ips;
  const ips = typeof rawIps === "string" ? parseIps(rawIps) : [];
  if (typeof rawIps !== "string") {
    problems.push("Bitget did not report the IP whitelist for this key.");
  } else if (ips.length === 0) {
    problems.push(
      "The key has no IP whitelist. Bind it to your server IP addresses.",
    );
  } else {
    const emptyEntry = rawIps.split(",").some((part) => part.trim() === "");
    if (emptyEntry || ips.some((ip) => !validIp(ip)) || ips.length > 60) {
      problems.push(
        "The IP whitelist must contain up to 60 specific IPv4 or IPv6 addresses.",
      );
    }
  }

  if (policy.expectedIps && policy.expectedIps.length > 0) {
    const actual = new Set(ips.map(normaliseIp));
    const expected = new Set(policy.expectedIps.map(normaliseIp));
    if (
      actual.size !== expected.size ||
      [...actual].some((ip) => !expected.has(ip))
    ) {
      problems.push("The key IP whitelist does not match BITGET_EXPECTED_IPS.");
    }
  }

  const userId =
    typeof info.userId === "string" || typeof info.userId === "number"
      ? String(info.userId)
      : "";
  if (!userId) problems.push("Bitget did not report the account for this key.");
  if (policy.expectedUid && userId !== policy.expectedUid) {
    problems.push(
      "The key does not belong to the account in BITGET_EXPECTED_UID.",
    );
  }

  const parent =
    typeof info.parentId === "string" || typeof info.parentId === "number"
      ? String(info.parentId)
      : "";
  const subaccount = parent !== "" && parent !== "0";
  if (policy.subaccount && !subaccount) {
    problems.push(
      "This key does not belong to a sub-account. Use credentials from the intended sub-account.",
    );
  }

  const safe = permissions.filter(
    (permission) =>
      typeof permission === "string" && known.includes(permission),
  );
  return {
    readOnly: false,
    subaccount,
    permissions: [...new Set(safe)],
    whitelistedAddresses: ips.length,
    problems: [...new Set(problems)],
  };
}

export function auditUnified(info: AccountInfoV3, policy: Policy): KeyReport {
  const problems: string[] = [];
  const mode = String(info.permType).replace(/[_-]/g, "");
  if (mode !== "readonly" && mode !== "readandwrite") {
    problems.push("Bitget reported an unrecognised permission mode.");
  }
  if (policy.profile === "read-only" && mode !== "readonly") {
    problems.push("The read-only profile requires a read-only Bitget API key.");
  }
  if (policy.profile === "trade" && mode !== "readandwrite") {
    problems.push(
      "The trade profile requires a read and write Bitget API key.",
    );
  }
  const permissions = info.permissions;
  const allowed = new Set<string>();
  if (policy.profile === "read-only") {
    allowed.add("uta_mgt");
    allowed.add("uta_trade");
  } else {
    allowed.add("uta_trade");
    if (policy.management) allowed.add("uta_mgt");
    if (!Array.isArray(permissions) || !permissions.includes("uta_trade")) {
      problems.push("The trade profile requires the uta_trade permission.");
    }
  }
  const report = commonAudit(
    { ...info, permissions },
    policy,
    allowed,
    utaKnown,
    problems,
  );
  report.readOnly =
    mode === "readonly" &&
    Array.isArray(permissions) &&
    permissions.length > 0 &&
    permissions.every((p) => p === "uta_mgt" || p === "uta_trade");
  return report;
}

export function auditClassic(
  info: SpotAccountInfoV2,
  policy: Policy,
): KeyReport {
  const problems: string[] = [];
  const permissions = info.authorities;
  const allowed = new Set(classicRead);
  if (policy.profile === "trade") {
    const product = policy.product ?? "spot";
    const has = (p: string) =>
      Array.isArray(permissions) && permissions.includes(p);
    if (product === "spot" || product === "spot-futures") {
      allowed.add("stow");
      if (!has("stow")) {
        problems.push(
          "The trade profile requires Classic Spot write permission (stow).",
        );
      }
    }
    if (product === "futures" || product === "spot-futures") {
      allowed.add("coow");
      allowed.add("cpow");
      if (!has("coow") && !has("cpow")) {
        problems.push(
          "The trade profile requires Classic futures write permission (coow or cpow).",
        );
      }
    }
  }
  const report = commonAudit(
    { ...info, permissions },
    policy,
    allowed,
    classicKnown,
    problems,
  );
  report.readOnly =
    Array.isArray(permissions) &&
    permissions.length > 0 &&
    permissions.every((p) => classicRead.includes(p));
  return report;
}

export class KeyClient {
  readonly connection: Connection;
  readonly unified: RestClientV3 | undefined;
  readonly classic: RestClientV2 | undefined;

  constructor(
    connection: Connection,
    credentials?: Credentials,
    transport?: Transport,
  ) {
    this.connection = connection;
    const options = clientOptions(connection, credentials, transport);
    if (connection.account === "uta") {
      this.unified = new RestClientV3(options, { timeout: 15_000 });
    } else {
      this.classic = new RestClientV2(options, { timeout: 15_000 });
    }
  }

  async time(): Promise<string> {
    if (this.unified)
      return dataOf(await this.unified.getServerTime()).serverTime;
    if (this.classic)
      return dataOf(await this.classic.getServerTime()).serverTime;
    throw new BitgetCheckError("No Bitget client is configured.");
  }

  async inspect(
    policy: Policy,
  ): Promise<{ userId: string; report: KeyReport }> {
    if (this.unified) {
      const info = dataOf(await this.unified.getAccountInfo());
      if (!record(info) || Array.isArray(info)) {
        throw new BitgetCheckError(
          "Bitget returned invalid account information.",
        );
      }
      return {
        userId: String(info.userId ?? ""),
        report: auditUnified(info, policy),
      };
    }
    if (this.classic) {
      const info = dataOf(await this.classic.getSpotAccount());
      if (!record(info) || Array.isArray(info)) {
        throw new BitgetCheckError(
          "Bitget returned invalid account information.",
        );
      }
      return {
        userId: String(info.userId ?? ""),
        report: auditClassic(info, policy),
      };
    }
    throw new BitgetCheckError("No Bitget client is configured.");
  }

  async balances(): Promise<number> {
    let assets: unknown;
    if (this.unified) {
      const data = dataOf(await this.unified.getBalances());
      assets = record(data)?.assets;
    } else if (this.classic) {
      assets = dataOf(await this.classic.getSpotAccountAssets());
    }
    if (!Array.isArray(assets)) {
      throw new BitgetCheckError(
        "Bitget returned an invalid balance response.",
      );
    }
    return assets.length;
  }
}

export async function checkStream(
  connection: Connection,
  credentials: Credentials,
  timeoutMs = 15_000,
) {
  const options = {
    ...credentials,
    demoTrading: connection.environment === "demo",
  };
  const logger = {
    trace: () => {},
    info: () => {},
    error: () => {},
  };
  const unified =
    connection.account === "uta"
      ? new WebsocketClientV3(options, logger)
      : undefined;
  const classic =
    connection.account === "classic"
      ? new WebsocketClientV2(options, logger)
      : undefined;
  const ws = unified ?? classic;
  if (!ws)
    throw new BitgetCheckError("No Bitget WebSocket client is configured.");
  try {
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => {
        fail(
          new BitgetCheckError(
            "Timed out waiting for the private WebSocket subscription.",
          ),
        );
      }, timeoutMs);
      const finish = (error?: BitgetCheckError) => {
        clearTimeout(timer);
        if (error) fail(error);
        else done();
      };
      ws.on("response", (message: unknown) => {
        const event = record(message);
        const arg = record(event?.arg);
        if (
          event?.event === "subscribe" &&
          arg?.instType === (connection.account === "uta" ? "UTA" : "SPOT")
        ) {
          if (
            (connection.account === "uta" && arg.topic === "account") ||
            (connection.account === "classic" && arg.channel === "account")
          ) {
            finish();
          }
        }
      });
      ws.on("exception", (message: unknown) => {
        const code = numericCode(record(message)?.code);
        finish(
          new BitgetCheckError(
            "Private WebSocket error" +
              (code ? " " + code : "") +
              ". Check the key, secret, passphrase, IP whitelist, account family and environment.",
            code,
          ),
        );
      });
      ws.on("reconnect", () => {
        finish(
          new BitgetCheckError(
            "The private WebSocket disconnected before confirming the subscription.",
          ),
        );
      });
      try {
        const subscribed = unified
          ? unified.subscribe(
              [{ topic: "account", payload: { instType: "UTA" } }],
              WS_KEY_MAP.v3Private,
            )
          : classic!.subscribeTopic("SPOT", "account", "default");
        void Promise.resolve(subscribed).catch(() => {
          finish(
            new BitgetCheckError(
              "Could not subscribe to the private WebSocket stream.",
            ),
          );
        });
      } catch {
        finish(
          new BitgetCheckError(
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

const commands = ["clock", "local", "check", "rotate", "stream"];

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
        account: { type: "string", default: "uta" },
        env: { type: "string", default: "live" },
        profile: { type: "string", default: "read-only" },
        product: { type: "string" },
        management: { type: "boolean", default: false },
        balances: { type: "boolean", default: false },
        subaccount: { type: "boolean", default: false },
      },
    });
  } catch {
    throw new BitgetCheckError(
      "Invalid command options. Use clock, local, check, rotate or stream.",
    );
  }
  const { values, positionals } = parsed;
  const command = positionals[0] ?? "clock";
  if (positionals.length > 1 || !commands.includes(command)) {
    throw new BitgetCheckError(
      "Use one command: clock, local, check, rotate or stream.",
    );
  }
  const account = values.account;
  const environment = values.env;
  const profile = values.profile;
  if (account !== "uta" && account !== "classic") {
    throw new BitgetCheckError("--account must be uta or classic.");
  }
  if (environment !== "live" && environment !== "demo") {
    throw new BitgetCheckError("--env must be live or demo.");
  }
  if (profile !== "read-only" && profile !== "trade") {
    throw new BitgetCheckError("--profile must be read-only or trade.");
  }
  const product = values.product ?? "spot";
  if (
    product !== "spot" &&
    product !== "futures" &&
    product !== "spot-futures"
  ) {
    throw new BitgetCheckError(
      "--product must be spot, futures or spot-futures.",
    );
  }
  const authenticated = ["check", "rotate", "stream"].includes(command);
  if (
    values.product !== undefined &&
    !(account === "classic" && profile === "trade" && authenticated)
  ) {
    throw new BitgetCheckError(
      "--product is available only for Classic checks with --profile trade.",
    );
  }
  if (
    values.management &&
    !(account === "uta" && profile === "trade" && authenticated)
  ) {
    throw new BitgetCheckError(
      "--management is available only for UTA checks with --profile trade.",
    );
  }
  if (values.balances && command !== "check") {
    throw new BitgetCheckError("--balances is available only with check.");
  }
  if (values.subaccount && !authenticated) {
    throw new BitgetCheckError(
      "--subaccount is available only with check, rotate or stream.",
    );
  }

  const connection: Connection = { account, environment };
  if (command === "clock") {
    const client = new KeyClient(connection, undefined, transport);
    const before = Date.now();
    const server = await client.time();
    const after = Date.now();
    const time =
      typeof server === "string" && /^\d+$/.test(server) ? Number(server) : NaN;
    if (
      !Number.isSafeInteger(time) ||
      !Number.isFinite(new Date(time).getTime())
    ) {
      throw new BitgetCheckError("Bitget returned an invalid server time.");
    }
    const differenceMs = Math.round(time - (before + after) / 2);
    const problems =
      Math.abs(differenceMs) >= 5_000
        ? [
            "The local clock differs from Bitget by at least 5 seconds. Synchronise it with NTP.",
          ]
        : [];
    return {
      output: {
        ...connection,
        serverTime: new Date(time).toISOString(),
        differenceMs,
        roundTripMs: after - before,
        problems,
      },
      failed: problems.length > 0,
    };
  }

  const credentials = loadCredentials(environment, false, env);
  if (command === "local") {
    return {
      output: {
        ...connection,
        credentials: "present",
        networkRequests: 0,
        problems: [],
      },
      failed: false,
    };
  }

  const expectedIps = parseIps(env.BITGET_EXPECTED_IPS ?? "");
  if (
    expectedIps.some((ip) => !validIp(ip)) ||
    expectedIps.length > 60 ||
    (env.BITGET_EXPECTED_IPS?.trim() &&
      env.BITGET_EXPECTED_IPS.split(",").some((part) => part.trim() === ""))
  ) {
    throw new BitgetCheckError(
      "BITGET_EXPECTED_IPS must contain up to 60 specific IPv4 or IPv6 addresses.",
    );
  }
  const expectedUid = env.BITGET_EXPECTED_UID;
  if (
    expectedUid !== undefined &&
    expectedUid !== "" &&
    !/^\d+$/.test(expectedUid)
  ) {
    throw new BitgetCheckError(
      "BITGET_EXPECTED_UID must be a numeric Bitget user ID.",
    );
  }
  const policy: Policy = {
    profile,
    product,
    management: values.management,
    expectedIps,
    subaccount: values.subaccount,
    ...(expectedUid ? { expectedUid } : {}),
  };
  const client = new KeyClient(connection, credentials, transport);

  if (command === "rotate") {
    const nextCredentials = loadCredentials(environment, true, env);
    if (
      nextCredentials.apiKey === credentials.apiKey ||
      nextCredentials.apiSecret === credentials.apiSecret ||
      nextCredentials.apiPass === credentials.apiPass
    ) {
      throw new BitgetCheckError(
        "The replacement must have a new API key, secret and passphrase.",
      );
    }
    const next = await new KeyClient(
      connection,
      nextCredentials,
      transport,
    ).inspect(policy);
    let current: Awaited<ReturnType<KeyClient["inspect"]>> | undefined;
    let currentError: string | undefined;
    try {
      current = await client.inspect(policy);
    } catch (error) {
      currentError = describeError(error);
    }
    if (current) {
      if (!current.userId || !next.userId || current.userId !== next.userId) {
        next.report.problems.push(
          "The current and replacement keys do not belong to the same account.",
        );
      }
    } else if (!expectedUid) {
      next.report.problems.push(
        "The current key could not be read. Set BITGET_EXPECTED_UID to verify the replacement account.",
      );
    }
    return {
      output: {
        ...connection,
        profile,
        currentProblems: current?.report.problems ?? [],
        ...(currentError ? { currentError } : {}),
        replacement: next.report,
        ...(current
          ? {
              addedPermissions: next.report.permissions.filter(
                (p) => !current!.report.permissions.includes(p),
              ),
              removedPermissions: current.report.permissions.filter(
                (p) => !next.report.permissions.includes(p),
              ),
            }
          : {}),
        problems: next.report.problems,
      },
      failed: next.report.problems.length > 0,
    };
  }

  const { report } = await client.inspect(policy);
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
  let balanceAssets: number | undefined;
  if (values.balances) {
    if (report.problems.length > 0) {
      return {
        output: { ...connection, profile, ...report, balances: "not checked" },
        failed: true,
      };
    }
    balanceAssets = await client.balances();
  }
  return {
    output: {
      ...connection,
      profile,
      ...report,
      ...(balanceAssets !== undefined ? { balanceAssets } : {}),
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
