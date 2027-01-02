import { generateKeyPairSync, createPrivateKey } from "node:crypto";
import { access, readFile, writeFile, unlink } from "node:fs/promises";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  RestClientV5,
  WebsocketClient,
  type APIResponseV3,
  type ApiKeyInfoV5,
  type RestClientOptions,
} from "bybit-api";

export type Environment = "mainnet" | "testnet" | "demo";
export type Profile = "read-only" | "spot" | "derivatives" | "options";

const advice = new Map<number, string>([
  [
    10002,
    "The request timestamp is outside the receive window. Synchronise the server clock.",
  ],
  [
    10003,
    "The API key is invalid. Check that it belongs to the selected environment and has not been deleted.",
  ],
  [
    10004,
    "The signature is invalid. Check the secret or RSA private key and remove accidental whitespace.",
  ],
  [
    10005,
    "Permission denied. Check the key permissions and whether the operation requires a master account.",
  ],
  [10006, "Rate limit reached. Wait before running the check again."],
  [
    10007,
    "User authentication failed. Check the account and key in Bybit API management.",
  ],
  [
    10010,
    "The request came from an IP address that is not in the key whitelist. Check the server outbound IP address.",
  ],
  [
    33004,
    "The API key has expired. Create a replacement key with the same restrictions.",
  ],
]);

