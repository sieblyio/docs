import { isIP } from "node:net";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DerivativesClient,
  SpotClient,
  WebsocketClient,
  WS_KEY_MAP,
  type CustomFetch,
} from "@siebly/kraken-api";

export type ClientOptions = NonNullable<
  ConstructorParameters<typeof SpotClient>[0]
>;
export type Transport = CustomFetch;
export type Product = "spot" | "futures";

export interface Credentials {
  apiKey: string;
  apiSecret: string;
}

export interface Policy {
  allowed: string[];
  expectedIps?: string[];
}

export interface Report {
  problems: string[];
  notices: string[];
}

const trading: Record<Product, string[]> = {
  spot: ["modify-trades", "close-trades"],
  futures: ["full-access"],
};

const readOnlySpot = new Set([
  "query-funds",
  "query-open-trades",
  "query-closed-trades",
  "query-ledger",
  "create-ws-token",
]);

const knownSpot = new Set([
  ...readOnlySpot,
  ...trading.spot,
  "add-funds",
  "withdraw-funds",
  "earn-funds",
  "export-data",
  "add-withdraw-address",
  "update-withdraw-address",
]);

const advice = new Map<string, string>([
  [
    "EAPI:Invalid key",
    "The API key is invalid. Use a current Spot key, check its expiry and IP whitelist, and do not retry the same key.",
  ],
  [
    "EAPI:Invalid signature",
    "The signature is invalid. Use the private key issued with this API key, encoded as base64 exactly as Kraken provided it.",
  ],
  [
    "EAPI:Invalid nonce",
    "The nonce was rejected. Stop concurrent requests using this key, synchronise the server clock and use separate keys for independent services.",
  ],
  [
    "EGeneral:Permission denied",
    "The key lacks a required permission or the request is outside its restrictions. Check the key settings on Kraken.",
  ],
  [
    "EGeneral:Temporary lockout",
    "Requests from this IP address are temporarily locked out. Stop clients that send invalid keys and wait before trying again.",
  ],
  [
    "EAuth:Account temporary disabled",
    "The Kraken account is temporarily disabled. Review the account and contact Kraken support.",
  ],
  [
    "EAuth:Account unconfirmed",
    "The Kraken account is unconfirmed. Complete the account confirmation on Kraken.",
  ],
  [
    "EAuth:Rate limit exceeded",
    "Rate limit reached. Wait before running the check again.",
  ],
  [
    "EAuth:Too many requests",
    "Too many requests. Wait before running the check again.",
  ],
  [
    "EAPI:Rate limit exceeded",
    "Rate limit reached. Wait before running the check again.",
  ],
  [
    "EGeneral:Too many requests",
    "Too many requests. Wait before running the check again.",
  ],
  [
    "EGeneral:Invalid arguments:otp",
    "Kraken requires valid two-factor authentication for this key.",
  ],
  [
    "EAPI:Invalid otp",
    "Kraken rejected the two-factor authentication value for this key.",
  ],
  [
    "authenticationError",
    "Kraken Futures could not authenticate the request. Use a current Futures key and its matching secret, and check the IP whitelist.",
  ],
  [
    "nonceDuplicate",
    "The Futures nonce was already used. Send a new request with a new nonce.",
  ],
  [
    "nonceBelowThreshold",
    "The Futures nonce is below the accepted threshold. Use an increasing nonce.",
  ],
  [
    "apiLimitExceeded",
    "Rate limit reached. Wait before running the check again.",
  ],
  ["accountInactive", "The Kraken Futures account is inactive."],
  [
    "derivativesTermsNotAccepted",
    "Accept the Kraken derivatives terms before using the Futures API.",
  ],
]);

export class KrakenCheckError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function matchAdvice(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  for (const [label, message] of advice) {
    if (
      value === label ||
      value.startsWith(label + ":") ||
      value.startsWith(label + " ")
    )
      return "Kraken " + label + ": " + message;
  }
  if (value.includes("EGeneral:Invalid arguments") && /\botp\b/i.test(value))
    return "Kraken requires valid two-factor authentication for this key.";
  return undefined;
}

