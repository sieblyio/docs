import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type UserRoleResponse,
  type AccountRequest,
  type MultiSigSigners,
  type ExtraAgent,
  type PerpAccountSummaryResponse,
  type SpotBalancesResponse,
  type SubAccount,
  type SpotBalance,
} from '@siebly/hyperliquid-api';

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    user: { type: 'string' },
    users: { type: 'string' },
    signer: { type: 'string' },
    signers: { type: 'string' },
    threshold: { type: 'string' },
    dex: { type: 'string' },
    every: { type: 'string' },
    count: { type: 'string' },
    out: { type: 'string' },
    from: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h' },
  },
});

const network = v.testnet ? 'testnet' : 'mainnet';
const client = new RestClient({ testnet: v.testnet ?? false });

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function must<T>(value: T | undefined, error: string): T {
  if (value === undefined || value === '') throw new Error(error);
  return value;
}
function int(
  value: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (
    (value !== undefined && !value.trim()) ||
    !Number.isSafeInteger(n) ||
    n < min ||
    n > max
  )
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  return n;
}
function address(value: string | undefined): string {
  const a = must(value, 'Pass a public wallet address.').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(a))
    throw new Error(
      'Expected a public 0x address with 40 hexadecimal characters.',
    );
  return a.toLowerCase();
}
function list(value: string, max = 10): string[] {
  const result = [
    ...new Set(
      value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (!result.length || result.length > max)
    throw new Error('Pass between 1 and ' + max + ' comma-separated values.');
  return result;
}
function addresses(value: string | undefined, name: string): string[] {
  return [...new Set(list(must(value, 'Pass --' + name + '.')).map(address))];
}
async function limited<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  concurrency = 3,
): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  return out;
}
async function timed<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Request timed out after ' + ms + ' ms.')),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function output(data: unknown): Promise<void> {
  const text = JSON.stringify(data, null, 2) + '\n';
  if (v.out) {
    await writeFile(v.out, text, { flag: 'wx' });
    console.error('Saved ' + v.out);
  } else process.stdout.write(text);
}

interface Snapshot {
  kind: 'hyperliquid-multisig';
  network: string;
  checkedAt: string;
  user: string;
  role: string;
  owner: string | null;
  enabled: boolean;
  threshold: number | null;
  signers: string[];
  agents: {
    address: string;
    name: string | null;
    expiresAt: string | null;
    expired: boolean;
  }[];
}

function roleName(role: UserRoleResponse): string {
  return role.role;
}
function ownerOf(role: UserRoleResponse): string | null {
  if (role.role === 'agent') return role.data.user.toLowerCase();
  if (role.role === 'subAccount') return role.data.master.toLowerCase();
  return null;
}

async function inspect(user: string): Promise<Snapshot> {
  const request: AccountRequest = { user };
  const [role, multi, agents] = await Promise.all([
    timed(client.getUserRole({ user }), 10000),
    timed<MultiSigSigners | null>(client.getMultiSigSigners(request), 10000),
    timed<ExtraAgent[]>(client.getExtraAgents(request), 10000),
  ]);
  return {
    kind: 'hyperliquid-multisig',
    network,
    checkedAt: new Date().toISOString(),
    user,
    role: roleName(role),
    owner: ownerOf(role),
    enabled: multi !== null,
    threshold: multi?.threshold ?? null,
    signers: multi
      ? multi.authorizedUsers.map((s) => s.toLowerCase()).sort()
      : [],
    agents: agents
      .map((a) => ({
        address: a.address.toLowerCase(),
        name: a.name ?? null,
        expiresAt:
          a.validUntil === null ? null : new Date(a.validUntil).toISOString(),
        expired: a.validUntil !== null && a.validUntil <= Date.now(),
      }))
      .sort((a, b) => a.address.localeCompare(b.address)),
  };
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}
async function load(file: string): Promise<Snapshot> {
  const data: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (
    !isRecord(data) ||
    data.kind !== 'hyperliquid-multisig' ||
    typeof data.user !== 'string' ||
    typeof data.checkedAt !== 'string' ||
    typeof data.network !== 'string' ||
    typeof data.enabled !== 'boolean' ||
    !(data.threshold === null || typeof data.threshold === 'number') ||
    !Array.isArray(data.signers) ||
    !data.signers.every((s) => typeof s === 'string') ||
    !Array.isArray(data.agents) ||
    !data.agents.every((a) => isRecord(a) && typeof a.address === 'string')
  )
    throw new Error('Expected a snapshot saved by the inspect command.');
  if (data.network !== network)
    throw new Error(
      'The snapshot belongs to Hyperliquid ' + data.network + '.',
    );
  return data as unknown as Snapshot;
}

