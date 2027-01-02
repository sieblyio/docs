import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

interface SavedDownload {
  results: {
    exchange: string;
    missing: number[];
    error?: string;
    candles: {
      symbol: string;
      interval: string;
      timestamp: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
    }[];
  }[];
}

async function main() {
  const input = process.argv[2] ?? 'candles.json';
  const database = process.argv[3] ?? 'candles.db';
  const saved: SavedDownload = JSON.parse(await readFile(input, 'utf8'));
  const db = new DatabaseSync(database);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS candles (
        exchange TEXT NOT NULL,
        symbol TEXT NOT NULL,
        interval TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        volume REAL NOT NULL,
        PRIMARY KEY (exchange, symbol, interval, timestamp)
      )
    `);
    const upsert = db.prepare(`
      INSERT INTO candles (exchange, symbol, interval, timestamp, open, high, low, close, volume)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (exchange, symbol, interval, timestamp) DO UPDATE SET
        open = excluded.open, high = excluded.high, low = excluded.low,
        close = excluded.close, volume = excluded.volume
    `);

    let imported = 0;
    db.exec('BEGIN');
    try {
      for (const result of saved.results) {
        if (result.error || result.missing.length > 0) {
          console.warn(
            `${result.exchange}: importing available candles; ${result.missing.length} missing`,
            result.error ?? '',
          );
        }
        for (const c of result.candles) {
          upsert.run(
            result.exchange,
            c.symbol,
            c.interval,
            c.timestamp,
            c.open,
            c.high,
            c.low,
            c.close,
            c.volume,
          );
          imported++;
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    console.log(`Imported ${imported} candles into ${database}`);
    console.table(
      db
        .prepare(
          `
      SELECT exchange, symbol, interval, COUNT(*) AS candles,
             MIN(timestamp) AS first_open, MAX(timestamp) AS last_open
      FROM candles
      GROUP BY exchange, symbol, interval
      ORDER BY exchange, symbol, interval
    `,
        )
        .all(),
    );
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