export function describeError(error: unknown): string {
  if (error instanceof KrakenCheckError) return error.message;
  const e = record(error);
  const body = record(e?.body);
  const labels = Array.isArray(body?.error) ? body.error : [body?.error];
  for (const label of [...labels, e?.message, error]) {
    const matched = matchAdvice(label);
    if (matched) return matched;
  }
  if (
    error instanceof Error &&
    error.message.startsWith("Failed to sign request")
  )
    return "Could not sign the request. The API secret must be the base64 private key issued by Kraken.";
  const code = e?.code;
  if (code === 429)
    return "Kraken rate limit reached. Wait before running the check again.";
  if (code === 401 || code === 403)
    return "Kraken rejected the request. Check the selected product, API key, secret, permissions and IP whitelist.";
  if (typeof code === "number" && code >= 500 && code <= 599)
    return "Kraken reported a server error. Wait before running the check again.";
  return "Kraken check failed. Check the network connection, credentials and selected product.";
}

function invalid(what: string): never {
  throw new KrakenCheckError("Kraken returned an invalid " + what + ".");
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new KrakenCheckError("Set " + name + ".");
  if (value !== value.trim())
    throw new KrakenCheckError(
      name + " contains leading or trailing whitespace.",
    );
  if (/[\u0000-\u0020\u007f]/.test(value))
    throw new KrakenCheckError(
      name + " contains whitespace or a control character.",
    );
  if (/^(your_|replace_|changeme$)/i.test(value) || /^<.*>$/.test(value))
    throw new KrakenCheckError(name + " still contains a placeholder.");
  return value;
}

export function credentialPrefix(
  product: Product,
  replacement = false,
): string {
  return (
    "KRAKEN_" +
    (product === "futures" ? "FUTURES_" : "") +
    (replacement ? "NEW_" : "")
  );
}

export function loadCredentials(
  env: NodeJS.ProcessEnv,
  product: Product,
  replacement = false,
): Credentials {
  const prefix = credentialPrefix(product, replacement);
  const apiKey = required(env, prefix + "API_KEY");
  const apiSecret = required(env, prefix + "API_SECRET");
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      apiSecret,
    ) ||
    Buffer.from(apiSecret, "base64").toString("base64") !== apiSecret
  )
    throw new KrakenCheckError(
      prefix +
        "API_SECRET must be the base64 private key exactly as Kraken issued it.",
    );
  return { apiKey, apiSecret };
}

function normaliseIp(ip: string): string | undefined {
  const family = isIP(ip);
  if (!family || ip.includes("%")) return undefined;
  if (family === 4) return ip === "0.0.0.0" ? undefined : ip;
  const normalised = new URL("http://[" + ip + "]/").hostname.slice(1, -1);
  return normalised === "::" ? undefined : normalised;
}