export class BybitCheckError extends Error {
  readonly code: number | undefined;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

export function describeError(error: unknown): string {
  if (error instanceof BybitCheckError) return error.message;
  const outer = record(error);
  const body = record(outer?.body);
  const code =
    typeof outer?.retCode === "number"
      ? outer.retCode
      : typeof body?.retCode === "number"
        ? body.retCode
        : undefined;
  if (code !== undefined) {
    return (
      "Bybit " +
      code +
      ": " +
      (advice.get(code) ?? "The request failed. See the Bybit error reference.")
    );
  }
  if (outer?.code === 403 || outer?.code === 429) {
    return (
      "Bybit returned HTTP " +
      String(outer.code) +
      ". Check regional access or reduce the request rate."
    );
  }
  return "The Bybit request failed. Check the network connection, credentials and selected environment.";
}

function resultOf<T>(response: APIResponseV3<T>): T {
  if (response.retCode !== 0) {
    throw new BybitCheckError(
      "Bybit " +
        response.retCode +
        ": " +
        (advice.get(response.retCode) ??
          "The request failed. See the Bybit error reference."),
      response.retCode,
    );
  }
  if (response.result === undefined || response.result === null) {
    throw new BybitCheckError("Bybit returned no result.");
  }
  return response.result;
}

function prefixes(environment: Environment) {
  if (environment === "testnet") return "BYBIT_TESTNET";
  if (environment === "demo") return "BYBIT_DEMO";
  return "BYBIT";
}

export interface Credentials {
  key: string;
  secret: string;
  kind: "HMAC" | "RSA";
}

export function credentialNames(environment: Environment, replacement = false) {
  const prefix = prefixes(environment) + (replacement ? "_NEW" : "");
  return {
    key: prefix + "_API_KEY",
    secret: prefix + "_API_SECRET",
    rsa: prefix + "_RSA_PRIVATE_KEY_PATH",
  };
}

export async function loadCredentials(
  environment: Environment,
  replacement = false,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Credentials> {
  const names = credentialNames(environment, replacement);
  const key = env[names.key];
  const secret = env[names.secret];
  const rsaPath = env[names.rsa];
  if (!key) throw new BybitCheckError("Set " + names.key + ".");
  if (Boolean(secret) === Boolean(rsaPath)) {
    throw new BybitCheckError(
      "Set exactly one of " + names.secret + " and " + names.rsa + ".",
    );
  }
  if (key.trim() !== key || (secret && secret.trim() !== secret)) {
    throw new BybitCheckError(
      "Remove leading or trailing whitespace from " +
        names.key +
        " and " +
        names.secret +
        ".",
    );
  }
  if (rsaPath) {
    let pem: string;
    try {
      pem = (await readFile(rsaPath, "utf8")).trim();
      const parsed = createPrivateKey(pem);
      if (
        parsed.asymmetricKeyType !== "rsa" ||
        !/-----BEGIN (RSA )?PRIVATE KEY-----/.test(pem)
      ) {
        throw new Error(
          "Expected an unencrypted RSA private key in PEM format.",
        );
      }
    } catch {
      throw new BybitCheckError(
        names.rsa +
          " must point to a readable, unencrypted RSA private key in PEM format.",
      );
    }
    return { key, secret: pem, kind: "RSA" };
  }
  return { key, secret: secret as string, kind: "HMAC" };
}

export function environmentOptions(
  environment: Environment,
): RestClientOptions {
  return {
    testnet: environment === "testnet",
    demoTrading: environment === "demo",
  };
}

export interface KeyReport {
  readOnly: boolean;
  masterAccount: boolean;
  signing: "HMAC" | "RSA";
  whitelistedAddresses: number;
  permissions: string[];
  expiresAt: string | null;
  problems: string[];
  warnings: string[];
}

const allowedWrites: Record<
  Profile,
  Partial<Record<keyof ApiKeyInfoV5["permissions"], string[]>>
> = {
  "read-only": {},
  spot: { Spot: ["SpotTrade"] },
  derivatives: {
    ContractTrade: ["Order", "Position"],
    Derivatives: ["DerivativesTrade"],
  },
  options: { Options: ["OptionsTrade"] },
};

function permissionName(group: string, permission: string): string {
  return group + "." + permission;
}

export function auditKey(
  info: ApiKeyInfoV5,
  profile: Profile,
  now = Date.now(),
): KeyReport {
  const problems: string[] = [];
  const warnings: string[] = [];
  const readOnly = info.readOnly === 1;
  const ips = Array.isArray(info.ips) ? info.ips : [];
  if (
    ips.length === 0 ||
    ips.some(
      (ip) =>
        !ip.trim() ||
        ["*", "0.0.0.0", "0.0.0.0/0", "::", "::/0"].includes(ip.trim()),
    )
  ) {
    problems.push(
      "Restrict the key to a strict IP whitelist containing only your server outbound addresses.",
    );
  }
  if (info.readOnly !== 0 && info.readOnly !== 1) {
    problems.push("Bybit returned an unknown read-only setting.");
  }

  const permissions: string[] = [];
  const groups = Object.entries(info.permissions ?? {}) as [
    keyof ApiKeyInfoV5["permissions"],
    string[] | undefined,
  ][];
  for (const [group, values] of groups) {
    for (const permission of values ?? []) {
      const name = permissionName(group, permission);
      permissions.push(name);
      if (group === "Wallet") {
        problems.push(
          "Remove wallet permission " +
            name +
            ". This policy disallows transfers and withdrawals.",
        );
      } else if (
        !readOnly &&
        !allowedWrites[profile][group]?.includes(permission)
      ) {
        problems.push(
          "Remove " +
            name +
            ", which the " +
            profile +
            " profile does not need.",
        );
      }
    }
  }

  if (profile === "read-only") {
    if (!readOnly) problems.push("Use a read-only key for this application.");
  } else if (readOnly) {
    problems.push(
      "The key is read-only and cannot trade with the " + profile + " profile.",
    );
  } else {
    const needed = Object.entries(allowedWrites[profile]).flatMap(
      ([group, values]) =>
        (values ?? []).map((value) => permissionName(group, value)),
    );
    if (!needed.some((name) => permissions.includes(name))) {
      problems.push(
        "The key has no trading permission for the " + profile + " profile.",
      );
    }
  }

  let expiresAt: string | null = null;
  const expiry = info.expiredAt ? Date.parse(info.expiredAt) : NaN;
  if (Number.isFinite(expiry) && expiry > 0) {
    expiresAt = new Date(expiry).toISOString();
    if (expiry <= now) {
      problems.push("The API key has expired. Create a replacement.");
    } else if (expiry - now <= 14 * 24 * 60 * 60 * 1000) {
      warnings.push(
        "The API key expires within 14 days. Prepare a replacement.",
      );
    }
  }

  return {
    readOnly,
    masterAccount: info.isMaster,
    signing: info.rsaPublicKey ? "RSA" : "HMAC",
    whitelistedAddresses: ips.length,
    permissions: permissions.sort(),
    expiresAt,
    problems,
    warnings,
  };
}

export type Transport = RestClientOptions["customFetchFn"];

export function restClient(
  environment: Environment,
  credentials?: Pick<Credentials, "key" | "secret">,
  transport?: Transport,
): RestClientV5 {
  return new RestClientV5(
    {
      ...environmentOptions(environment),
      ...(credentials
        ? { key: credentials.key, secret: credentials.secret }
        : {}),
      recv_window: 5000,
      throwExceptions: false,
      ...(transport ? { customFetchFn: transport } : {}),
    },
    { timeout: 10_000 },
  );
}

export async function checkClock(
  client: RestClientV5,
  environment: Environment,
) {
  const before = Date.now();
  const time = resultOf(await client.getServerTime());
  const after = Date.now();
  const server = Number(time.timeNano) / 1_000_000;
  if (!Number.isFinite(server))
    throw new BybitCheckError("Bybit returned an invalid server time.");
  const offsetMs = Math.round(server - (before + after) / 2);
  return {
    environment,
    offsetMs,
    roundTripMs: after - before,
    problems:
      Math.abs(offsetMs) > 2000
        ? [
            "The local clock differs from Bybit by more than two seconds. Synchronise it with NTP.",
          ]
        : [],
  };
}

export async function inspectKey(
  client: RestClientV5,
  profile: Profile,
): Promise<{ info: ApiKeyInfoV5; report: KeyReport }> {
  const info = resultOf(await client.getQueryApiKey());
  return { info, report: auditKey(info, profile) };
}

async function verifyWallet(client: RestClientV5) {
  const wallet = resultOf(
    await client.getWalletBalance({ accountType: "UNIFIED" }),
  );
  return { walletVerified: true, accountRecords: wallet.list.length };
}

export async function inspectSubaccount(
  client: RestClientV5,
  subMemberId: string,
  profile: Profile,
) {
  const keys: ApiKeyInfoV5[] = [];
  const seen = new Set<string>();
  let cursor = "";
  do {
    const page = resultOf(
      await client.getSubAccountAllApiKeys({
        subMemberId,
        limit: 20,
        ...(cursor ? { cursor } : {}),
      }),
    );
    keys.push(...page.result);
    cursor = page.nextPageCursor ?? "";
    if (cursor) {
      if (seen.has(cursor) || seen.size >= 100) {
        throw new BybitCheckError("Subaccount key pagination did not finish.");
      }
      seen.add(cursor);
    }
  } while (cursor);
  return keys.map((key, index) => ({
    keyNumber: index + 1,
    ...auditKey(key, profile),
  }));
}

export async function generateRsaPair(path: string) {
  const publicPath = path + ".pub";
  for (const target of [path, publicPath]) {
    try {
      await access(target);
    } catch (error) {
      if (record(error)?.code === "ENOENT") continue;
      throw new BybitCheckError("Cannot access the requested RSA output path.");
    }
    throw new BybitCheckError("Refusing to overwrite " + target + ".");
  }
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  await writeFile(path, pair.privateKey, { mode: 0o600, flag: "wx" });
  try {
    await writeFile(publicPath, pair.publicKey, { mode: 0o644, flag: "wx" });
  } catch (error) {
    await unlink(path);
    throw error;
  }
  return { privateKeyPath: path, publicKeyPath: publicPath };
}

export async function checkStream(
  environment: Environment,
  credentials: Credentials,
) {
  const ws = new WebsocketClient({
    key: credentials.key,
    secret: credentials.secret,
    testnet: environment === "testnet",
    demoTrading: environment === "demo",
  });
  try {
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => {
        fail(
          new BybitCheckError(
            "Timed out waiting for the private WebSocket subscription.",
          ),
        );
      }, 15_000);
      const finish = (error?: BybitCheckError) => {
        clearTimeout(timer);
        if (error) fail(error);
        else done();
      };
      ws.on("response", (message) => {
        if (message.op === "auth" && message.success === false) {
          finish(
            new BybitCheckError(
              "Private WebSocket authentication failed. Check the key, IP whitelist and environment.",
            ),
          );
        } else if (message.op === "subscribe") {
          if (message.success === true) finish();
          else
            finish(
              new BybitCheckError(
                "Bybit rejected the private WebSocket subscription.",
              ),
            );
        }
      });
      ws.on("exception", () => {
        finish(
          new BybitCheckError(
            "Private WebSocket error. Check the key, IP whitelist and environment.",
          ),
        );
      });
      void Promise.all(ws.subscribeV5("wallet", "linear")).catch(() => {
        finish(
          new BybitCheckError(
            "Could not subscribe to the private WebSocket stream.",
          ),
        );
      });
    });
  } finally {
    ws.closeAll(true);
  }
  return { environment, privateStream: "subscribed", problems: [] as string[] };
}

