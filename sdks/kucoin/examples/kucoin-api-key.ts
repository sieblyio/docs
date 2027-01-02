import { isIP } from "node:net";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  SpotClient,
  FuturesClient,
  UnifiedAPIClient,
  WebsocketClient,
  WS_KEY_MAP,
  type ApiKeyInfo,
  type ApiKeyInfoUTA,
  type APISuccessResponse,
  type CustomFetch,
  type SubAccountAPIInfo,
} from "kucoin-api";

export type Account = "classic" | "uta";
export type ClientOptions = NonNullable<
  ConstructorParameters<typeof SpotClient>[0]
>;
export type Region = NonNullable<ClientOptions["apiRegion"]>;
export type Transport = CustomFetch;

export interface Credentials {
  apiKey: string;
  apiSecret: string;
  apiPassphrase: string;
  apiKeyVersion: number;
}

export interface Connection {
  account: Account;
  region: Region;
}

export interface Policy {
  allowed: string[];
  expectedIps?: string[];
  expectedUid?: string;
  subaccount?: boolean;
}

export interface KeyReport {
  readOnly: boolean;
  subaccount: boolean;
  keyVersion: number;
  permissions: string[];
  whitelistedAddresses: number;
  expiresAt: string | null;
  problems: string[];
  notices: string[];
}

const trading = ["Spot", "Margin", "Futures", "Unified", "Earn"];
const funds = ["Transfer", "Withdrawal", "InnerTransfer", "Withdraw"];

const advice = new Map<string, string>([
  [
    "400001",
    "An authentication header is missing. Check all three credential variables.",
  ],
  [
    "400002",
    "The timestamp is invalid. Run clock and synchronise the server clock.",
  ],
  [
    "400003",
    "The API key does not exist. Check the region and whether the key was deleted.",
  ],
  [
    "400004",
    "The API passphrase is incorrect. Use the passphrase chosen for this key, not your account password.",
  ],
  [
    "400005",
    "The signature is invalid. Check the secret and the key version shown in API Management.",
  ],
  [
    "400006",
    "The requesting IP address is not on the API key whitelist. Check the server's outbound IP address.",
  ],
  [
    "400007",
    "Access denied. Check the key permissions, account type and whether the product is enabled.",
  ],
  ["411100", "The KuCoin user is frozen. Review the account on KuCoin."],
  ["429000", "Rate limit reached. Wait before running the check again."],
  ["429", "Rate limit reached. Wait before running the check again."],
  [
    "500000",
    "KuCoin reported an internal error. Wait before running the check again.",
  ],
  ["230005", "KuCoin is busy. Wait before running the check again."],
]);

