import { createPrivateKey } from "node:crypto";
import { isIP } from "node:net";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  SpotClient,
  FuturesClient,
  WebsocketClient,
  type SpotSubUserApiKey,
  type SpotSubUserList,
} from "@siebly/htx-api";

type ClientOptions = NonNullable<ConstructorParameters<typeof SpotClient>[0]>;
export type Transport = NonNullable<ClientOptions["customFetchFn"]>;
export type Profile = "read-only" | "trade";
export type Route = "aws" | "standard";
export type CredentialSet = "HTX" | "HTX_NEW" | "HTX_SUB" | "HTX_SUB_NEW";

export interface Credentials {
  apiKey: string;
  apiSecret: string;
}

export class HtxCheckError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

const advice = new Map<string, string>([
  [
    "api-signature-not-valid",
    "Check the access key, matching secret, key permissions, IP whitelist and server clock.",
  ],
  [
    "login-required",
    "The request was not authenticated. Check the credentials and whether the key exists.",
  ],
  [
    "base-operation-forbidden",
    "The operation is not permitted for this account. Check the key and account permissions.",
  ],
  [
    "account-get-accounts-inexistent-error",
    "The account was not found. Discover the Spot account ID with getAccounts().",
  ],
  [
    "account-account-id-inexistent",
    "The account ID does not exist. Use a Spot account ID, not the user UID.",
  ],
  [
    "gateway-internal-error",
    "HTX returned a gateway error. Wait and try the read request again.",
  ],
  [
    "1002",
    "HTX did not authorise the request. Check the credentials and account.",
  ],
  ["1003", "The signature is invalid. Check the secret and server clock."],
]);

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function apiError(code: string): HtxCheckError {
  return new HtxCheckError(
    "HTX " +
      code +
      ": " +
      (advice.get(code) ??
        "The request failed. Check the credentials, permissions and account mode."),
    code,
  );
}

function exchangeError(body: Record<string, unknown>): HtxCheckError {
  const candidates = [body["err-code"], body["err_code"], body.code];
  for (const value of candidates) {
    if (typeof value === "string" || typeof value === "number") {
      const code = String(value);
      if (advice.has(code)) return apiError(code);
    }
  }
  for (const value of candidates) {
    if (typeof value === "number" && Number.isSafeInteger(value)) {
      return apiError(String(value));
    }
    if (typeof value === "string" && /^\d{1,8}$/.test(value)) {
      return apiError(value);
    }
  }
  return new HtxCheckError(
    "HTX rejected the request. Check the credentials, permissions, IP whitelist and account mode.",
  );
}

export function describeError(error: unknown): string {
  if (error instanceof HtxCheckError) return error.message;
  const outer = record(error);
  const body =
    record(outer?.body) ?? record(record(outer?.response)?.data) ?? outer;
  if (
    body &&
    (body["err-code"] ||
      body["err_code"] ||
      body.status === "error" ||
      (typeof body.code === "number" && body.code >= 403))
  ) {
    const message = exchangeError(body);
    if (message.code) return message.message;
  }
  if (outer?.code === 429) {
    return "HTX returned HTTP 429. Wait before running the check again.";
  }
  if (typeof outer?.code === "number" && Number.isSafeInteger(outer.code)) {
    return (
      "HTX returned HTTP " +
      String(outer.code) +
      ". Check the credentials, IP whitelist and network access."
    );
  }
  return "The HTX request failed. Check the network connection, credentials and server clock.";
}

export function data<T>(response: { data: T }): T {
  const outer = record(response);
  const code = outer?.code;
  if (
    !outer ||
    outer.status === "error" ||
    outer.result === "error" ||
    outer.success === false ||
    outer.ok === false ||
    outer["err-code"] ||
    outer["err_code"] ||
    (code !== undefined && code !== 200 && code !== "200" && code !== 0)
  ) {
    throw exchangeError(outer ?? {});
  }
  if (outer.data === undefined || outer.data === null) {
    throw new HtxCheckError("HTX returned no data.");
  }
  return response.data;
}

