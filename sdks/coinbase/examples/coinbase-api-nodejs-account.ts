import { CBAdvancedTradeClient } from 'coinbase-api';

type Account = Awaited<
  ReturnType<CBAdvancedTradeClient['getAccounts']>
>['accounts'][number];

async function main() {
  const apiKey = process.env.COINBASE_API_KEY;
  const apiSecret = process.env.COINBASE_API_SECRET;
  if (!apiKey || !apiSecret) {
    throw new Error('Set COINBASE_API_KEY and COINBASE_API_SECRET.');
  }

  const client = new CBAdvancedTradeClient({ apiKey, apiSecret });
  const permissions = await client.getApiKeyPermissions();
  console.log('Key permissions', {
    view: permissions.can_view,
    trade: permissions.can_trade,
    transfer: permissions.can_transfer,
  });

  const accounts: Account[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.getAccounts({ limit: 100, cursor });
    accounts.push(...page.accounts);
    cursor = page.has_next ? page.cursor : undefined;
    if (page.has_next && !cursor) {
      throw new Error('Coinbase reported another page without a cursor.');
    }
  } while (cursor);

  console.table(
    accounts
      .filter(
        (account) =>
          Number(account.available_balance.value) !== 0 ||
          Number(account.hold.value) !== 0,
      )
      .map((account) => ({
        currency: account.currency,
        available: account.available_balance.value,
        held: account.hold.value,
      })),
  );
}

main().catch((error: unknown) => {
  // Whole errors can contain private request details.
  if (typeof error === 'object' && error !== null && 'code' in error) {
    console.error('Coinbase request failed with code:', error.code);
  } else {
    console.error(
      error instanceof Error ? error.message : 'Coinbase request failed.',
    );
  }
  process.exitCode = 1;
});