export class KuCoinCheckError extends Error {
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

function apiError(code: string): KuCoinCheckError {
  return new KuCoinCheckError(
    "KuCoin " +
      code +
      ": " +
      (advice.get(code) ??
        "Request failed. Check the key, region and account settings."),
    code,
  );
}

export function describeError(error: unknown): string {
  if (error instanceof KuCoinCheckError) return error.message;
  const e = record(error);
  const body = record(e?.body);
  const code = numericCode(body?.code) ?? numericCode(e?.code);
  if (code && code !== "200") return apiError(code).message;
  return "KuCoin check failed. Check the network connection, region and account settings.";
}

async function dataOf<T>(request: Promise<APISuccessResponse<T>>): Promise<T> {
  const response = await request;
  const r = record(response);
  if (!r) throw new KuCoinCheckError("KuCoin returned an invalid response.");
  if (r.code !== "200000") {
    const code = numericCode(r.code);
    if (code) throw apiError(code);
    throw new KuCoinCheckError("KuCoin returned an invalid response code.");
  }
  if (r.data === undefined || r.data === null)
    throw new KuCoinCheckError("KuCoin returned an empty response.");
  return response.data;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new KuCoinCheckError("Set " + name + ".");
  if (value !== value.trim())
    throw new KuCoinCheckError(
      name + " contains leading or trailing whitespace.",
    );
  if (/[\u0000-\u001f\u007f]/.test(value))
    throw new KuCoinCheckError(name + " contains a control character.");
  if (/^(your_|replace_|changeme$)/i.test(value) || /^<.*>$/.test(value))
    throw new KuCoinCheckError(name + " still contains a placeholder.");
  return value;
}

export function loadCredentials(
  env: NodeJS.ProcessEnv,
  replacement = false,
): Credentials {
  const prefix = replacement ? "KUCOIN_NEW_" : "KUCOIN_";
  const apiKey = required(env, prefix + "API_KEY");
  const apiSecret = required(env, prefix + "API_SECRET");
  const apiPassphrase = required(env, prefix + "API_PASSPHRASE");
  for (const [suffix, value] of [
    ["API_KEY", apiKey],
    ["API_SECRET", apiSecret],
  ] as const) {
    if (/\s/.test(value))
      throw new KuCoinCheckError(prefix + suffix + " contains whitespace.");
  }
  const versionName = prefix + "API_KEY_VERSION";
  const version = env[versionName] ?? "3";
  if (version !== "3" && version !== "2")
    throw new KuCoinCheckError(versionName + " must be 3 or 2.");
  return { apiKey, apiSecret, apiPassphrase, apiKeyVersion: Number(version) };
}

export function readRegion(env: NodeJS.ProcessEnv): Region {
  const region = env.KUCOIN_API_REGION || "global";
  if (region !== "global" && region !== "EU" && region !== "AU")
    throw new KuCoinCheckError("KUCOIN_API_REGION must be global, EU or AU.");
  return region as Region;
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

function masked(value: string): boolean {
  return (
    value.includes("*") &&
    /^[0-9a-fA-F:.*]+$/.test(value) &&
    /[0-9a-fA-F]/.test(value)
  );
}

function sameIdentifier(returned: string, configured: string): boolean {
  if (returned === configured) return true;
  if (!/^[A-Za-z0-9]+\*+[A-Za-z0-9]+$/.test(returned)) return false;
  const [start, end] = returned.split(/\*+/);
  if (start === undefined || end === undefined) return false;
  return (
    configured.length > start.length + end.length - 1 &&
    configured.startsWith(start) &&
    configured.endsWith(end)
  );
}

type Metadata = ApiKeyInfo | ApiKeyInfoUTA | SubAccountAPIInfo;

export function auditKey(
  info: Metadata,
  policy: Policy,
  now = Date.now(),
): KeyReport {
  const r = record(info);
  if (
    !r ||
    typeof r.apiKey !== "string" ||
    typeof r.permission !== "string" ||
    typeof r.apiVersion !== "number" ||
    typeof r.isMaster !== "boolean" ||
    typeof r.uid !== "number" ||
    !Number.isSafeInteger(r.uid)
  )
    throw new KuCoinCheckError("KuCoin returned invalid API key information.");

  const problems: string[] = [];
  const notices: string[] = [];
  const permissions = info.permission
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!permissions.includes("General"))
    problems.push("The key does not have General permission.");
  for (const permission of permissions) {
    if (permission === "General") continue;
    if (funds.includes(permission)) {
      problems.push("Disable the " + permission + " permission.");
    } else if (trading.includes(permission)) {
      if (!policy.allowed.includes(permission))
        problems.push(
          "The key has an unexpected " + permission + " permission.",
        );
    } else {
      problems.push(
        "The key has an unrecognised permission. Review it in KuCoin API Management.",
      );
    }
  }
  for (const permission of policy.allowed) {
    if (!permissions.includes(permission))
      problems.push(
        "The key is missing the expected " + permission + " permission.",
      );
  }

  let whitelistedAddresses = 0;
  const whitelist = info.ipWhitelist;
  if (whitelist === undefined || whitelist === null || whitelist === "") {
    problems.push("Add a strict IP whitelist to this key.");
  } else if (typeof whitelist !== "string") {
    throw new KuCoinCheckError("KuCoin returned an invalid IP whitelist.");
  } else {
    const parts = whitelist.split(",").map((p) => p.trim());
    if (parts.some(masked)) {
      if (parts.every((p) => masked(p) || normaliseIp(p) !== undefined)) {
        whitelistedAddresses = parts.length;
        notices.push(
          "KuCoin returned a masked IP whitelist. Confirm the exact addresses in API Management.",
        );
        if (policy.expectedIps)
          problems.push(
            "The masked IP whitelist cannot be compared with KUCOIN_EXPECTED_IPS.",
          );
      } else {
        problems.push(
          "The IP whitelist must contain only individual IP addresses.",
        );
      }
    } else {
      const ips = parseIps(whitelist);
      if (!ips) {
        problems.push(
          "The IP whitelist must contain only individual IP addresses.",
        );
      } else {
        whitelistedAddresses = ips.length;
        if (policy.expectedIps) {
          const expected = policy.expectedIps;
          if (
            ips.length !== expected.length ||
            ips.some((ip) => !expected.includes(ip))
          )
            problems.push("The IP whitelist differs from KUCOIN_EXPECTED_IPS.");
        }
      }
    }
  }

  if (
    policy.expectedUid !== undefined &&
    String(info.uid) !== policy.expectedUid
  )
    problems.push("The key belongs to a different account UID.");
  if (policy.subaccount !== undefined && policy.subaccount === info.isMaster)
    problems.push(
      "The key does not belong to the expected master account or sub-account.",
    );

  let expiresAt: string | null = null;
  const expiry = "expiredAt" in info ? info.expiredAt : undefined;
  if (expiry !== undefined && expiry !== null) {
    if (typeof expiry !== "number" || !Number.isFinite(expiry))
      throw new KuCoinCheckError("KuCoin returned an invalid API key expiry.");
    const date = new Date(expiry);
    if (expiry <= 0 || Number.isNaN(date.getTime()))
      throw new KuCoinCheckError("KuCoin returned an invalid API key expiry.");
    expiresAt = date.toISOString();
    if (expiry <= now) problems.push("The API key has expired.");
    else if (expiry - now <= 7 * 24 * 60 * 60 * 1000)
      notices.push(
        "The API key expires within seven days. Prepare a replacement.",
      );
  }
  if (info.apiVersion < 3)
    notices.push(
      "This key uses an older key version. Create a replacement key.",
    );

  return {
    readOnly:
      permissions.length > 0 && permissions.every((p) => p === "General"),
    subaccount: !info.isMaster,
    keyVersion: info.apiVersion,
    permissions: permissions.filter(
      (p) => p === "General" || trading.includes(p) || funds.includes(p),
    ),
    whitelistedAddresses,
    expiresAt,
    problems,
    notices,
  };
}

export class KeyClient {
  readonly spot: SpotClient;
  readonly unified: UnifiedAPIClient;