function compare(before: Snapshot, after: Snapshot) {
  const oldAgents = new Map(before.agents.map((a) => [a.address, a]));
  const newAgents = new Map(after.agents.map((a) => [a.address, a]));
  const addedSigners = after.signers.filter((s) => !before.signers.includes(s));
  const removedSigners = before.signers.filter(
    (s) => !after.signers.includes(s),
  );
  const addedAgents = after.agents.filter((a) => !oldAgents.has(a.address));
  const removedAgents = before.agents.filter((a) => !newAgents.has(a.address));
  const changedAgents = after.agents.filter((a) => {
    const b = oldAgents.get(a.address);
    return (
      b !== undefined &&
      (b.name !== a.name ||
        b.expiresAt !== a.expiresAt ||
        b.expired !== a.expired)
    );
  });
  const configurationChanged =
    before.enabled !== after.enabled || before.threshold !== after.threshold;
  return {
    changed:
      configurationChanged ||
      [
        addedSigners,
        removedSigners,
        addedAgents,
        removedAgents,
        changedAgents,
      ].some((a) => a.length > 0),
    previous: { enabled: before.enabled, threshold: before.threshold },
    current: { enabled: after.enabled, threshold: after.threshold },
    addedSigners,
    removedSigners,
    addedAgents,
    removedAgents,
    changedAgents,
  };
}