function signatureType(
  secret: string,
  name: string,
): "HMAC-SHA256" | "Ed25519" {
  if (!secret.includes("PRIVATE KEY")) return "HMAC-SHA256";
  try {
    const key = createPrivateKey(secret);
    if (key.asymmetricKeyType === "ed25519") return "Ed25519";
  } catch {
    throw new HtxCheckError(name + " is not a valid unencrypted private key.");
  }
  throw new HtxCheckError(
    name + " must be an HTX HMAC secret or an Ed25519 PKCS#8 private key.",
  );
}

export function loadCredentials(
  prefix: CredentialSet = "HTX",
  env: NodeJS.ProcessEnv = process.env,
): Credentials {
  const keyName = prefix + "_API_KEY";
  const secretName = prefix + "_API_SECRET";
  const apiKey = env[keyName];
  let apiSecret = env[secretName];
  if (!apiKey) throw new HtxCheckError("Set " + keyName + ".");
  if (!apiSecret) throw new HtxCheckError("Set " + secretName + ".");
  if (apiKey.trim() !== apiKey) {
    throw new HtxCheckError(
      "Remove leading or trailing whitespace from " + keyName + ".",
    );
  }
  if (apiSecret.includes("PRIVATE KEY")) {
    apiSecret = apiSecret.replace(/\\n/g, "\n").trim() + "\n";
    if (!/^-----BEGIN PRIVATE\x20KEY-----/.test(apiSecret)) {
      throw new HtxCheckError(
        "Set " +
          secretName +
          " to an unencrypted Ed25519 PKCS#8 PEM private key.",
      );
    }
  } else if (apiSecret.trim() !== apiSecret) {
    throw new HtxCheckError(
      "Remove leading or trailing whitespace from " + secretName + ".",
    );
  }
  signatureType(apiSecret, secretName);
  return { apiKey, apiSecret };
}

function options(
  route: Route,
  credentials?: Credentials,
  transport?: Transport,
  futures = false,
): ClientOptions {
  return {
    baseUrlKey: futures ? "futures" : route === "aws" ? "spotAWS" : "spot",
    ...(credentials ?? {}),
    ...(transport ? { customFetchFn: transport } : {}),
  };
}

export function spotClient(
  credentials?: Credentials,
  route: Route = "aws",
  transport?: Transport,
): SpotClient {
  return new SpotClient(options(route, credentials, transport), {
    timeout: 15_000,
  });
}

