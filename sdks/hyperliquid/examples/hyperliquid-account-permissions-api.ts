import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type ExtraAgent,
  type MultiSigSigners,
  type SubAccount,
  type UserAbstraction,
  type UserAuthState,
  type UserRateLimit,
  type UserRoleResponse,
} from '@siebly/hyperliquid-api';

const DAY = 86_400_000;
type Network = 'mainnet' | 'testnet';

export type AuditClient = Pick<
  RestClient,
  | 'getUserRole'
  | 'getExtraAgents'
  | 'getMultiSigSigners'
  | 'getApprovedBuilders'
  | 'getSubAccounts'
  | 'getUserAuthState'
  | 'getUserAbstraction'
  | 'getUserRateLimit'
>;

export type GrantKind =
  | 'api-wallet'
  | 'multisig-signer'
  | 'builder'
  | 'subaccount';

export interface Grant {
  kind: GrantKind;
  address: string;
  name: string | null;
  validUntil: number | null;
  status: 'active' | 'expiring' | 'expired' | 'no-expiry' | 'recorded';
}

export interface Finding {
  severity: 'warning' | 'info';
  code: string;
  address: string | null;
  message: string;
}

export interface AuditReport {
  version: 1;
  network: Network;
  requestedAddress: string;
  account: string;
  requestedRole: UserRoleResponse;
  checkedAt: number;
  complete: boolean;
  grants: Grant[];
  multisigThreshold: number | null;
  additionalAuthKeyConfigured: boolean | null;
  accountMode: UserAbstraction | null;
  rateLimit: UserRateLimit | null;
  failedSections: string[];
  findings: Finding[];
}

export function normaliseAddress(value: string): string {
  const address = value.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) {
    throw new Error(
      'Expected a public 0x address followed by 40 hexadecimal characters.',
    );
  }
  return address;
}

async function timed<T>(operation: Promise<T>, ms = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Hyperliquid request timed out.')),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function agentGrant(
  agent: ExtraAgent,
  now: number,
  warningDays: number,
): Grant {
  let status: Grant['status'] = 'active';
  if (agent.validUntil === null) status = 'no-expiry';
  else if (agent.validUntil <= now) status = 'expired';
  else if (agent.validUntil - now <= warningDays * DAY) status = 'expiring';
  return {
    kind: 'api-wallet',
    address: normaliseAddress(agent.address),
    name: agent.name || null,
    validUntil: agent.validUntil,
    status,
  };
}