function normaliseRestriction(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const parts = value.split("/");
  if (parts.length === 1) return normaliseIp(value);
  if (parts.length !== 2) return undefined;
  const [ip, prefix] = parts;
  if (ip === undefined || prefix === undefined) return undefined;
  const family = isIP(ip);
  if ((family === 4 && prefix === "32") || (family === 6 && prefix === "128"))
    return normaliseIp(ip);
  return undefined;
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

export function auditRestrictions(
  values: unknown,
  policy: Policy,
): Report & {
  whitelistedAddresses: number;
} {
  if (!Array.isArray(values)) return invalid("IP whitelist");
  const problems: string[] = [];
  if (!values.length) problems.push("The key has no IP whitelist.");
  const ips: string[] = [];
  for (const value of values) {
    const ip = normaliseRestriction(value);
    if (ip === undefined) {
      problems.push(
        "The IP whitelist contains an entry that is not an individual IP address.",
      );
    } else if (!ips.includes(ip)) ips.push(ip);
  }
  const normalised = new Set(problems);
  if (policy.expectedIps && !sameSet(ips, policy.expectedIps))
    normalised.add(
      "The IP whitelist does not match the expected IP addresses.",
    );
  return {
    whitelistedAddresses: values.length,
    problems: [...normalised],
    notices: [],
  };
}

function seconds(value: unknown, what: string): number {
  const n =
    typeof value === "string" && /^[0-9]+$/.test(value)
      ? Number(value)
      : typeof value === "number"
        ? value
        : NaN;
  if (!Number.isSafeInteger(n) || n < 0 || n > 8_640_000_000_000)
    return invalid(what);
  return n;
}

export interface Audit extends Report {
  account?: string;
  output: Record<string, unknown>;
}

export function auditSpot(
  value: unknown,
  policy: Policy,
  now = Date.now(),
): Audit {
  const info = record(value);
  if (!info) return invalid("Spot key information");
  if (
    !Array.isArray(info.permissions) ||
    info.permissions.some((p) => typeof p !== "string")
  )
    return invalid("Spot key permissions");
  const permissions = info.permissions as string[];
  const ip = auditRestrictions(info.ip_allowlist, policy);
  const problems = [...ip.problems];
  const notices: string[] = [];
  for (const permission of new Set(permissions)) {
    if (!knownSpot.has(permission))
      problems.push(
        "The key has an unrecognised permission. Review it on Kraken.",
      );
    else if (
      !readOnlySpot.has(permission) &&
      !policy.allowed.includes(permission)
    )
      problems.push(
        "The key has a permission that this check does not allow: " +
          permission +
          ".",
      );
  }
  for (const permission of policy.allowed)
    if (!permissions.includes(permission))
      notices.push(
        "The key does not have the requested trading permission: " +
          permission +
          ".",
      );

  const expiry = seconds(info.valid_until, "Spot key expiry");
  if (expiry !== 0) {
    if (expiry * 1000 <= now) problems.push("The key has expired.");
    else if (expiry * 1000 - now <= 7 * 24 * 60 * 60 * 1000)
      notices.push("The key expires within seven days. Prepare a replacement.");
  }
  const nonceWindow = seconds(info.nonce_window, "Spot nonce window");
  if (nonceWindow !== 0)
    notices.push(
      "The key has a custom nonce window. Keep the window as small as the application requires.",
    );
  const queryFrom = seconds(info.query_from, "Spot query start");
  const queryTo = seconds(info.query_to, "Spot query end");
  if (typeof info.iban !== "string" || !info.iban)
    return invalid("Spot key account");
  return {
    account: info.iban,
    problems: [...new Set(problems)],
    notices,
    output: {
      permissions: [...new Set(permissions.filter((p) => knownSpot.has(p)))],
      readOnly: permissions.every((p) => readOnlySpot.has(p)),
      whitelistedAddresses: ip.whitelistedAddresses,
      expiresAt: expiry === 0 ? null : new Date(expiry * 1000).toISOString(),
      nonceWindow,
      historicalQueriesRestricted: queryFrom !== 0 || queryTo !== 0,
    },
  };
}

export function auditFutures(value: unknown, policy: Policy): Audit {
  const info = record(value);
  if (!info) return invalid("Futures key information");
  const permissions = record(info.permissions);
  const levels = ["NO_ACCESS", "READ_ONLY", "FULL_ACCESS"];
  if (
    !permissions ||
    typeof permissions.general !== "string" ||
    typeof permissions.transfer !== "string" ||
    !levels.includes(permissions.general) ||
    !levels.includes(permissions.transfer)
  )
    return invalid("Futures key permissions");
  const problems: string[] = [];
  const notices: string[] = [];
  // Newer responses include a list. Check every returned restriction.
  const restrictions: unknown[] = [];
  if (info.allowedCidrBlocks !== undefined) {
    if (!Array.isArray(info.allowedCidrBlocks)) return invalid("IP whitelist");
    restrictions.push(...info.allowedCidrBlocks);
    if (
      info.allowedCidrBlock !== null &&
      info.allowedCidrBlock !== undefined &&
      !restrictions.includes(info.allowedCidrBlock)
    )
      restrictions.push(info.allowedCidrBlock);
  } else if (
    info.allowedCidrBlock !== null &&
    info.allowedCidrBlock !== undefined
  ) {
    restrictions.push(info.allowedCidrBlock);
  }
  const ip = auditRestrictions(restrictions, policy);
  problems.push(...ip.problems);
  if (permissions.general === "NO_ACCESS")
    problems.push("The Futures key has no general API access.");
  if (
    permissions.general === "FULL_ACCESS" &&
    !policy.allowed.includes("full-access")
  )
    problems.push(
      "The Futures key has full access. Use a read-only key unless the application needs to trade.",
    );
  if (permissions.transfer === "FULL_ACCESS")
    problems.push(
      "The Futures key has transfer write access. Disable it for application keys.",
    );
  if (permissions.transfer === "READ_ONLY")
    notices.push("The Futures key has read-only transfer access.");
  if (
    policy.allowed.includes("full-access") &&
    permissions.general !== "FULL_ACCESS"
  )
    notices.push("The Futures key does not have full access.");
  if (typeof info.accountUid !== "string" || !info.accountUid)
    return invalid("Futures key account");
  return {
    account: info.accountUid,
    problems,
    notices,
    output: {
      permissions: {
        general: permissions.general,
        transfer: permissions.transfer,
      },
      readOnly:
        permissions.general === "READ_ONLY" &&
        permissions.transfer !== "FULL_ACCESS",
      whitelistedAddresses: ip.whitelistedAddresses,
    },
  };
}

function clientOptions(
  credentials: Credentials | Record<string, never>,
  transport?: Transport,
): ClientOptions {
  return {
    ...credentials,
    ...(transport ? { customFetchFn: transport } : {}),
  };
}

function spotResult(value: unknown, what: string): unknown {
  const response = record(value);
  if (!response || !Array.isArray(response.error) || response.error.length)
    return invalid(what);
  return response.result;
}

function futuresResult(value: unknown, what: string): Record<string, unknown> {
  const response = record(value);
  if (!response || response.result !== "success") return invalid(what);
  return response;
}

export interface AccessOptions {
  account?: boolean;
  orders?: boolean;
}

export class KeyClient {
  readonly product: Product;
  readonly spot?: SpotClient;
  readonly futures?: DerivativesClient;

  constructor(
    product: Product,
    credentials: Credentials,
    transport?: Transport,
  ) {
    this.product = product;
    const options = clientOptions(credentials, transport);
    if (product === "spot")
      this.spot = new SpotClient(options, { timeout: 10_000 });
    else this.futures = new DerivativesClient(options, { timeout: 10_000 });
  }

  async audit(policy: Policy): Promise<Audit> {
    // Sequential requests keep nonces for one key in order.
    if (this.spot)
      return auditSpot(
        spotResult(await this.spot.getApiKeyInfo(), "Spot key information"),
        policy,
      );
    if (this.futures)
      return auditFutures(await this.futures.checkApiKeyV3(), policy);
    throw new KrakenCheckError("Unknown Kraken product.");
  }

  async check(
    policy: Policy,
    options: AccessOptions,
    existing?: Audit,
  ): Promise<Audit> {
    const audited = existing ?? (await this.audit(policy));
    const problems = [...audited.problems];
    const notices = [...audited.notices];
    const access: Record<string, number> = {};
    const spotPermissions = Array.isArray(audited.output.permissions)
      ? (audited.output.permissions as string[])
      : [];

    // Skip account requests when the key fails the policy check.
    if (problems.length && (options.account || options.orders))
      notices.push(
        "Skipped account requests because the key failed the policy check.",
      );
    else {
      if (this.spot) {
        if (options.account) {
          if (!spotPermissions.includes("query-funds"))
            problems.push("The Spot key needs query-funds to read balances.");
          else {
            const balances = record(
              spotResult(await this.spot.getAccountBalance(), "Spot balances"),
            );
            if (!balances) return invalid("Spot balances");
            access.balances = Object.keys(balances).length;
          }
        }
        if (options.orders) {
          if (!spotPermissions.includes("query-open-trades"))
            problems.push(
              "The Spot key needs query-open-trades to read open orders.",
            );
          else {
            const orders = record(
              spotResult(await this.spot.getOpenOrders(), "Spot open orders"),
            );
            const open = record(orders?.open);
            if (!open) return invalid("Spot open orders");
            access.openOrders = Object.keys(open).length;
          }
        }
      } else if (this.futures) {
        if (options.account) {
          const accounts = record(
            futuresResult(await this.futures.getAccounts(), "Futures accounts")
              .accounts,
          );
          if (!accounts) return invalid("Futures accounts");
          access.accounts = Object.keys(accounts).length;
        }
        if (options.orders) {
          const orders = futuresResult(
            await this.futures.getOpenOrders(),
            "Futures open orders",
          ).openOrders;
          if (!Array.isArray(orders)) return invalid("Futures open orders");
          access.openOrders = orders.length;
        }
      }
    }
    return {
      ...(audited.account ? { account: audited.account } : {}),
      problems,
      notices,
      output: { ...audited.output, ...access, problems, notices },
    };
  }
}

export interface PrivateStream {
  on(
    event: "response" | "exception" | "reconnecting",
    listener: (message: any) => void,
  ): unknown;
  subscribe(
    topic: "balances",
    key: "spotPrivateV2" | "derivativesPrivateV1",
  ): unknown;
  closeAll(force?: boolean): void;
}

export async function checkStream(
  product: Product,
  credentials: Credentials,
  timeoutMs = 15_000,
  factory?: () => PrivateStream,
): Promise<{ privateStream: string; problems: string[] }> {
  const logger = { trace: () => {}, info: () => {}, error: () => {} };
  const ws: PrivateStream =
    factory?.() ?? new WebsocketClient({ ...credentials }, logger);
  const key =
    product === "spot"
      ? WS_KEY_MAP.spotPrivateV2
      : WS_KEY_MAP.derivativesPrivateV1;
  try {
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => {
        fail(
          new KrakenCheckError(
            "Timed out waiting for the private WebSocket subscription.",
          ),
        );
      }, timeoutMs);
      const finish = (error?: KrakenCheckError) => {
        clearTimeout(timer);
        if (error) fail(error);
        else done();
      };
      ws.on("response", (message: unknown) => {
        const event = record(message);
        if (
          product === "spot" &&
          event?.method === "subscribe" &&
          record(event.result)?.channel === "balances"
        ) {
          if (event.success === true) finish();
          else
            finish(
              new KrakenCheckError(
                "Kraken rejected the private Spot WebSocket subscription.",
              ),
            );
        } else if (
          product === "futures" &&
          event?.event === "subscribed" &&
          event.feed === "balances"
        )
          finish();
      });
      ws.on("exception", () => {
        finish(
          new KrakenCheckError(
            "Private WebSocket error. Check the key, secret, WebSocket permission and IP whitelist.",
          ),
        );
      });
      ws.on("reconnecting", () => {
        finish(
          new KrakenCheckError(
            "The private WebSocket disconnected before confirming the subscription.",
          ),
        );
      });
      try {
        ws.subscribe("balances", key);
      } catch {
        finish(
          new KrakenCheckError(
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

export interface Result {
  output: Record<string, unknown>;
  failed: boolean;
}

const commands = ["clock", "local", "check", "rotate", "stream"];
const usage =
  "Usage: kraken-api-key.mts <clock|local|check|rotate|stream> " +
  "[--product spot|futures] [--account] [--orders] [--allow modify-trades,close-trades]";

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
        product: { type: "string" },
        account: { type: "boolean" },
        orders: { type: "boolean" },
        allow: { type: "string" },
      },
    });
  } catch {
    throw new KrakenCheckError(usage);
  }
  const { values, positionals } = parsed;
  const command = positionals[0];
  if (positionals.length !== 1 || !command || !commands.includes(command))
    throw new KrakenCheckError(usage);
  const product = values.product ?? "spot";
  if (product !== "spot" && product !== "futures")
    throw new KrakenCheckError("--product must be spot or futures.");
  if (command === "clock" && values.product !== undefined)
    throw new KrakenCheckError(
      "clock reads the public Spot server time and does not accept --product.",
    );
  const isCheck = command === "check" || command === "rotate";
  if (!isCheck && (values.account || values.orders))
    throw new KrakenCheckError(
      "--account and --orders are available for check and rotate.",
    );
  if (!isCheck && command !== "stream" && values.allow !== undefined)
    throw new KrakenCheckError(
      "--allow is available for check, rotate and stream.",
    );
  const allowed =
    values.allow === undefined
      ? []
      : [...new Set(values.allow.split(",").map((p) => p.trim()))];
  if (allowed.some((p) => !trading[product].includes(p)))
    throw new KrakenCheckError(
      "--allow for " +
        product +
        " accepts only " +
        trading[product].join(", ") +
        ".",
    );
  const result = (
    output: Record<string, unknown>,
    problems: string[],
  ): Result => ({
    output: { ...(command === "clock" ? {} : { product }), ...output },
    failed: problems.length > 0,
  });

  const policy: Policy = { allowed };
  const ipName = credentialPrefix(product) + "EXPECTED_IPS";
  if (env[ipName] !== undefined) {
    const ips = parseIps(env[ipName] ?? "");
    if (!ips)
      throw new KrakenCheckError(
        ipName + " must contain comma-separated individual IP addresses.",
      );
    policy.expectedIps = ips;
  }

  if (command === "clock") {
    const client = new SpotClient(clientOptions({}, transport), {
      timeout: 10_000,
    });
    const before = Date.now();
    const server = record(
      spotResult(await client.getServerTime(), "server time"),
    )?.unixtime;
    const after = Date.now();
    if (typeof server !== "number" || !Number.isFinite(server) || server <= 0)
      return invalid("server time");
    const differenceMs = Math.round(server * 1000 - (before + after) / 2);
    const problems =
      Math.abs(differenceMs) >= 5_000
        ? ["Synchronise the server clock before sending signed requests."]
        : [];
    return result({ differenceMs, problems }, problems);
  }

  const credentials = loadCredentials(env, product);
  if (
    env.KRAKEN_API_KEY &&
    env.KRAKEN_FUTURES_API_KEY &&
    env.KRAKEN_API_KEY === env.KRAKEN_FUTURES_API_KEY
  )
    throw new KrakenCheckError(
      "Spot and Futures require separate API keys. Check KRAKEN_API_KEY and KRAKEN_FUTURES_API_KEY.",
    );
  const replacement =
    command === "rotate" ? loadCredentials(env, product, true) : undefined;
  if (
    replacement &&
    (replacement.apiKey === credentials.apiKey ||
      replacement.apiSecret === credentials.apiSecret)
  )
    throw new KrakenCheckError(
      "The replacement must be a newly created key with a different API key and secret.",
    );
  if (command === "local")
    return result(
      {
        credentials: "present",
        expectedAddresses: policy.expectedIps?.length ?? null,
      },
      [],
    );

  const client = new KeyClient(product, credentials, transport);

  if (command === "stream") {
    const audited = await client.audit(policy);
    const problems = [...audited.problems];
    if (product === "spot") {
      const permissions = audited.output.permissions as string[];
      for (const permission of ["create-ws-token"])
        if (!permissions.includes(permission))
          problems.push(
            "The Spot key needs " +
              permission +
              " for the private balance stream.",
          );
    }
    if (problems.length)
      return result({ privateStream: "not checked", problems }, problems);
    const stream = await checkStream(
      product,
      credentials,
      15_000,
      streamFactory,
    );
    return result({ channel: "balances", ...stream }, stream.problems);
  }

  if (!replacement) {
    const checked = await client.check(policy, values);
    return result(checked.output, checked.problems);
  }

  const current = await client.audit(policy);
  const nextClient = new KeyClient(product, replacement, transport);
  const next = await nextClient.audit(policy);
  const sameAccount =
    Boolean(current.account) && current.account === next.account;
  const problems: string[] = [];
  let checked = next;
  if (!sameAccount)
    problems.push(
      "The current and replacement keys belong to different accounts.",
    );
  else checked = await nextClient.check(policy, values, next);

  problems.push(...checked.problems);
  if (product === "spot") {
    const oldPermissions = current.output.permissions as string[];
    const newPermissions = next.output.permissions as string[];
    const missing = oldPermissions.filter((p) => !newPermissions.includes(p));
    // Only report loss of permissions that the policy accepts.
    const required = oldPermissions.filter(
      (p) => readOnlySpot.has(p) || allowed.includes(p),
    );
    if (missing.some((p) => required.includes(p)))
      problems.push(
        "The replacement key lacks permissions used by the current key. Review the replacement before deploying it.",
      );
  } else if (
    record(current.output.permissions)?.general === "FULL_ACCESS" &&
    allowed.includes("full-access") &&
    record(next.output.permissions)?.general !== "FULL_ACCESS"
  )
    problems.push(
      "The replacement Futures key lacks the full access used by the current key.",
    );

  return result(
    {
      current: current.output,
      replacement: checked.output,
      sameAccount,
      ready: problems.length === 0,
      problems: [...new Set(problems)],
    },
    problems,
  );
}

async function main() {
  try {
    const result = await run(process.argv.slice(2));
    console.log(JSON.stringify(result.output, null, 2));
    if (result.failed) process.exitCode = 1;
  } catch (error) {
    console.error(describeError(error));
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await main();