function list(value: string): string[] {
  return value
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function canonicalIpv6(ip: string): string {
  let value = ip.toLowerCase();
  const lastColon = value.lastIndexOf(":");
  const tail = value.slice(lastColon + 1);
  if (isIP(tail) === 4) {
    const bytes = tail.split(".").map(Number);
    const high = (bytes[0] ?? 0) * 256 + (bytes[1] ?? 0);
    const low = (bytes[2] ?? 0) * 256 + (bytes[3] ?? 0);
    value =
      value.slice(0, lastColon + 1) +
      high.toString(16) +
      ":" +
      low.toString(16);
  }
  const halves = value.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const groups =
    halves.length === 2
      ? [
          ...left,
          ...Array<string>(8 - left.length - right.length).fill("0"),
          ...right,
        ]
      : left;
  return groups.map((group) => parseInt(group, 16).toString(16)).join(":");
}

function normaliseIp(value: string): string {
  const parts = value.split("/");
  const ip = parts[0] ?? "";
  const host = isIP(ip) === 6 ? "[" + canonicalIpv6(ip) + "]" : ip;
  if (parts.length === 2) {
    if (
      (isIP(ip) === 4 && parts[1] === "32") ||
      (isIP(ip) === 6 && parts[1] === "128")
    ) {
      return host;
    }
    return host + "/" + parts[1];
  }
  return host;
}

function strictIp(value: string): boolean {
  const parts = value.split("/");
  const ip = parts[0] ?? "";
  const family = isIP(ip);
  if (!family || parts.length > 2) return false;
  if (
    ip === "0.0.0.0" ||
    (family === 6 && canonicalIpv6(ip) === "0:0:0:0:0:0:0:0")
  ) {
    return false;
  }
  if (parts.length === 1) return true;
  const prefix = parts[1] ?? "";
  if (!/^\d{1,3}$/.test(prefix)) return false;
  const bits = Number(prefix);
  return family === 4 ? bits >= 24 && bits <= 32 : bits >= 64 && bits <= 128;
}

export function expectedWhitelist(env: NodeJS.ProcessEnv): string[] {
  const entries = list(env.HTX_EXPECTED_IPS ?? "");
  if (entries.some((entry) => !strictIp(entry))) {
    throw new HtxCheckError(
      "HTX_EXPECTED_IPS must contain specific IP addresses or narrow CIDR ranges.",
    );
  }
  return entries;
}

export interface KeyReport {
  status: "normal" | "expired" | "unknown";
  readOnly: boolean;
  permissions: string[];
  whitelistedAddresses: number;
  validDays: number | null;
  createdAt: string | null;
  problems: string[];
  warnings: string[];
}

const knownPermissions = new Set(["readOnly", "trade", "withdraw"]);

function iso(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function auditKey(
  info: SpotSubUserApiKey,
  profile: Profile,
  expectedIps: string[] = [],
): KeyReport {
  const problems: string[] = [];
  const warnings: string[] = [];
  const permissions = list(
    typeof info.permission === "string" ? info.permission : "",
  );
  const ips = list(
    typeof info.ipAddresses === "string" ? info.ipAddresses : "",
  );
  const allowed =
    profile === "trade"
      ? new Set(["readOnly", "trade"])
      : new Set(["readOnly"]);

  if (info.status === "expired") {
    problems.push("The key has expired. Create a replacement key in HTX.");
  } else if (info.status !== "normal") {
    problems.push("HTX did not report a normal status for this key.");
  }
  if (!permissions.includes("readOnly")) {
    problems.push("HTX did not report Read permission for this key.");
  }
  if (profile === "trade" && !permissions.includes("trade")) {
    problems.push("The trade profile requires Trade permission.");
  }
  const extra = permissions.filter((permission) => !allowed.has(permission));
  if (extra.length > 0) {
    problems.push(
      "The key grants permissions outside the " +
        profile +
        " profile: " +
        extra
          .map((p) => (knownPermissions.has(p) ? p : "unknown permission"))
          .join(", ") +
        ".",
    );
  }
  if (ips.length === 0) {
    problems.push(
      "The key has no IP whitelist. Bind it to your server IP addresses.",
    );
  } else if (ips.some((ip) => !strictIp(ip))) {
    problems.push(
      "The IP whitelist contains a broad or unexpected entry. Use specific server addresses.",
    );
  }
  if (expectedIps.length > 0) {
    const actual = new Set(ips.map(normaliseIp));
    const expected = new Set(expectedIps.map(normaliseIp));
    if (
      [...actual].some((ip) => !expected.has(ip)) ||
      [...expected].some((ip) => !actual.has(ip))
    ) {
      problems.push("The key IP whitelist does not match HTX_EXPECTED_IPS.");
    }
  }

  const validDays =
    typeof info.validDays === "number" && Number.isFinite(info.validDays)
      ? info.validDays
      : null;
  if (validDays === null || validDays < -1) {
    problems.push("HTX did not report a valid expiry period for this key.");
  } else if (validDays === 0) {
    problems.push("The key has no validity remaining. Replace it.");
  } else if (validDays > 0 && validDays <= 7) {
    warnings.push("The key expires within seven days. Prepare a replacement.");
  }

  return {
    status:
      info.status === "normal" || info.status === "expired"
        ? info.status
        : "unknown",
    readOnly: permissions.length === 1 && permissions[0] === "readOnly",
    permissions: permissions.map((p) =>
      knownPermissions.has(p) ? p : "unknown",
    ),
    whitelistedAddresses: ips.length,
    validDays,
    createdAt: iso(info.createTime),
    problems,
    warnings,
  };
}

function array<T>(value: T[]): T[] {
  if (!Array.isArray(value)) {
    throw new HtxCheckError("HTX returned an unexpected list.");
  }
  return value;
}

export async function userId(client: SpotClient): Promise<number> {
  const uid = data(await client.getUserUid());
  if (!Number.isSafeInteger(uid) || uid <= 0) {
    throw new HtxCheckError("HTX returned an invalid user UID.");
  }
  return uid;
}

export async function keyList(
  inspector: SpotClient,
  uid: number,
  accessKey?: string,
): Promise<SpotSubUserApiKey[]> {
  return array(
    data(
      await inspector.getSubUserApiKey(
        accessKey === undefined ? { uid } : { uid, accessKey },
      ),
    ),
  );
}

export async function inspectKey(
  inspector: SpotClient,
  uid: number,
  apiKey: string,
  profile: Profile,
  expectedIps: string[] = [],
): Promise<KeyReport> {
  const keys = await keyList(inspector, uid, apiKey);
  const matches = keys.filter((key) => key.accessKey === apiKey);
  const info = matches[0];
  if (!info || matches.length !== 1) {
    throw new HtxCheckError(
      "HTX did not return exactly one matching API key for this account.",
    );
  }
  return auditKey(info, profile, expectedIps);
}

export async function listSubaccounts(
  inspector: SpotClient,
): Promise<SpotSubUserList[]> {
  const result: SpotSubUserList[] = [];
  const seen = new Set<number>();
  let cursor: number | undefined;
  for (let page = 0; page < 20; page++) {
    const response = await inspector.getSubUserList(
      cursor === undefined ? undefined : { fromId: cursor },
    );
    result.push(...array(data(response)));
    const next = response.nextId;
    if (next === undefined || next === null || next === 0) return result;
    if (!Number.isSafeInteger(next) || next < 0 || seen.has(next)) {
      throw new HtxCheckError(
        "HTX returned an invalid subaccount pagination cursor.",
      );
    }
    seen.add(next);
    cursor = next;
  }
  throw new HtxCheckError(
    "The subaccount list exceeded 20 pages. Review the remaining accounts in HTX.",
  );
}

function pause(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

const futuresModes = ["cross", "isolated", "unified", "v5"] as const;
type FuturesMode = (typeof futuresModes)[number];

function isFuturesMode(value: string): value is FuturesMode {
  return (futuresModes as readonly string[]).includes(value);
}

async function checkBalances(
  client: SpotClient,
  expectedAccount?: string,
): Promise<number> {
  const accounts = array(data(await client.getAccounts()));
  const active = accounts.filter(
    (account) => account.type === "spot" && account.state === "working",
  );
  const account =
    expectedAccount === undefined
      ? active[0]
      : active.find((item) => String(item.id) === expectedAccount);
  if (!account) {
    throw new HtxCheckError("No matching active HTX Spot account was found.");
  }
  const balance = data(
    await client.getAccountBalance({ accountId: account.id }),
  );
  if (balance.id !== account.id) {
    throw new HtxCheckError("HTX returned balances for an unexpected account.");
  }
  return array(balance.list).length;
}

async function checkFutures(
  credentials: Credentials,
  mode: FuturesMode,
  transport?: Transport,
): Promise<void> {
  const client = new FuturesClient(
    options("aws", credentials, transport, true),
    { timeout: 15_000 },
  );
  switch (mode) {
    case "cross":
      data(await client.getLinearSwapCrossAccountInfo());
      break;
    case "isolated":
      data(await client.getLinearSwapIsolatedAccountInfo());
      break;
    case "unified":
      data(await client.getLinearSwapUnifiedAccountInfo());
      break;
    case "v5":
      data(await client.getMultiAssetAccountBalance());
      break;
  }
}

export async function checkStream(
  credentials: Credentials,
  route: Route = "aws",
  timeoutMs = 15_000,
) {
  const ws = new WebsocketClient(
    { ...credentials, wsEnvironment: route },
    { trace: () => {}, info: () => {}, error: () => {} },
  );
  const topic = "accounts.update#2";
  try {
    await new Promise<void>((done, fail) => {
      let authenticated = false;
      let subscribed = false;
      let settled = false;
      const timer = setTimeout(() => {
        finish(
          new HtxCheckError(
            "Timed out waiting for HTX private WebSocket authentication and subscription.",
          ),
        );
      }, timeoutMs);
      function finish(error?: HtxCheckError) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) fail(error);
        else done();
      }
      const complete = () => {
        if (authenticated && subscribed) finish();
      };
      ws.on("authenticated", (message: unknown) => {
        if (record(message)?.wsKey === "spotPrivateV2") {
          authenticated = true;
          complete();
        }
      });
      ws.on("response", (message: unknown) => {
        const event = record(message);
        if (
          event?.wsKey === "spotPrivateV2" &&
          event.action === "sub" &&
          event.code === 200 &&
          (event.ch === topic || event.ch === "accounts.update")
        ) {
          subscribed = true;
          complete();
        }
      });
      ws.on("exception", () => {
        finish(
          new HtxCheckError(
            "HTX private WebSocket error. Check the key, secret, permissions, IP whitelist and clock.",
          ),
        );
      });
      try {
        ws.subscribe([topic], "spotPrivateV2");
      } catch {
        finish(
          new HtxCheckError(
            "Could not subscribe to the HTX private WebSocket stream.",
          ),
        );
      }
    });
  } finally {
    ws.closeAll(true);
  }
  return {
    route,
    privateStream: "subscribed",
    problems: [] as string[],
  };
}

function parseUid(value: string): number {
  const uid = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(uid) || uid <= 0) {
    throw new HtxCheckError("Enter a positive integer user UID.");
  }
  return uid;
}