export async function auditAccount(
  client: AuditClient,
  input: string,
  options: {
    network?: Network;
    trusted?: readonly string[];
    warningDays?: number;
    now?: number;
  } = {},
): Promise<AuditReport> {
  const requestedAddress = normaliseAddress(input);
  const requestedRole = await timed(
    client.getUserRole({ user: requestedAddress }),
  );
  const account =
    requestedRole.role === 'agent'
      ? normaliseAddress(requestedRole.data.user)
      : requestedAddress;
  const params = { user: account };
  const now = options.now ?? Date.now();
  const warningDays = options.warningDays ?? 7;
  const failedSections: string[] = [];
  const findings: Finding[] = [];

  async function section<T>(
    name: string,
    load: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await timed(load());
    } catch {
      failedSections.push(name);
      findings.push({
        severity: 'warning',
        code: 'read-failed',
        address: null,
        message: 'Could not read ' + name + '. Treat this audit as incomplete.',
      });
      return null;
    }
  }

  const agents = await section<ExtraAgent[]>('API wallets', () =>
    client.getExtraAgents(params),
  );
  const multisig = await section<MultiSigSigners | null>('multisig', () =>
    client.getMultiSigSigners(params),
  );
  const builders = await section<string[]>('approved builders', () =>
    client.getApprovedBuilders(params),
  );
  const subaccounts = await section<SubAccount[] | null>('subaccounts', () =>
    client.getSubAccounts(params),
  );
  const auth = await section<UserAuthState>('additional authentication', () =>
    client.getUserAuthState(account),
  );
  const accountMode = await section<UserAbstraction>('account mode', () =>
    client.getUserAbstraction(params),
  );
  const rateLimit = await section<UserRateLimit>('request allowance', () =>
    client.getUserRateLimit(params),
  );

  const grants: Grant[] = (agents ?? []).map((agent) =>
    agentGrant(agent, now, warningDays),
  );
  for (const signer of multisig?.authorizedUsers ?? []) {
    grants.push({
      kind: 'multisig-signer',
      address: normaliseAddress(signer),
      name: null,
      validUntil: null,
      status: 'recorded',
    });
  }
  for (const builder of builders ?? []) {
    grants.push({
      kind: 'builder',
      address: normaliseAddress(builder),
      name: null,
      validUntil: null,
      status: 'recorded',
    });
  }
  for (const sub of subaccounts ?? []) {
    grants.push({
      kind: 'subaccount',
      address: normaliseAddress(sub.subAccountUser),
      name: sub.name,
      validUntil: null,
      status: 'recorded',
    });
  }

  if (requestedRole.role === 'agent') {
    findings.push({
      severity: 'info',
      code: 'agent-resolved',
      address: account,
      message:
        'The supplied address is an API wallet. The report describes its owner account.',
    });
  }
  if (requestedRole.role === 'missing') {
    findings.push({
      severity: 'warning',
      code: 'unknown-account',
      address: account,
      message:
        'Hyperliquid returned no account role for this address on the selected network.',
    });
  }

  const trusted = options.trusted
    ? new Set(options.trusted.map(normaliseAddress))
    : null;
  for (const grant of grants) {
    if (grant.status === 'expiring') {
      findings.push({
        severity: 'warning',
        code: 'api-wallet-expiring',
        address: grant.address,
        message:
          'Rotate this API wallet before ' +
          new Date(grant.validUntil ?? now).toISOString() +
          '.',
      });
    } else if (grant.status === 'expired') {
      findings.push({
        severity: 'info',
        code: 'api-wallet-expired',
        address: grant.address,
        message:
          'This API wallet has expired. Check that no application still uses it.',
      });
    } else if (grant.status === 'no-expiry') {
      findings.push({
        severity: 'warning',
        code: 'api-wallet-no-expiry',
        address: grant.address,
        message: 'The API returned no expiry time for this API wallet.',
      });
    }
    if (
      trusted &&
      grant.kind !== 'subaccount' &&
      grant.status !== 'expired' &&
      !trusted.has(grant.address)
    ) {
      findings.push({
        severity: 'warning',
        code: 'unrecognised-' + grant.kind,
        address: grant.address,
        message: 'This ' + grant.kind + ' is not in the trusted address list.',
      });
    }
  }

  if (multisig) {
    const signers = new Set(multisig.authorizedUsers.map(normaliseAddress))
      .size;
    if (multisig.threshold < 2) {
      findings.push({
        severity: 'warning',
        code: 'multisig-low-threshold',
        address: account,
        message:
          'The multisig configuration requires fewer than two signatures.',
      });
    }
    if (multisig.threshold > signers || multisig.threshold < 1) {
      findings.push({
        severity: 'warning',
        code: 'multisig-threshold-check',
        address: account,
        message:
          'Check the signature threshold against the number of authorised signers.',
      });
    }
  }

  if (
    rateLimit &&
    rateLimit.nRequestsUsed >=
      rateLimit.nRequestsCap + rateLimit.nRequestsSurplus
  ) {
    findings.push({
      severity: 'warning',
      code: 'request-allowance',
      address: account,
      message:
        'The account has used its request allowance. Review rate-limit usage before sending more actions.',
    });
  }

  grants.sort((a, b) => (a.kind + a.address).localeCompare(b.kind + b.address));

  return {
    version: 1,
    network: options.network ?? 'mainnet',
    requestedAddress,
    account,
    requestedRole,
    checkedAt: now,
    complete: failedSections.length === 0,
    grants,
    multisigThreshold: multisig?.threshold ?? null,
    additionalAuthKeyConfigured: auth ? auth.slhPubKey !== null : null,
    accountMode,
    rateLimit,
    failedSections,
    findings,
  };
}