async function main(): Promise<void> {
  const command = positionals[0] ?? 'inspect';
  if (positionals.length > 1) throw new Error('Pass only one command.');
  if (v.help) {
    console.log(
      'Commands: inspect, check, find, balances, diff, watch. Add --testnet for Hyperliquid Testnet.',
    );
    return;
  }
  if (command === 'find') {
    const signer = address(v.signer);
    const users = addresses(v.users, 'users');
    const accounts = await limited(users, async (user) => {
      const s = await inspect(user);
      const agent = s.agents.find((a) => a.address === signer);
      return {
        user,
        role: s.role,
        multisigEnabled: s.enabled,
        isMultisigSigner: s.signers.includes(signer),
        threshold: s.threshold,
        isUnexpiredApiWallet: agent !== undefined && !agent.expired,
        isAccountAddress: signer === user,
      };
    });
    await output({
      network,
      signer,
      matchingAccounts: accounts.filter(
        (a) =>
          a.isMultisigSigner || a.isUnexpiredApiWallet || a.isAccountAddress,
      ).length,
      accounts,
    });
    return;
  }
  if (!['inspect', 'check', 'balances', 'diff', 'watch'].includes(command))
    throw new Error(
      'Unknown command: ' +
        command +
        '. Use inspect, check, find, balances, diff or watch.',
    );
  const user = address(v.user);

  if (command === 'inspect') {
    const s = await inspect(user);
    if (v.from) throw new Error('--from is used by diff.');
    await output(s);
    return;
  }

  if (command === 'check') {
    const expected =
      v.signers === undefined ? undefined : addresses(v.signers, 'signers');
    const signer = v.signer === undefined ? undefined : address(v.signer);
    const approved =
      v.users === undefined ? undefined : addresses(v.users, 'users');
    const threshold =
      v.threshold === undefined
        ? undefined
        : int(v.threshold, 1, 'threshold', 1, 100);
    const s = await inspect(user);
    const enriched = await limited(s.signers, async (address) => {
      const role = await timed(client.getUserRole({ user: address }), 10000);
      return { address, role: role.role, owner: ownerOf(role) };
    });
    const warnings: string[] = [];
    if (!s.enabled)
      warnings.push('This account has no multisig configuration.');
    if (s.enabled && s.threshold !== null) {
      if (s.threshold === 1)
        warnings.push(
          'One signer is sufficient to authorise a multisig action.',
        );
      if (s.threshold < 1 || s.threshold > s.signers.length)
        warnings.push(
          'The threshold cannot be satisfied by the listed signers.',
        );
      if (s.threshold === s.signers.length && s.signers.length > 1)
        warnings.push(
          'Every signer is required; losing access to one wallet prevents multisig approval.',
        );
    }
    if (s.agents.some((a) => !a.expired))
      warnings.push(
        'The account has unexpired API wallets. Review their permissions separately.',
      );
    const missingSigners = expected
      ? expected.filter((a) => !s.signers.includes(a))
      : [];
    const unexpectedSigners = expected
      ? s.signers.filter((a) => !expected.includes(a))
      : [];
    if (missingSigners.length) warnings.push('Expected signers are missing.');
    if (unexpectedSigners.length)
      warnings.push(
        'The account has signers that are not in the expected list.',
      );
    if (threshold !== undefined && threshold !== s.threshold)
      warnings.push('The threshold differs from the expected threshold.');
    const unrecognisedApprovals = approved
      ? approved.filter((a) => !s.signers.includes(a))
      : [];
    const validApprovals = approved
      ? approved.filter((a) => s.signers.includes(a)).length
      : 0;
    if (unrecognisedApprovals.length)
      warnings.push(
        'Some proposed approvers are not authorised multisig signers.',
      );
    const matchesExpected =
      s.enabled &&
      !missingSigners.length &&
      !unexpectedSigners.length &&
      (threshold === undefined || threshold === s.threshold);
    await output({
      ...s,
      signerDetails: enriched,
      signerCheck: signer
        ? { signer, isMultisigSigner: s.signers.includes(signer) }
        : null,
      matchesExpected,
      missingSigners,
      unexpectedSigners,
      approvalCheck: approved
        ? {
            validApprovals,
            unrecognisedApprovals,
            remaining: Math.max(0, (s.threshold ?? 0) - validApprovals),
            thresholdMet:
              s.enabled &&
              s.threshold !== null &&
              validApprovals >= s.threshold &&
              !unrecognisedApprovals.length,
          }
        : null,
      warnings,
    });
    if (
      !matchesExpected ||
      (signer && !s.signers.includes(signer)) ||
      (approved &&
        (!s.enabled ||
          unrecognisedApprovals.length > 0 ||
          validApprovals < (s.threshold ?? 0)))
    )
      process.exitCode = 2;
    return;
  }

  if (command === 'balances') {
    const dex = v.dex?.trim() || undefined;
    const [s, perp, spot, subs] = await Promise.all([
      inspect(user),
      timed<PerpAccountSummaryResponse>(
        client.getPerpAccountSummary({ user, ...(dex ? { dex } : {}) }),
        10000,
      ),
      timed<SpotBalancesResponse>(client.getSpotBalances({ user }), 10000),
      timed<SubAccount[] | null>(client.getSubAccounts({ user }), 10000),
    ]);
    await output({
      network,
      user,
      multisigEnabled: s.enabled,
      threshold: s.threshold,
      signerCount: s.signers.length,
      perpetuals: {
        dex: dex ?? 'main',
        accountValue: perp.marginSummary.accountValue,
        marginUsed: perp.marginSummary.totalMarginUsed,
        notionalPosition: perp.marginSummary.totalNtlPos,
        withdrawable: perp.withdrawable,
        positions: perp.assetPositions.length,
      },
      spot: spot.balances
        .filter((b: SpotBalance) => Number(b.total) !== 0)
        .map((b) => ({
          coin: b.coin,
          total: b.total,
          held: b.hold,
        })),
      subaccounts: (subs ?? []).map((a) => ({
        name: a.name,
        address: a.subAccountUser,
      })),
      note: 'Perpetual and Spot balances are shown separately and are not added together.',
    });
    return;
  }

  if (command === 'diff') {
    const before = await load(
      must(v.from, 'Pass --from with a snapshot saved by inspect.'),
    );
    if (before.user !== user)
      throw new Error('The saved snapshot belongs to another account.');
    const current = await inspect(user);
    const difference = compare(before, current);
    await output({
      network,
      user,
      from: before.checkedAt,
      to: current.checkedAt,
      ...difference,
    });
    if (difference.changed) process.exitCode = 2;
    return;
  }

  if (command === 'watch') {
    if (v.out)
      throw new Error(
        'watch writes JSON lines to standard output; redirect them instead of using --out.',
      );
    const every = int(v.every, 60, 'every', 10, 3600);
    const count = int(v.count, 10, 'count', 1, 10000);
    let stopped = false;
    const controller = new AbortController();
    const stop = (): void => {
      stopped = true;
      controller.abort();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    let previous: Snapshot | undefined = v.from
      ? await load(v.from)
      : undefined;
    if (previous && previous.user !== user)
      throw new Error('The saved snapshot belongs to another account.');
    for (let i = 0; i < count && !stopped; i++) {
      try {
        const current = await inspect(user);
        if (!previous)
          console.log(JSON.stringify({ event: 'initial', ...current }));
        else {
          const difference = compare(previous, current);
          console.log(
            JSON.stringify({
              event: difference.changed ? 'changed' : 'unchanged',
              network,
              user,
              checkedAt: current.checkedAt,
              ...(difference.changed ? { difference } : {}),
            }),
          );
        }
        previous = current;
      } catch (error) {
        console.error(message(error));
        process.exitCode = 2;
      }
      if (i + 1 < count && !stopped) {
        try {
          await sleep(every * 1000, undefined, { signal: controller.signal });
        } catch (error) {
          if (!stopped) throw error;
        }
      }
    }
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
