import {
  RestClient,
  WebsocketClient,
  type Candle,
  type CandleInterval,
} from '@siebly/hyperliquid-api';

const MINUTE = 60_000;

interface OHLCV {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function toChartCandle(candle: Candle): OHLCV {
  return {
    time: Math.floor(candle.t / 1000),
    open: Number(candle.o),
    high: Number(candle.h),
    low: Number(candle.l),
    close: Number(candle.c),
    volume: Number(candle.v),
  };
}

async function main() {
  const rest = new RestClient();
  const ws = new WebsocketClient();
  const coin = 'BTC';
  const liveInterval: CandleInterval = '1m';
  const chart = new Map<number, OHLCV>();
  const earlyUpdates: Candle[] = [];
  let ready = false;
  let stopped = false;

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    ws.closeAll();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
  const timer = setTimeout(stop, 15_000);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  function apply(candle: Candle) {
    const point = toChartCandle(candle);
    // Each update contains the whole current candle, including cumulative volume.
    chart.set(point.time, point);
    if (ready) console.log('Update:', new Date(candle.t).toISOString(), point);
  }

  ws.on('exception', () => {
    if (!stopped) console.error('Hyperliquid WebSocket error');
  });
  ws.on('message', (event) => {
    if (stopped || event.channel !== 'candle') return;
    const candle = event.data;
    if (candle.s !== coin || candle.i !== liveInterval) return;
    if (ready) apply(candle);
    else earlyUpdates.push(candle);
  });

  try {
    const now = Date.now();
    const ranges: { interval: CandleInterval; minutes: number }[] = [
      { interval: '15m', minutes: 15 },
      { interval: '1h', minutes: 60 },
      { interval: '4h', minutes: 240 },
    ];
    for (const range of ranges) {
      const step = range.minutes * MINUTE;
      const candles = await rest.getCandles({
        coin,
        interval: range.interval,
        startTime: Math.floor(now / step) * step - 2 * step,
        endTime: now,
      });
      console.log(coin, range.interval);
      console.table(candles.map(toChartCandle));
    }

    await ws.subscribe({ type: 'candle', coin, interval: liveInterval });
    const initial = await rest.getCandles({
      coin,
      interval: liveInterval,
      startTime: (Math.floor(Date.now() / MINUTE) - 59) * MINUTE,
    });
    for (const candle of initial) apply(candle);
    ready = true;
    for (const candle of earlyUpdates) apply(candle);
    console.log('Loaded', chart.size, 'one-minute candles');
  } catch (error) {
    stop();
    throw error;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