export interface Change {
  change: 'added' | 'removed' | 'changed';
  subject: string;
  before: unknown;
  after: unknown;
}

export function compareReports(
  before: AuditReport,
  after: AuditReport,
): {
  changes: Change[];
  skippedSections: string[];
} {
  if (before.network !== after.network || before.account !== after.account) {
    throw new Error('Compare reports for the same account and network.');
  }
  const sections: Record<GrantKind, string> = {
    'api-wallet': 'API wallets',
    'multisig-signer': 'multisig',
    builder: 'approved builders',
    subaccount: 'subaccounts',
  };
  const unavailable = new Set([
    ...before.failedSections,
    ...after.failedSections,
  ]);
  const changes: Change[] = [];

  function compare(subject: string, a: unknown, b: unknown): void {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    changes.push({
      change:
        a === undefined ? 'added' : b === undefined ? 'removed' : 'changed',
      subject,
      before: a ?? null,
      after: b ?? null,
    });
  }

  for (const kind of Object.keys(sections) as GrantKind[]) {
    if (unavailable.has(sections[kind])) continue;
    const collect = (report: AuditReport) =>
      new Map(
        report.grants
          .filter((grant) => grant.kind === kind)
          .map((grant) => [
            grant.address,
            {
              name: grant.name,
              validUntil: grant.validUntil,
              status: grant.status,
            },
          ]),
      );
    const a = collect(before);
    const b = collect(after);
    for (const address of [...new Set([...a.keys(), ...b.keys()])].sort()) {
      compare(kind + ' ' + address, a.get(address), b.get(address));
    }
  }

  if (!unavailable.has('multisig')) {
    compare(
      'multisig threshold',
      before.multisigThreshold,
      after.multisigThreshold,
    );
  }
  if (!unavailable.has('additional authentication')) {
    compare(
      'additional authentication',
      before.additionalAuthKeyConfigured,
      after.additionalAuthKeyConfigured,
    );
  }
  if (!unavailable.has('account mode')) {
    compare('account mode', before.accountMode, after.accountMode);
  }
  return { changes, skippedSections: [...unavailable].sort() };
}