  readonly connection: Connection;
  readonly credentials: Credentials;
  readonly options: ClientOptions;

  constructor(
    connection: Connection,
    credentials: Credentials,
    transport?: Transport,
  ) {
    this.connection = connection;
    this.credentials = credentials;
    const options: ClientOptions = {
      ...credentials,
      apiRegion: connection.region,
      ...(transport ? { customFetchFn: transport } : {}),
    };
    this.options = options;
    this.spot = new SpotClient(options, { timeout: 10_000 });
    this.unified = new UnifiedAPIClient(options, { timeout: 10_000 });
  }

  async info(): Promise<ApiKeyInfo | ApiKeyInfoUTA> {
    return this.connection.account === "uta"
      ? dataOf(this.unified.getApiKeyInfo())
      : dataOf(this.spot.getApikeyInfo());
  }

  async audit(policy: Policy) {
    const info = await this.info();
    const report = auditKey(info, policy);
    if (!sameIdentifier(info.apiKey, this.credentials.apiKey))
      report.problems.push(
        "KuCoin returned information for a different API key.",
      );
    if (info.apiVersion !== this.credentials.apiKeyVersion)
      report.problems.push(
        "The configured key version differs from the version reported by KuCoin.",
      );
    const sites: Record<string, string> = {
      global: "global",
      EU: "europe",
      AU: "australia",
    };
    if (info.siteType && sites[this.connection.region] !== info.siteType)
      report.problems.push(
        "The key belongs to a different KuCoin site. Check KUCOIN_API_REGION.",
      );
    return { info, report };
  }

