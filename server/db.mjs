import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const STATIC_DB_PATH = path.join(process.cwd(), 'data', 'railpulse.db');
const LIVE_DB_PATH = process.env.VERCEL
  ? '/tmp/railpulse_live.db'
  : path.join(process.cwd(), 'data', 'railpulse_live.db');

if (!process.env.VERCEL) {
  fs.mkdirSync(path.dirname(LIVE_DB_PATH), { recursive: true });
}

// Read-only pre-seeded Indian Railways dataset (stations, trains, stops) — safe on Vercel's read-only FS
export const db = new DatabaseSync(STATIC_DB_PATH, { readOnly: true });

// Writable runtime database for live telemetry, cell towers, crowd/imported vacancy, community chat, and API keys
export const liveDb = new DatabaseSync(LIVE_DB_PATH);

liveDb.exec(`
  CREATE TABLE IF NOT EXISTS cell_towers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mcc INTEGER NOT NULL,
    mnc INTEGER NOT NULL,
    lac INTEGER NOT NULL,
    cid INTEGER NOT NULL,
    radio TEXT DEFAULT 'LTE',
    station_code TEXT,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    source TEXT DEFAULT 'crowd-gps',
    reports_count INTEGER DEFAULT 1,
    last_seen_ts INTEGER,
    UNIQUE(mcc, mnc, lac, cid)
  );
  CREATE INDEX IF NOT EXISTS idx_cell_lookup ON cell_towers(mcc, mnc, lac, cid);

  CREATE TABLE IF NOT EXISTS telemetry_pings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    train_number TEXT NOT NULL,
    device_id TEXT,
    lat REAL,
    lng REAL,
    speed_kmh REAL,
    station_code TEXT,
    delay_min INTEGER,
    mcc INTEGER,
    mnc INTEGER,
    lac INTEGER,
    cid INTEGER,
    signal_dbm INTEGER,
    note TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS crowd_vacancy_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    train_number TEXT NOT NULL,
    journey_date TEXT NOT NULL DEFAULT '',
    coach TEXT NOT NULL,
    berth INTEGER NOT NULL,
    berth_type TEXT DEFAULT '',
    cls TEXT DEFAULT '',
    from_code TEXT NOT NULL,
    to_code TEXT NOT NULL,
    status TEXT NOT NULL,
    source TEXT DEFAULT 'crowd',
    reporter_id TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_vacancy_train_date ON crowd_vacancy_reports(train_number, journey_date);

  CREATE TABLE IF NOT EXISTS railfan_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room TEXT NOT NULL DEFAULT 'global',
    author TEXT NOT NULL,
    badge TEXT DEFAULT 'Railfan',
    train_number TEXT,
    loco_number TEXT,
    station_code TEXT,
    message TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS provider_configs (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

export const CODE_EQUIVALENTS = {
  MMCT: ['MMCT', 'BCT'],
  BCT: ['BCT', 'MMCT'],
  CSMT: ['CSMT', 'CSTM'],
  CSTM: ['CSTM', 'CSMT'],
  DDU: ['DDU', 'MGS'],
  MGS: ['MGS', 'DDU'],
  PRYJ: ['PRYJ', 'ALD'],
  ALD: ['ALD', 'PRYJ'],
  RKMP: ['RKMP', 'HBJ'],
  HBJ: ['HBJ', 'RKMP'],
  VGLJ: ['VGLJ', 'JHS'],
  JHS: ['JHS', 'VGLJ'],
  MGR: ['MGR', 'MAS'],
  MAS: ['MAS', 'MGR'],
  KSR: ['KSR', 'SBC'],
  SBC: ['SBC', 'KSR'],
  SMVB: ['SMVB', 'YPR', 'SBC'],
  DELHI: ['NDLS', 'DLI', 'NZM', 'ANVT', 'DEE'],
  MUMBAI: ['BCT', 'MMCT', 'CSTM', 'CSMT', 'LTT', 'BDTS', 'DR', 'DDR'],
  KOLKATA: ['HWH', 'SDAH', 'KOAA', 'SHM'],
  CHENNAI: ['MAS', 'MS', 'TBM'],
  BENGALURU: ['SBC', 'YPR', 'SMVB', 'KJM'],
  HYDERABAD: ['SC', 'HYB', 'KCG'],
  BHOPAL: ['BPL', 'HBJ', 'RKMP'],
};

export function expandStationCodes(query) {
  const q = String(query || '').trim().toUpperCase();
  if (!q) return [];
  if (CODE_EQUIVALENTS[q]) return CODE_EQUIVALENTS[q];
  const exact = db.prepare('SELECT code, aliases FROM stations WHERE code = ?').get(q);
  if (exact) {
    const al = exact.aliases ? exact.aliases.split(',').filter(Boolean) : [];
    return Array.from(new Set([exact.code, ...al]));
  }
  const byAlias = db
    .prepare('SELECT code FROM stations WHERE aliases LIKE ? LIMIT 5')
    .all(`%${q}%`)
    .map((r) => r.code);
  if (byAlias.length > 0) return Array.from(new Set([q, ...byAlias]));

  const byName = db
    .prepare('SELECT code FROM stations WHERE UPPER(name) LIKE ? ORDER BY traffic_score DESC LIMIT 5')
    .all(`%${q}%`)
    .map((r) => r.code);
  return byName.length > 0 ? byName : [q];
}

export function searchStations(query, limit = 15) {
  const q = String(query || '').trim();
  if (!q) {
    return db
      .prepare(`
        SELECT code, name, lat, lng, state, zone, aliases, traffic_score
        FROM stations
        WHERE lat IS NOT NULL
        ORDER BY traffic_score DESC
        LIMIT ?
      `)
      .all(limit);
  }
  const upper = q.toUpperCase();
  return db
    .prepare(`
      SELECT code, name, lat, lng, state, zone, aliases, traffic_score
      FROM stations
      WHERE code = ?
         OR code LIKE ?
         OR aliases LIKE ?
         OR UPPER(name) LIKE ?
      ORDER BY
        CASE
          WHEN code = ? THEN 0
          WHEN aliases LIKE ? THEN 1
          WHEN code LIKE ? THEN 2
          ELSE 3
        END,
        traffic_score DESC
      LIMIT ?
    `)
    .all(upper, `${upper}%`, `%${upper}%`, `%${upper}%`, upper, `%${upper}%`, `${upper}%`, limit);
}

export function searchTrains(query, limit = 20) {
  const q = String(query || '').trim();
  if (!q) {
    return db
      .prepare(`
        SELECT number, name, type, zone, from_code, from_name, to_code, to_name, departure, arrival, distance, coaches_json
        FROM trains
        WHERE type IN ('VB','Raj','Shtb','Drnt','SF')
        ORDER BY
          CASE WHEN data_source = 'verified-official-2026' THEN 0 ELSE 1 END ASC,
          CASE type WHEN 'VB' THEN 0 WHEN 'Raj' THEN 1 WHEN 'Shtb' THEN 2 WHEN 'Drnt' THEN 3 ELSE 4 END,
          distance DESC
        LIMIT ?
      `)
      .all(limit);
  }
  const upper = q.toUpperCase();
  return db
    .prepare(`
      SELECT number, name, type, zone, from_code, from_name, to_code, to_name, departure, arrival, distance, coaches_json
      FROM trains
      WHERE number LIKE ? OR UPPER(name) LIKE ?
      ORDER BY
        CASE WHEN number = ? THEN 0 WHEN number LIKE ? THEN 1 ELSE 2 END,
        halt_count DESC
      LIMIT ?
    `)
    .all(`${upper}%`, `%${upper}%`, upper, `${upper}%`, limit);
}

export function getTrainDetails(trainNumber) {
  const train = db.prepare('SELECT * FROM trains WHERE number = ?').get(String(trainNumber).trim());
  if (!train) return null;
  const stops = db
    .prepare('SELECT * FROM train_stops WHERE train_number = ? ORDER BY seq ASC')
    .all(train.number);
  return {
    ...train,
    coaches: JSON.parse(train.coaches_json || '[]'),
    routeCoords: JSON.parse(train.route_coords_json || '[]'),
    stops,
  };
}
