import express from 'express';
import cors from 'cors';
import { metric } from '@vercel/functions';
import { db, liveDb, getTrainDetails, searchStations, searchTrains } from './db.mjs';
import {
  importOfficialChartVacancies,
  searchCorridorChartVacancy,
} from './services/chartVacancyEngine.mjs';
import {
  getLiveRadarFleet,
  getLiveTrainSnapshotAsync,
  getNearbyCrossingTrains,
  getStationBoardAsync,
  ingestTelemetryPing,
} from './services/liveRadarEngine.mjs';
import {
  fetchRailRadarFare,
  fetchRailRadarPnr,
  getProviderConfigs,
  hasRailRadarKey,
  saveProviderConfig,
  testConfiguredProviders,
} from './services/externalProviders.mjs';

export function createRailPulseApp({ broadcastWs = () => {}, wsSupported = false } = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    const stats = {
      stations: db.prepare('SELECT COUNT(*) AS c FROM stations').get().c,
      trains: db.prepare('SELECT COUNT(*) AS c FROM trains').get().c,
      verifiedTrains: db.prepare("SELECT COUNT(*) AS c FROM trains WHERE data_source = 'verified-official-2026'").get().c,
      towers: liveDb.prepare('SELECT COUNT(*) AS c FROM cell_towers').get().c,
      recentPings: liveDb.prepare('SELECT COUNT(*) AS c FROM telemetry_pings WHERE created_at > ?').get(Date.now() - 3600000).c,
      vacancyReports: liveDb.prepare('SELECT COUNT(*) AS c FROM crowd_vacancy_reports').get().c,
      railRadarConfigured: hasRailRadarKey(),
      wsSupported,
    };
    res.json({ ok: true, service: 'RailPulse India API (Zero-Dummy Real Mode)', stats });
  });

  app.get('/api/stations/search', (req, res) => {
    res.json({ stations: searchStations(req.query.q || '', Number(req.query.limit || 15)) });
  });

  app.get('/api/trains/search', (req, res) => {
    res.json({ trains: searchTrains(req.query.q || '', Number(req.query.limit || 20)) });
  });

  app.get('/api/trains/:number', async (req, res) => {
    const num = req.params.number;
    const full = getTrainDetails(num);
    if (!full) return res.status(404).json({ error: `Train ${num} not found` });
    const live = await getLiveTrainSnapshotAsync(num, true);
    const crossings = getNearbyCrossingTrains(num, 180);
    res.json({ train: full, live, crossings });
  });

  app.get('/api/chart/search', async (req, res) => {
    const startedAt = performance.now();
    const { from = '', to = '', date = '', cls = 'ALL', train = '' } = req.query;
    try {
      const out = await searchCorridorChartVacancy({
        from: String(from),
        to: String(to),
        date: String(date),
        cls: String(cls),
        trainNumber: String(train),
      });
      metric('chart.searched', 1, { outcome: 'success', has_train_filter: train ? 'true' : 'false' });
      metric('chart.search_duration_ms', Math.round(performance.now() - startedAt));
      res.json(out);
    } catch (err) {
      metric('chart.searched', 1, { outcome: 'error' });
      res.status(500).json({ error: err?.message || 'Chart search failed' });
    }
  });

  app.post('/api/chart/import', (req, res) => {
    const { trainNumber, journeyDate, rawText, entries } = req.body || {};
    if (!trainNumber) return res.status(400).json({ error: 'trainNumber is required' });
    const out = importOfficialChartVacancies({
      trainNumber: String(trainNumber),
      journeyDate: journeyDate ? String(journeyDate) : new Date().toISOString().slice(0, 10),
      rawText: rawText || '',
      entries: entries || [],
    });
    if (!out.ok) {
      metric('chart.imported', 1, { outcome: 'invalid' });
      return res.status(400).json(out);
    }
    metric('chart.imported', out.importedCount || 1, { outcome: 'success' });
    broadcastWs({ type: 'CHART_IMPORTED', trainNumber: String(trainNumber), count: out.importedCount });
    res.json(out);
  });

  app.post('/api/chart/report', (req, res) => {
    const {
      trainNumber,
      journeyDate = '',
      coach,
      berth,
      fromCode,
      toCode,
      status = 'VACANT',
      reporterId = 'onboard-user',
    } = req.body || {};
    if (!trainNumber || !coach || !berth || !fromCode || !toCode) {
      return res.status(400).json({ error: 'Missing required berth report fields' });
    }
    liveDb.prepare(`
      INSERT INTO crowd_vacancy_reports (train_number, journey_date, coach, berth, from_code, to_code, status, source, reporter_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'crowd', ?, ?)
    `).run(
      String(trainNumber),
      String(journeyDate),
      String(coach).toUpperCase(),
      Number(berth),
      String(fromCode).toUpperCase(),
      String(toCode).toUpperCase(),
      status === 'OCCUPIED' ? 'OCCUPIED' : 'VACANT',
      String(reporterId),
      Date.now()
    );
    broadcastWs({
      type: 'VACANCY_REPORT',
      trainNumber,
      coach: String(coach).toUpperCase(),
      berth: Number(berth),
      fromCode: String(fromCode).toUpperCase(),
      toCode: String(toCode).toUpperCase(),
      status: status === 'OCCUPIED' ? 'OCCUPIED' : 'VACANT',
    });
    res.json({ ok: true });
  });

  app.get('/api/radar/live', (req, res) => {
    const limit = Math.min(80, Number(req.query.limit || 48));
    metric('radar.live_queried', 1, { outcome: 'success' });
    res.json({ trains: getLiveRadarFleet(limit), railRadarConfigured: hasRailRadarKey(), timestamp: Date.now() });
  });

  app.get('/api/stations/:code/board', async (req, res) => {
    const board = await getStationBoardAsync(req.params.code, Number(req.query.limit || 24));
    res.json(board);
  });

  app.get('/api/pnr/:pnr', async (req, res) => {
    const pnr = String(req.params.pnr || '').trim();
    if (!/^\d{10}$/.test(pnr)) {
      return res.status(400).json({ error: 'Valid 10-digit PNR required' });
    }
    res.json(await fetchRailRadarPnr(pnr));
  });

  app.get('/api/trains/:number/fare', async (req, res) => {
    res.json(await fetchRailRadarFare(req.params.number, String(req.query.from || ''), String(req.query.to || '')));
  });

  app.post('/api/telemetry/ping', async (req, res) => {
    const result = await ingestTelemetryPing(req.body || {});
    metric('telemetry.ping_received', 1, { outcome: result.learnedTower ? 'learned_tower' : 'gps' });
    if (result.snapshot) {
      broadcastWs({ type: 'TRAIN_TELEMETRY', snapshot: result.snapshot });
    }
    res.json(result);
  });

  app.get('/api/towers/lookup', (req, res) => {
    const { mcc, mnc, lac, cid } = req.query;
    if (!mcc || !mnc || !lac || !cid) {
      return res.status(400).json({ error: 'mcc, mnc, lac, cid required' });
    }
    const tower = liveDb
      .prepare('SELECT * FROM cell_towers WHERE mcc = ? AND mnc = ? AND lac = ? AND cid = ?')
      .get(Number(mcc), Number(mnc), Number(lac), Number(cid));
    res.json({ found: Boolean(tower), tower: tower || null });
  });

  app.get('/api/towers/export', (_req, res) => {
    const rows = liveDb
      .prepare('SELECT mcc, mnc, lac, cid, station_code, lat, lng, source FROM cell_towers LIMIT 5000')
      .all();
    res.json({ towers: rows.map((t) => [t.mcc, t.mnc, t.lac, t.cid, t.station_code || '', t.lat, t.lng]) });
  });

  app.get('/api/community/messages', (req, res) => {
    const room = String(req.query.room || 'global');
    const msgs = liveDb
      .prepare('SELECT * FROM railfan_messages WHERE room = ? ORDER BY created_at DESC LIMIT 60')
      .all(room)
      .reverse();
    res.json({ messages: msgs });
  });

  app.post('/api/community/messages', (req, res) => {
    const { room = 'global', author = 'RailYatri', badge = 'Traveler', trainNumber, locoNumber, stationCode, message } =
      req.body || {};
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: 'Message required' });
    }
    const createdAt = Date.now();
    const info = liveDb
      .prepare(`
        INSERT INTO railfan_messages (room, author, badge, train_number, loco_number, station_code, message, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        String(room),
        String(author).slice(0, 32),
        String(badge).slice(0, 24),
        trainNumber ? String(trainNumber) : null,
        locoNumber ? String(locoNumber).slice(0, 32) : null,
        stationCode ? String(stationCode).toUpperCase().slice(0, 8) : null,
        String(message).trim().slice(0, 400),
        createdAt
      );

    const item = {
      id: Number(info.lastInsertRowid),
      room,
      author,
      badge,
      train_number: trainNumber || null,
      loco_number: locoNumber || null,
      station_code: stationCode ? String(stationCode).toUpperCase() : null,
      message: String(message).trim().slice(0, 400),
      created_at: createdAt,
    };
    broadcastWs({ type: 'CHAT_MESSAGE', message: item });
    res.json({ ok: true, message: item });
  });

  app.get('/api/settings/providers', (_req, res) => {
    res.json({ providers: getProviderConfigs() });
  });

  app.post('/api/settings/providers', (req, res) => {
    const entries = req.body || {};
    for (const [k, v] of Object.entries(entries)) {
      if (typeof v === 'string' && !v.includes('••••')) {
        saveProviderConfig(k, v);
      }
    }
    res.json({ ok: true, providers: getProviderConfigs() });
  });

  app.post('/api/settings/providers/test', async (_req, res) => {
    res.json({ results: await testConfiguredProviders() });
  });

  return app;
}