  async balances() {
    const balances = await dataOf(this.spot.getBalances());
    if (!Array.isArray(balances))
      throw new KuCoinCheckError("KuCoin returned an invalid balance list.");
    return balances.length;
  }

  async futuresBalance() {
    checkFuturesRegion(this.connection);
    const balance = record(
      await dataOf(
        new FuturesClient(this.options, { timeout: 10_000 }).getBalance({
          currency: "USDT",
        }),
      ),
    );
    if (!balance || typeof balance.currency !== "string")
      throw new KuCoinCheckError("KuCoin returned an invalid futures balance.");
    return true;
  }

  async unifiedBalance() {
    const overview = record(await dataOf(this.unified.getAccountOverview()));
    if (!overview || typeof overview.accountType !== "string")
      throw new KuCoinCheckError(
        "KuCoin returned an invalid unified account overview.",
      );
    return true;
  }
}

function checkFuturesRegion(connection: Connection) {
  if (connection.region === "EU")
    throw new KuCoinCheckError(
      "This check does not use the global Futures API for EU accounts.",
    );
  if (connection.account === "uta")
    throw new KuCoinCheckError(
      "Use --balances with --account uta to read the unified account overview.",
    );
}

export interface PrivateStream {
  on(
    event: "response" | "exception" | "reconnect",
    listener: (message: any) => void,
  ): unknown;
  subscribe(topic: string, key: "spotPrivateV1"): void;
  closeAll(force?: boolean): void;
}

export async function checkStream(
  connection: Connection,
  credentials: Credentials,
  timeoutMs = 15_000,
  factory?: () => PrivateStream,
): Promise<{
  account: Account;
  region: Region;
  privateStream: string;
  problems: string[];
}> {
  const logger = { trace: () => {}, info: () => {}, error: () => {} };
  const ws: PrivateStream =
    factory?.() ??
    new WebsocketClient(
      {
        ...credentials,
        apiRegion: connection.region,
        restOptions: {
          apiKeyVersion: credentials.apiKeyVersion,
          apiRegion: connection.region,
        },
      },
      logger,
    );
  try {
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => {
        fail(
          new KuCoinCheckError(
            "Timed out waiting for the private WebSocket subscription.",
          ),
        );
      }, timeoutMs);
      const finish = (error?: KuCoinCheckError) => {
        clearTimeout(timer);
        if (error) fail(error);
        else done();
      };
      ws.on("response", (message: unknown) => {
        const event = record(message);
        if (
          event?.type === "ack" &&
          (event.wsKey === undefined ||
            event.wsKey === WS_KEY_MAP.spotPrivateV1)
        )
          finish();
      });
      ws.on("exception", () => {
        finish(
          new KuCoinCheckError(
            "Private WebSocket error. Check the key, secret, passphrase, region and IP whitelist.",
          ),
        );
      });
      ws.on("reconnect", () => {
        finish(
          new KuCoinCheckError(
            "The private WebSocket disconnected before confirming the subscription.",
          ),
        );
      });
      try {
        ws.subscribe("/account/balance", "spotPrivateV1");
      } catch {
        finish(
          new KuCoinCheckError(
            "Could not subscribe to the private WebSocket stream.",
          ),
        );
      }
    });
  } finally {
    ws.closeAll(true);
  }
  return {
    account: connection.account,
    region: connection.region,
    privateStream: "subscribed",
    problems: [],
  };
}

const commands = ["clock", "local", "check", "rotate", "subaccounts", "stream"];
const usage =
  "Usage: kucoin-api-key.mts <clock|local|check|rotate|subaccounts|stream> " +
  "[--account classic|uta] [--allow Spot,Futures] [--balances] [--futures]";

