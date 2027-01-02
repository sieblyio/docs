import {
  RestClient,
  WebsocketClient,
  type Trade,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';

async function main() {
  const rest = new RestClient();
  const ws = new WebsocketClient({}, { trace() {}, info() {}, error() {} });
  const market = process.argv[2] ?? 'BTC';
  let coin = market;

  if (market.includes('/')) {
    const [meta] = await rest.getSpotAssetContexts();
    const [baseName, quoteName] = market.split('/');
    const pair = meta.universe.find((p) => {
      const base = meta.tokens.find((t) => t.index === p.tokens[0]);
      const quote = meta.tokens.find((t) => t.index === p.tokens[1]);
      return base?.name === baseName && quote?.name === quoteName;
    });
    if (!pair) throw new Error('Unknown Hyperliquid Spot pair: ' + market);
    coin = pair.name;
  }

  const seen = new Set<string>();
  function printTrade(t: Trade) {
    const key = t.time + ':' + t.tid;
    if (seen.has(key)) return;
    seen.add(key);
    const price = Number(t.px);
    const size = Number(t.sz);
    console.log(
      [
        new Date(t.time).toISOString(),
        t.coin,
        t.side === 'B' ? 'buy' : 'sell',
        t.px,
        t.sz,
        'value ' + (price * size).toFixed(2),
        'buyer ' + t.users[0],
        'seller ' + t.users[1],
      ].join('  '),
    );
  }

  console.log('Hyperliquid market:', market, coin === market ? '' : '(' + coin + ')');
  const recent: Trade[] = await rest.getRecentTrades({ coin });
  console.log('Recent trades:', recent.length);
  for (const t of [...recent].sort((a, b) => a.time - b.time)) printTrade(t);

  await new Promise<void>((resolve) => {
    let streamed = 0;
    const stop = () => {
      clearTimeout(timer);
      ws.closeAll();
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      console.log('Live trades received:', streamed);
      resolve();
    };
    const timer = setTimeout(stop, 15_000);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    ws.on('exception', () => console.error('Hyperliquid WebSocket error'));
    ws.on('message', (event) => {
      if (event.channel !== 'trades') return;
      for (const t of event.data) {
        if (t.coin === coin) {
          if (!seen.has(t.time + ':' + t.tid)) streamed++;
          printTrade(t);
        }
      }
    });
    const subscription: WebsocketSubscription = { type: 'trades', coin };
    Promise.resolve(ws.subscribe(subscription)).catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
      stop();
    });
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
