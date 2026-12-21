import fs from 'node:fs';
import readline from 'node:readline';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Imports genuine Indian cell towers (MCC 404 & 405) from an OpenCellID CSV dump.
 * Usage: node scripts/import-opencellid.mjs <path-to-opencellid-csv> [maxRows]
 * Download free India/world dump from https://opencellid.org/downloads.php
 */
const csvPath = process.argv[2];
const maxRows = Number(process.argv[3] || 250000);

if (!csvPath || !fs.existsSync(csvPath)) {
  console.error('Usage: node scripts/import-opencellid.mjs <path-to-cell_towers.csv> [maxRows]');
  process.exit(1);
}

const db = new DatabaseSync(path.join(process.cwd(), 'data', 'railpulse.db'));
const stations = db.prepare('SELECT code, lat, lng FROM stations WHERE lat IS NOT NULL AND lng IS NOT NULL').all();

function nearestStationCode(lat, lng) {
  let best = null;
  let bestDist = 0.08; // ~8 km bounding box quick check
  for (const s of stations) {
    const d = Math.abs(s.lat - lat) + Math.abs(s.lng - lng);
    if (d < bestDist) {
      bestDist = d;
      best = s.code;
    }
  }
  return best;
}

const insertStmt = db.prepare(`
  INSERT INTO cell_towers (mcc, mnc, lac, cid, radio, station_code, lat, lng, source, reports_count, last_seen_ts)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'opencellid', ?, ?)
  ON CONFLICT(mcc, mnc, lac, cid) DO UPDATE SET
    lat = excluded.lat,
    lng = excluded.lng,
    station_code = COALESCE(excluded.station_code, station_code),
    source = 'opencellid',
    last_seen_ts = excluded.last_seen_ts
`);

async function run() {
  const rl = readline.createInterface({ input: fs.createReadStream(csvPath), crlfDelay: Infinity });
  let imported = 0;
  let isHeader = true;
  db.exec('BEGIN');
  for await (const line of rl) {
    if (isHeader) {
      isHeader = false;
      if (line.toLowerCase().startsWith('radio,')) continue;
    }
    const cols = line.split(',');
    if (cols.length < 8) continue;
    const radio = cols[0];
    const mcc = Number(cols[1]);
    if (mcc !== 404 && mcc !== 405) continue;
    const mnc = Number(cols[2]);
    const lac = Number(cols[3]);
    const cid = Number(cols[4]);
    const lng = Number(cols[6]);
    const lat = Number(cols[7]);
    const samples = Number(cols[9] || 1);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !cid) continue;

    const stCode = nearestStationCode(lat, lng);
    insertStmt.run(mcc, mnc, lac, cid, radio, stCode, lat, lng, samples, Date.now());
    imported++;
    if (imported % 10000 === 0) {
      db.exec('COMMIT');
      db.exec('BEGIN');
      console.log(`Imported ${imported} Indian OpenCellID towers...`);
    }
    if (imported >= maxRows) break;
  }
  db.exec('COMMIT');
  console.log(`Done! Imported ${imported} genuine MCC 404/405 cell towers into data/railpulse.db`);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