function csvCell(value: string | number | null): string {
  let text = value === null ? '' : String(value);
  if (/^[=+@\-\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function toCsv(report: AuditReport): string {
  const rows: Array<Array<string | number | null>> = [
    ['network', 'account', 'kind', 'address', 'name', 'validUntil', 'status'],
    ...report.grants.map((grant) => [
      report.network,
      report.account,
      grant.kind,
      grant.address,
      grant.name,
      grant.validUntil === null
        ? null
        : new Date(grant.validUntil).toISOString(),
      grant.status,
    ]),
  ];
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

async function loadReport(file: string): Promise<AuditReport> {
  const saved: unknown = JSON.parse(await readFile(file, 'utf8'));
  let data = saved as Partial<AuditReport> | null;
  if (
    data &&
    'reports' in data &&
    Array.isArray(data.reports) &&
    data.reports.length === 1
  ) {
    data = data.reports[0] as Partial<AuditReport>;
  }
  if (
    !data ||
    data.version !== 1 ||
    (data.network !== 'mainnet' && data.network !== 'testnet') ||
    typeof data.account !== 'string' ||
    !Array.isArray(data.grants) ||
    !Array.isArray(data.failedSections)
  ) {
    throw new Error(file + ' is not a saved JSON audit report.');
  }
  return data as AuditReport;
}

export async function runCli(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      testnet: { type: 'boolean', default: false },
      format: { type: 'string', default: 'table' },
      out: { type: 'string' },
      trusted: { type: 'string' },
      'warning-days': { type: 'string', default: '7' },
      previous: { type: 'string' },
      'fail-on-warning': { type: 'boolean', default: false },
    },
  });
  if (!['table', 'json', 'csv'].includes(values.format)) {
    throw new Error('--format must be table, json or csv.');
  }
  const warningDays = Number(values['warning-days']);
  if (
    values['warning-days'].trim() === '' ||
    !Number.isFinite(warningDays) ||
    warningDays < 0 ||
    warningDays > 365
  ) {
    throw new Error('--warning-days must be between 0 and 365.');
  }
  if (positionals.length > 1)
    throw new Error('Pass one comma-separated list of addresses.');
  const input = positionals[0] ?? process.env.HYPERLIQUID_ACCOUNT ?? '';
  const addresses = [...new Set(input.split(',').map(normaliseAddress))];
  if (addresses.length > 20)
    throw new Error('Audit at most 20 accounts in one run.');

  let trusted: string[] | undefined;
  if (values.trusted) {
    const list: unknown = JSON.parse(await readFile(values.trusted, 'utf8'));
    if (
      !Array.isArray(list) ||
      !list.every((item) => typeof item === 'string')
    ) {
      throw new Error('--trusted must point to a JSON array of addresses.');
    }
    trusted = list.map(normaliseAddress);
  }

  const network: Network = values.testnet ? 'testnet' : 'mainnet';
  const client = new RestClient({ testnet: values.testnet });
  const reports: AuditReport[] = [];
  for (const address of addresses) {
    reports.push(
      await auditAccount(client, address, {
        network,
        warningDays,
        ...(trusted ? { trusted } : {}),
      }),
    );
  }

  let comparison: ReturnType<typeof compareReports> | undefined;
  if (values.previous) {
    const first = reports[0];
    if (reports.length !== 1 || !first) {
      throw new Error('--previous compares exactly one account.');
    }
    if (values.format === 'csv') {
      throw new Error('Use table or json output with --previous.');
    }
    if (values.out === values.previous) {
      throw new Error(
        'Write the new report to a different file from --previous.',
      );
    }
    comparison = compareReports(await loadReport(values.previous), first);
  }

  let output = '';
  if (values.format === 'json') {
    output =
      JSON.stringify(
        comparison ? { reports, comparison } : { reports },
        null,
        2,
      ) + '\n';
    // Saved files used by --previous contain a single report.
    if (reports.length === 1 && reports[0] && !comparison) {
      output = JSON.stringify(reports[0], null, 2) + '\n';
    }
  } else if (values.format === 'csv') {
    output = reports
      .map((report, index) => {
        const csv = toCsv(report);
        return index === 0 ? csv : csv.slice(csv.indexOf('\n') + 1);
      })
      .join('');
  } else if (!values.out) {
    for (const report of reports) {
      console.log(
        report.network,
        report.account,
        report.complete ? 'complete' : 'incomplete',
      );
      console.table(
        report.grants.map((grant) => ({
          type: grant.kind,
          address: grant.address,
          name: grant.name,
          status: grant.status,
          expires:
            grant.validUntil === null
              ? ''
              : new Date(grant.validUntil).toISOString(),
        })),
      );
      if (report.findings.length) console.table(report.findings);
    }
    if (comparison) console.log(JSON.stringify(comparison, null, 2));
  } else {
    throw new Error('Use --format json or --format csv with --out.');
  }

  if (values.format === 'csv') {
    for (const report of reports) {
      if (!report.complete) {
        console.error(
          'Incomplete audit for ' +
            report.account +
            ': ' +
            report.failedSections.join(', '),
        );
      }
    }
  }
  if (values.out) {
    await writeFile(values.out, output, { mode: 0o600, flag: 'wx' });
    console.error('Saved ' + values.out);
  } else if (output) {
    process.stdout.write(output);
  }

  if (reports.some((report) => !report.complete)) process.exitCode = 2;
  else if (
    values['fail-on-warning'] &&
    (reports.some((report) =>
      report.findings.some((finding) => finding.severity === 'warning'),
    ) ||
      (comparison?.changes.length ?? 0) > 0)
  ) {
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runCli(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