const commands = [
  "clock",
  "check",
  "inventory",
  "subaccounts",
  "rotate",
  "stream",
];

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
        route: { type: "string", default: "aws" },
        profile: { type: "string", default: "read-only" },
        balances: { type: "boolean", default: false },
        futures: { type: "string" },
        subaccount: { type: "boolean", default: false },
        uid: { type: "string" },
      },
    });
  } catch {
    throw new HtxCheckError(
      "Invalid command options. Use " + commands.join(", ") + ".",
    );
  }
  const { values, positionals } = parsed;
  const command = positionals[0] ?? "clock";
  if (positionals.length > 1 || !commands.includes(command)) {
    throw new HtxCheckError("Use one command: " + commands.join(", ") + ".");
  }
  const route = values.route;
  if (route !== "aws" && route !== "standard") {
    throw new HtxCheckError("--route must be aws or standard.");
  }
  const profile = values.profile;
  if (profile !== "read-only" && profile !== "trade") {
    throw new HtxCheckError("--profile must be read-only or trade.");
  }
  if (
    (values.balances || values.futures !== undefined) &&
    command !== "check"
  ) {
    throw new HtxCheckError(
      "--balances and --futures are available only with check.",
    );
  }
  const futures = values.futures;
  if (futures !== undefined && !isFuturesMode(futures)) {
    throw new HtxCheckError(
      "--futures must be cross, isolated, unified or v5.",
    );
  }
  if (values.subaccount && !["check", "rotate", "stream"].includes(command)) {
    throw new HtxCheckError(
      "--subaccount is available only with check, rotate or stream.",
    );
  }
  const expectedUid =
    values.uid === undefined ? undefined : parseUid(values.uid);
  if (expectedUid !== undefined && command !== "rotate") {
    throw new HtxCheckError("--uid is available only with rotate.");
  }
  const expectedIps = expectedWhitelist(env);

  if (command === "clock") {
    const client = spotClient(undefined, route, transport);
    const before = Date.now();
    const server = data(await client.getTimestamp());
    const after = Date.now();
    if (typeof server !== "number" || !Number.isFinite(server)) {
      throw new HtxCheckError("HTX returned an invalid server timestamp.");
    }
    const differenceMs = Math.round(server - (before + after) / 2);
    // Official HTX guidance differs between one and five minutes.
    const problems =
      Math.abs(differenceMs) >= 5_000
        ? [
            "The local clock differs from HTX by at least 5 seconds. Synchronise it with NTP.",
          ]
        : [];
    return {
      output: {
        route,
        serverTime: new Date(server).toISOString(),
        differenceMs,
        roundTripMs: after - before,
        problems,
      },
      failed: problems.length > 0,
    };
  }

  const mainCredentials = loadCredentials("HTX", env);
  if (command === "rotate") {
    const currentPrefix = values.subaccount ? "HTX_SUB" : "HTX";
    const nextPrefix = values.subaccount ? "HTX_SUB_NEW" : "HTX_NEW";
    if (
      loadCredentials(currentPrefix, env).apiKey ===
      loadCredentials(nextPrefix, env).apiKey
    ) {
      throw new HtxCheckError(
        "The replacement API key is the same as the current API key.",
      );
    }
  }
  let inspector = spotClient(mainCredentials, route, transport);
  let mainUid: number;
  if (command === "rotate" && !values.subaccount) {
    // The replacement key can inspect metadata even if the old key expired.
    inspector = spotClient(loadCredentials("HTX_NEW", env), route, transport);
    mainUid = await userId(inspector);
  } else {
    mainUid = await userId(inspector);
  }

  if (command === "inventory") {
    const keys = await keyList(inspector, mainUid);
    const reports = keys.map((key, index) => ({
      key: index + 1,
      current: key.accessKey === mainCredentials.apiKey,
      ...auditKey(key, profile, expectedIps),
    }));
    if (reports.length === 0) {
      throw new HtxCheckError("HTX returned no API keys for the main account.");
    }
    const failed = reports.some((report) => report.problems.length > 0);
    return { output: { profile, keys: reports }, failed };
  }

  if (command === "subaccounts") {
    const main = await inspectKey(
      inspector,
      mainUid,
      mainCredentials.apiKey,
      profile,
      expectedIps,
    );
    const subs = await listSubaccounts(inspector);
    const reports: {
      subaccount: number;
      name: string;
      state: string;
      keys: ReturnType<typeof auditKey>[];
    }[] = [];
    for (const [index, sub] of subs.entries()) {
      // Pace sequential requests to avoid bursts when auditing many subaccounts.
      if (!transport && index > 0) await pause(200);
      const keys = await keyList(inspector, sub.uid);
      reports.push({
        subaccount: index + 1,
        name: sub.subUserName,
        state: sub.userState,
        keys: keys.map((key) => auditKey(key, profile, expectedIps)),
      });
    }
    const failed =
      main.problems.length > 0 ||
      reports.some((sub) => sub.keys.some((key) => key.problems.length > 0));
    return {
      output: { profile, mainKey: main, subaccounts: reports },
      failed,
    };
  }

  const prefix = values.subaccount ? "HTX_SUB" : "HTX";
  const credentials = values.subaccount
    ? loadCredentials("HTX_SUB", env)
    : mainCredentials;
  const client =
    values.subaccount || command === "rotate"
      ? spotClient(credentials, route, transport)
      : inspector;

  const subaccountUids = async () => {
    const subs = await listSubaccounts(inspector);
    return new Set(subs.map((sub) => sub.uid));
  };

  const requireOwner = async (uid: number) => {
    if (values.subaccount) {
      if (uid === mainUid || !(await subaccountUids()).has(uid)) {
        throw new HtxCheckError(
          "The subaccount key does not belong to a subaccount of the main account.",
        );
      }
    } else if (uid !== mainUid) {
      throw new HtxCheckError("The key does not belong to the main account.");
    }
  };

  if (command === "rotate") {
    const replacementPrefix = values.subaccount ? "HTX_SUB_NEW" : "HTX_NEW";
    const nextCredentials = loadCredentials(replacementPrefix, env);
    if (nextCredentials.apiKey === credentials.apiKey) {
      throw new HtxCheckError(
        "The replacement API key is the same as the current API key.",
      );
    }
    const nextClient = spotClient(nextCredentials, route, transport);
    const nextUid = await userId(nextClient);
    await requireOwner(nextUid);
    const next = await inspectKey(
      inspector,
      nextUid,
      nextCredentials.apiKey,
      profile,
      expectedIps,
    );

    let currentUid: number | undefined;
    let current: KeyReport | undefined;
    let currentError: string | undefined;
    try {
      currentUid = await userId(client);
      current = await inspectKey(
        inspector,
        currentUid,
        credentials.apiKey,
        profile,
        expectedIps,
      );
    } catch (error) {
      currentError = describeError(error);
    }

    if (currentUid === undefined && expectedUid === undefined) {
      next.problems.push(
        "Could not identify the current account. Verify the intended account in HTX and rerun with --uid.",
      );
    }
    if (
      (currentUid !== undefined && currentUid !== nextUid) ||
      (expectedUid !== undefined && expectedUid !== nextUid)
    ) {
      next.problems.push(
        "The replacement key does not belong to the same account as the current key.",
      );
    }
    if (next.problems.length === 0) {
      await checkBalances(nextClient, env.HTX_SPOT_ACCOUNT_ID || undefined);
    }
    return {
      output: {
        profile,
        account: values.subaccount ? "subaccount" : "main",
        currentProblems: current?.problems ?? [],
        ...(currentError ? { currentError } : {}),
        replacement: next,
        ...(current
          ? {
              addedPermissions: next.permissions.filter(
                (p) => !current.permissions.includes(p),
              ),
              removedPermissions: current.permissions.filter(
                (p) => !next.permissions.includes(p),
              ),
            }
          : {}),
        verifiedSpotBalanceAccess: next.problems.length === 0,
      },
      failed: next.problems.length > 0,
    };
  }

  const uid = values.subaccount ? await userId(client) : mainUid;
  await requireOwner(uid);
  const report = await inspectKey(
    inspector,
    uid,
    credentials.apiKey,
    profile,
    expectedIps,
  );

  if (command === "stream") {
    if (report.problems.length > 0) {
      return {
        output: { profile, ...report, privateStream: "not checked" },
        failed: true,
      };
    }
    return {
      output: await checkStream(credentials, route),
      failed: false,
    };
  }

  let spotBalanceRows: number | undefined;
  let openOrders: number | undefined;
  if (values.balances) {
    spotBalanceRows = await checkBalances(
      client,
      env.HTX_SPOT_ACCOUNT_ID || undefined,
    );
    openOrders = array(data(await client.getOpenOrders())).length;
  }
  if (futures !== undefined && isFuturesMode(futures)) {
    await checkFutures(credentials, futures, transport);
  }

  return {
    output: {
      route,
      profile,
      account: prefix === "HTX_SUB" ? "subaccount" : "main",
      signing: signatureType(credentials.apiSecret, prefix + "_API_SECRET"),
      ...report,
      ...(spotBalanceRows !== undefined ? { spotBalanceRows, openOrders } : {}),
      ...(futures !== undefined
        ? { futuresAccount: futures, futuresAccess: true }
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