export interface Result {
  output: unknown;
  failed: boolean;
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
        account: { type: "string" },
        allow: { type: "string" },
        balances: { type: "boolean" },
        futures: { type: "boolean" },
      },
    });
  } catch {
    throw new KuCoinCheckError(usage);
  }
  const { values, positionals } = parsed;
  const command = positionals[0];
  if (positionals.length !== 1 || !command || !commands.includes(command))
    throw new KuCoinCheckError(usage);
  const account = values.account ?? "classic";
  if (account !== "classic" && account !== "uta")
    throw new KuCoinCheckError("--account must be classic or uta.");
  const connection: Connection = { account, region: readRegion(env) };
  if (
    (values.balances || values.futures) &&
    command !== "check" &&
    command !== "rotate"
  )
    throw new KuCoinCheckError(
      "--balances and --futures are available for check and rotate.",
    );
  if (
    values.allow !== undefined &&
    (command === "clock" || command === "local")
  )
    throw new KuCoinCheckError("--allow is not available for clock or local.");
  if (values.futures) checkFuturesRegion(connection);
  if (command === "subaccounts" && account !== "classic")
    throw new KuCoinCheckError(
      "Use --account classic for the subaccounts command.",
    );
  if (command === "stream" && account !== "classic")
    throw new KuCoinCheckError(
      "The stream command checks Classic Spot. Use check --account uta for a unified account.",
    );

  const allowed =
    values.allow === undefined
      ? []
      : [...new Set(values.allow.split(",").map((p) => p.trim()))];
  if (allowed.some((p) => !trading.includes(p)))
    throw new KuCoinCheckError(
      "--allow accepts only Spot, Margin, Futures, Unified and Earn.",
    );
  const policy: Policy = { allowed };
  if (env.KUCOIN_EXPECTED_IPS !== undefined) {
    const ips = parseIps(env.KUCOIN_EXPECTED_IPS);
    if (!ips)
      throw new KuCoinCheckError(
        "KUCOIN_EXPECTED_IPS must contain comma-separated individual IP addresses.",
      );
    if (command !== "subaccounts") policy.expectedIps = ips;
  }
  if (env.KUCOIN_EXPECTED_UID !== undefined) {
    if (!/^[1-9]\d*$/.test(env.KUCOIN_EXPECTED_UID))
      throw new KuCoinCheckError(
        "KUCOIN_EXPECTED_UID must be a positive integer.",
      );
    if (command !== "subaccounts") policy.expectedUid = env.KUCOIN_EXPECTED_UID;
  }
  if (env.KUCOIN_EXPECTED_ACCOUNT !== undefined) {
    const expected = env.KUCOIN_EXPECTED_ACCOUNT;
    if (expected !== "master" && expected !== "sub")
      throw new KuCoinCheckError(
        "KUCOIN_EXPECTED_ACCOUNT must be master or sub.",
      );
    if (command !== "subaccounts") policy.subaccount = expected === "sub";
  }

  const result = (
    output: Record<string, unknown>,
    problems: string[],
  ): Result => ({
    output: { account, region: connection.region, ...output },
    failed: problems.length > 0,
  });

  if (command === "clock") {
    const options: ClientOptions = {
      apiRegion: connection.region,
      ...(transport ? { customFetchFn: transport } : {}),
    };
    const client = new SpotClient(options, { timeout: 10_000 });
    const before = Date.now();
    const server = await dataOf(client.getServerTime());
    const after = Date.now();
    if (typeof server !== "number" || !Number.isFinite(server) || server <= 0)
      throw new KuCoinCheckError("KuCoin returned an invalid server time.");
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
  if (replacement) {
    if (
      replacement.apiKey === credentials.apiKey ||
      replacement.apiSecret === credentials.apiSecret
    )
      throw new KuCoinCheckError(
        "The replacement must be a newly created key with a different API key and secret.",
      );
    if (replacement.apiPassphrase === credentials.apiPassphrase)
      throw new KuCoinCheckError(
        "Use a new API passphrase for the replacement key.",
      );
  }

  if (command === "local")
    return result(
      {
        credentials: "valid format",
        keyVersion: credentials.apiKeyVersion,
        problems: [],
      },
      [],
    );

  const client = new KeyClient(connection, credentials, transport);

  if (command === "subaccounts") {
    const master = await client.audit({ allowed: [] });
    if (!master.info.isMaster)
      throw new KuCoinCheckError(
        "The subaccounts command requires a master account API key.",
      );
    if (master.report.problems.length)
      return result({ master: master.report }, master.report.problems);
    const reports: KeyReport[][] = [];
    const names = new Set<string>();
    let complete = false;
    for (let page = 1; page <= 100; page++) {
      const list = await dataOf(
        client.spot.getSubAccountsV2({ currentPage: page, pageSize: 50 }),
      );
      if (
        !list ||
        !Array.isArray(list.items) ||
        typeof list.totalPage !== "number" ||
        list.totalPage < 0
      )
        throw new KuCoinCheckError(
          "KuCoin returned an invalid sub-account list.",
        );
      if (!list.items.length && page < list.totalPage)
        throw new KuCoinCheckError(
          "KuCoin returned an incomplete sub-account list.",
        );
      for (const sub of list.items) {
        if (!sub || typeof sub.subName !== "string" || !sub.subName)
          throw new KuCoinCheckError("KuCoin returned an invalid sub-account.");
        if (names.has(sub.subName))
          throw new KuCoinCheckError(
            "The sub-account list changed or repeated an entry. Run the audit again.",
          );
        names.add(sub.subName);
      }
      if (page >= list.totalPage) {
        complete = true;
        break;
      }
    }
    if (!complete)
      throw new KuCoinCheckError(
        "The sub-account audit exceeded its page limit.",
      );
    for (const subName of names) {
      const keys = await dataOf(client.spot.getSubAPIs({ subName }));
      if (!Array.isArray(keys))
        throw new KuCoinCheckError(
          "KuCoin returned an invalid sub-account API key list.",
        );
      reports.push(
        keys.map((key) => {
          const report = auditKey(key, { ...policy, subaccount: true });
          if (key.subName !== subName)
            report.problems.push(
              "KuCoin returned a key for a different sub-account.",
            );
          return report;
        }),
      );
    }
    const problems = reports.flat().flatMap((report) => report.problems);
    return result(
      {
        subaccounts: reports.map((keys, index) => ({
          index: index + 1,
          keys,
        })),
      },
      problems,
    );
  }

  const check = async (selected: KeyClient, selectedPolicy: Policy) => {
    const audited = await selected.audit(selectedPolicy);
    const extra: Record<string, unknown> = {};
    if (!audited.report.problems.length) {
      if (values.balances) {
        if (account === "uta")
          extra.unifiedAccountReadable = await selected.unifiedBalance();
        else extra.balanceAccounts = await selected.balances();
      }
      if (values.futures)
        extra.futuresAccountReadable = await selected.futuresBalance();
    }
    return { ...audited, extra };
  };

  if (command === "rotate" && replacement) {
    const currentInfo = await client.info();
    if (
      !record(currentInfo) ||
      typeof currentInfo.apiKey !== "string" ||
      !sameIdentifier(currentInfo.apiKey, credentials.apiKey) ||
      typeof currentInfo.uid !== "number"
    )
      throw new KuCoinCheckError(
        "Could not identify the account of the current key.",
      );
    const next = new KeyClient(connection, replacement, transport);
    const nextCheck = await check(next, {
      ...policy,
      expectedUid: policy.expectedUid ?? String(currentInfo.uid),
      subaccount: policy.subaccount ?? !currentInfo.isMaster,
    });
    if (nextCheck.info.uid !== currentInfo.uid)
      nextCheck.report.problems.push(
        "The replacement key belongs to a different account from the current key.",
      );
    return result(
      {
        replacement: { ...nextCheck.report, ...nextCheck.extra },
        readyToDeploy: nextCheck.report.problems.length === 0,
      },
      nextCheck.report.problems,
    );
  }

  const checked = await check(client, policy);
  if (command === "stream") {
    if (checked.report.problems.length)
      return result({ ...checked.report }, checked.report.problems);
    const stream = await checkStream(
      connection,
      credentials,
      15_000,
      streamFactory,
    );
    return result(
      { ...checked.report, privateStream: stream.privateStream },
      stream.problems,
    );
  }
  return result(
    { ...checked.report, ...checked.extra },
    checked.report.problems,
  );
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