const profiles: Profile[] = ["read-only", "spot", "derivatives", "options"];
const environments: Environment[] = ["mainnet", "testnet", "demo"];

function isProfile(value: string): value is Profile {
  return (profiles as string[]).includes(value);
}
function isEnvironment(value: string): value is Environment {
  return (environments as string[]).includes(value);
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
        env: { type: "string", default: "testnet" },
        profile: { type: "string", default: "read-only" },
        sub: { type: "string" },
        out: { type: "string" },
        wallet: { type: "boolean", default: false },
      },
    });
  } catch {
    throw new BybitCheckError(
      "Invalid command options. Use clock, check, rotate, subaccounts, stream or rsa.",
    );
  }
  const { values, positionals } = parsed;
  const command = positionals[0] ?? "clock";
  if (positionals.length > 1)
    throw new BybitCheckError("Use one command at a time.");
  const environment = values.env;
  const profile = values.profile;
  if (!isEnvironment(environment))
    throw new BybitCheckError("Use --env mainnet, testnet or demo.");
  if (!isProfile(profile))
    throw new BybitCheckError(
      "Use --profile read-only, spot, derivatives or options.",
    );

  if (command === "rsa") {
    if (!values.out)
      throw new BybitCheckError("Use rsa --out /path/to/private-key.pem.");
    return { output: await generateRsaPair(values.out), failed: false };
  }
  if (command === "clock") {
    const clock = await checkClock(
      restClient(environment, undefined, transport),
      environment,
    );
    return { output: clock, failed: clock.problems.length > 0 };
  }
  if (!["check", "rotate", "subaccounts", "stream"].includes(command)) {
    throw new BybitCheckError(
      "Use clock, check, rotate, subaccounts, stream or rsa.",
    );
  }
  if (env.BYBITTRACE) {
    throw new BybitCheckError(
      "Unset BYBITTRACE to keep signed requests out of logs.",
    );
  }

  const credentials = await loadCredentials(environment, false, env);
  const client = restClient(environment, credentials, transport);

  if (command === "stream") {
    return {
      output: await checkStream(environment, credentials),
      failed: false,
    };
  }

  if (command === "rotate") {
    const replacement = await loadCredentials(environment, true, env);
    if (replacement.key === credentials.key) {
      throw new BybitCheckError(
        "The replacement API key is the same as the current key.",
      );
    }
    const next = restClient(environment, replacement, transport);
    if (environment === "demo") {
      const current = await verifyWallet(client);
      const updated = await verifyWallet(next);
      return {
        output: {
          environment,
          current,
          replacement: updated,
          note: "Both demo keys can read a wallet. Review the replacement key restrictions in Bybit Demo Trading.",
        },
        failed: false,
      };
    }
    const [current, updated] = await Promise.all([
      inspectKey(client, profile),
      inspectKey(next, profile),
    ]);
    const problems = [...updated.report.problems];
    if (current.info.userID !== updated.info.userID) {
      problems.push(
        "The replacement key belongs to a different Bybit account.",
      );
    }
    return {
      output: {
        environment,
        profile,
        current: current.report,
        replacement: updated.report,
        sameAccount: current.info.userID === updated.info.userID,
        addedPermissions: updated.report.permissions.filter(
          (p) => !current.report.permissions.includes(p),
        ),
        removedPermissions: current.report.permissions.filter(
          (p) => !updated.report.permissions.includes(p),
        ),
        problems,
      },
      failed: problems.length > 0,
    };
  }

  if (command === "subaccounts") {
    if (environment === "demo") {
      throw new BybitCheckError(
        "Review demo API keys in Bybit Demo Trading. Use --env demo with check to verify a demo key.",
      );
    }
    if (!values.sub) {
      const subs = resultOf(await client.getSubUIDList());
      return {
        output: { environment, subMemberIds: subs.subMembers.map((sub) => sub.uid) },
        failed: false,
      };
    }
    if (!/^\d+$/.test(values.sub))
      throw new BybitCheckError("--sub must be a numeric subaccount UID.");
    const keys = await inspectSubaccount(client, values.sub, profile);
    return {
      output: { environment, profile, keys },
      failed: keys.some((key) => key.problems.length > 0),
    };
  }

  if (environment === "demo") {
    const wallet = await verifyWallet(client);
    return {
      output: {
        environment,
        ...wallet,
        note: "Demo trading verifies access with a wallet request. Review the key IP whitelist and permissions in Bybit Demo Trading.",
      },
      failed: false,
    };
  }

  const { report } = await inspectKey(client, profile);
  const wallet = values.wallet ? await verifyWallet(client) : {};
  return {
    output: { environment, profile, ...report, ...wallet },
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
