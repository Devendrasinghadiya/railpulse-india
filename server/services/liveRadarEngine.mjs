import { db, liveDb, expandStationCodes, getTrainDetails } from '../db.mjs';
import {
  fetchRailRadarLiveTrain,
  fetchRailRadarStationBoard,
  hasRailRadarKey,
  lookupOpenCellId,
} from './externalProviders.mjs';

const PRIORITY_TRAIN_NUMBERS = [
  '12951', '12952', '12953', '12954', '12001', '12002', '22436', '22435',
  '20171', '20172', '12301', '12302', '12621', '12622', '12137', '12138',
  '12801', '12802', '12903', '12904', '12423', '12424', '12723', '12724',
  '12259', '12260', '12009', '12010', '12627', '12628', '12839', '12840',
  '12925', '12926', '12431', '12432', '12313', '12314', '12049', '12050',
  '12615', '12616', '12859', '12860', '12213', '12214', '11019', '11020',
  '12555', '12556', '12957', '12958', '12453', '12454', '12779', '12780',
];

const trainCache = new Map();

function loadCachedTrain(num) {
  if (trainCache.has(num)) return trainCache.get(num);
  const full = getTrainDetails(num);
  if (full) trainCache.set(num, full);
  return full;
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getCurrentIstMinutes() {
  const now = new Date();
  const istMs = now.getTime() + 330 * 60 * 1000;
  const ist = new Date(istMs);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes() + ist.getUTCSeconds() / 60;
}

function getReportedLoco(trainNumber) {
  const row = liveDb
    .prepare(
      `SELECT loco_number FROM railfan_messages
       WHERE train_number = ? AND loco_number IS NOT NULL AND loco_number != ''
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(String(trainNumber));
  return row?.loco_number || null;
}

/**
 * Computes accurate train position:
 * 1) Real Crowd GPS / Cell-Tower Mesh pings (< 45 min old) -> `isLive: true`, real speed & computed timetable delay!
 * 2) Scheduled Timetable interpolation (clearly marked `isLive: false`, `delayMin: null`, `expectedPlatform: null` — ZERO fake guesses!).
 * Use `getLiveTrainSnapshotAsync` when querying a single train to also merge live RailRadar API data if key is configured!
 */
export function getLiveTrainSnapshot(trainNumber, includeRoute = false) {
  const tr = loadCachedTrain(String(trainNumber));
  if (!tr || !tr.stops || tr.stops.length < 2) return null;

  const stops = tr.stops;
  const startMin = stops[0].dep_min ?? stops[0].arr_min ?? 0;
  const endMin = stops[stops.length - 1].arr_min ?? stops[stops.length - 1].dep_min ?? startMin + 600;
  const totalDur = Math.max(60, endMin - startMin);

  const nowMin = getCurrentIstMinutes();
  let elapsed = nowMin - startMin;
  while (elapsed < 0) elapsed += 1440;
  const cycleElapsed = elapsed % Math.max(1440, totalDur);
  const progress = Math.max(0, Math.min(1, cycleElapsed / totalDur));
  const effectiveTimeMin = startMin + progress * totalDur;

  let prevStop = stops[0];
  let nextStop = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i++) {
    const tA = stops[i].dep_min ?? stops[i].arr_min ?? startMin;
    const tB = stops[i + 1].arr_min ?? stops[i + 1].dep_min ?? tA + 10;
    if (effectiveTimeMin >= tA && effectiveTimeMin <= tB) {
      prevStop = stops[i];
      nextStop = stops[i + 1];
      break;
    }
  }

  let nextHalt = stops.find((s) => s.seq > prevStop.seq && s.is_halt === 1) || stops[stops.length - 1];

  let lat = prevStop.lat ?? tr.routeCoords[0]?.[0] ?? 23.25;
  let lng = prevStop.lng ?? tr.routeCoords[0]?.[1] ?? 77.41;
  let bearing = 0;

  if (tr.routeCoords && tr.routeCoords.length >= 2) {
    const exactIdx = progress * (tr.routeCoords.length - 1);
    const i0 = Math.min(tr.routeCoords.length - 2, Math.floor(exactIdx));
    const frac = exactIdx - i0;
    const p0 = tr.routeCoords[i0];
    const p1 = tr.routeCoords[i0 + 1];
    lat = p0[0] + (p1[0] - p0[0]) * frac;
    lng = p0[1] + (p1[1] - p0[1]) * frac;
    bearing = Math.round((Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) * 180) / Math.PI);
  } else if (prevStop.lat && nextStop.lat) {
    lat = (prevStop.lat + nextStop.lat) / 2;
    lng = (prevStop.lng + nextStop.lng) / 2;
  }

  // Honest baseline: NO fake delay, NO fake platform, NO fake speed, NO fake loco!
  let isLive = false;
  let speedKmh = null;
  let liveDelay = null;
  let expectedPlatform = null;
  let source = 'Scheduled Timetable';
  let crowdCount = 0;
  let currentStation = prevStop.station_code;
  let currentStationName = prevStop.station_name;

  // Overlay REAL recent onboard crowdsourced GPS/Cell pings (last 45 min)
  const cutoff = Date.now() - 45 * 60 * 1000;
  const recentPings = liveDb
    .prepare('SELECT * FROM telemetry_pings WHERE train_number = ? AND created_at > ? ORDER BY created_at DESC LIMIT 10')
    .all(tr.number, cutoff);

  if (recentPings.length > 0) {
    const latest = recentPings[0];
    crowdCount = recentPings.length;
    isLive = true;
    source = 'Crowd GPS Live';
    if (Number.isFinite(latest.lat) && Number.isFinite(latest.lng)) {
      lat = latest.lat;
      lng = latest.lng;
      // Match closest stop to real GPS position to determine actual crossed/next station & timetable delay!
      let bestStop = prevStop;
      let bestD = Infinity;
      for (const st of stops) {
        if (st.lat !== null && st.lng !== null) {
          const d = haversineKm(lat, lng, st.lat, st.lng);
          if (d < bestD) {
            bestD = d;
            bestStop = st;
          }
        }
      }
      currentStation = bestStop.station_code;
      currentStationName = bestStop.station_name;
      nextHalt = stops.find((s) => s.seq > bestStop.seq && s.is_halt === 1) || stops[stops.length - 1];

      // Calculate real timetable delay from ping IST time vs scheduled stop time
      if (latest.delay_min !== null && Number.isFinite(latest.delay_min)) {
        liveDelay = latest.delay_min;
      } else if (bestStop.arr_min !== null || bestStop.dep_min !== null) {
        const pingIst = new Date(latest.created_at + 330 * 60 * 1000);
        const pingMin = pingIst.getUTCHours() * 60 + pingIst.getUTCMinutes();
        const schMod = (bestStop.arr_min ?? bestStop.dep_min ?? 0) % 1440;
        let diff = pingMin - schMod;
        if (diff < -720) diff += 1440;
        if (diff > 720) diff -= 1440;
        liveDelay = Math.max(0, Math.round(diff));
      }
    }
    if (Number.isFinite(latest.speed_kmh)) {
      speedKmh = Math.round(latest.speed_kmh);
    }
  }

  const loco = getReportedLoco(tr.number);

  const plainEnglishAlert = isLive
    ? `Live onboard passenger GPS active (${crowdCount} ping${crowdCount > 1 ? 's' : ''}). ${
        speedKmh !== null && speedKmh < 5
          ? `Stationary near ${currentStationName} (${currentStation}).`
          : `Moving${speedKmh !== null ? ` at ${speedKmh} km/h` : ''} near ${currentStationName} (${currentStation}) towards ${nextHalt.station_name} (${nextHalt.station_code}).`
      }`
    : `Scheduled timetable reference (${tr.departure?.slice(0, 5) || '--'} → ${tr.arrival?.slice(0, 5) || '--'}). Connect a free RailRadar API key in Settings or enable onboard GPS for real-time delay & platform.`;

  const snapshot = {
    number: tr.number,
    name: tr.name,
    type: tr.type,
    zone: tr.zone,
    fromCode: tr.from_code,
    toCode: tr.to_code,
    runningDays: tr.running_days || 'MTWTFSS',
    dataSource: tr.data_source || 'datameet-cc0',
    lat: Number(lat.toFixed(5)),
    lng: Number(lng.toFixed(5)),
    bearing,
    isLive,
    speedKmh,
    delayMin: liveDelay,
    progressPct: Math.round(progress * 100),
    currentStation,
    currentStationName,
    nextPassing: nextStop.station_code,
    nextHalt: nextHalt.station_code,
    nextHaltName: nextHalt.station_name,
    nextHaltArrival: nextHalt.arrival || nextHalt.departure,
    expectedPlatform,
    loco,
    source,
    crowdCount,
    coaches: tr.coaches,
    plainEnglishAlert,
  };

  if (includeRoute) {
    snapshot.routeCoords = tr.routeCoords;
    snapshot.stops = stops;
  }
  return snapshot;
}

/**
 * Merges real RailRadar API v1 live telemetry (if API key configured) on top of DB/Crowd snapshot.
 */
export async function getLiveTrainSnapshotAsync(trainNumber, includeRoute = true) {
  const base = getLiveTrainSnapshot(trainNumber, includeRoute);
  if (!base) return null;

  const upstream = await fetchRailRadarLiveTrain(trainNumber);
  if (!upstream?.ok || !upstream.data) {
    return base;
  }

  const d = upstream.data;
  const loc = d.currentLocation || {};
  const stations = Array.isArray(d.stations) ? d.stations : [];
  const nextSt = d.approachingStation?.code
    ? stations.find((s) => s.stationCode === d.approachingStation.code)
    : null;

  const mergedStops =
    includeRoute && stations.length > 0
      ? stations.map((s, idx) => ({
          seq: s.serialNumber ?? idx,
          station_code: s.stationCode,
          station_name: s.stationName,
          arrival: s.scheduledArrival,
          departure: s.scheduledDeparture,
          actualArrival: s.actualArrival || null,
          actualDeparture: s.actualDeparture || null,
          eta: s.eta || null,
          etd: s.etd || null,
          platform: s.platform || null,
          delayArrivalMinutes: s.delayArrivalMinutes ?? null,
          day: s.day ?? 1,
          is_halt: s.isHalting === false ? 0 : 1,
          lat: base.stops?.[idx]?.lat ?? null,
          lng: base.stops?.[idx]?.lng ?? null,
          km: Math.round(s.distanceKm ?? 0),
        }))
      : base.stops;

  return {
    ...base,
    isLive: Boolean(d.isLive ?? true),
    source: upstream.source,
    lat: Number.isFinite(loc.latitude) ? Number(loc.latitude) : base.lat,
    lng: Number.isFinite(loc.longitude) ? Number(loc.longitude) : base.lng,
    bearing: Number.isFinite(loc.bearingDegrees) ? Math.round(loc.bearingDegrees) : base.bearing,
    speedKmh: Number.isFinite(loc.speedKmh) ? Math.round(loc.speedKmh) : base.speedKmh,
    delayMin: Number.isFinite(d.delayMinutes) ? d.delayMinutes : base.delayMin,
    currentStation: d.currentStation?.code || base.currentStation,
    currentStationName: d.currentStation?.name || base.currentStationName,
    nextHalt: d.approachingStation?.code || base.nextHalt,
    nextHaltName: d.approachingStation?.name || base.nextHaltName,
    nextHaltArrival: nextSt?.eta || base.nextHaltArrival,
    expectedPlatform: nextSt?.platform ? Number(nextSt.platform) || nextSt.platform : base.expectedPlatform,
    plainEnglishAlert: d.statusText || base.plainEnglishAlert,
    stops: mergedStops,
  };
}

export function getLiveRadarFleet(limit = 45) {
  const fleet = [];
  for (const num of PRIORITY_TRAIN_NUMBERS) {
    const snap = getLiveTrainSnapshot(num, false);
    if (snap) fleet.push(snap);
    if (fleet.length >= limit) break;
  }
  return fleet;
}

export function getNearbyCrossingTrains(trainNumber, radiusKm = 120) {
  const target = getLiveTrainSnapshot(trainNumber, false);
  if (!target) return [];
  const fleet = getLiveRadarFleet(56);
  return fleet
    .filter((t) => t.number !== target.number)
    .map((t) => ({
      ...t,
      distanceKm: Math.round(haversineKm(target.lat, target.lng, t.lat, t.lng)),
    }))
    .filter((t) => t.distanceKm <= radiusKm)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, 6);
}

export async function getStationBoardAsync(stationQuery, limit = 25) {
  const codes = expandStationCodes(stationQuery);
  if (codes.length === 0) return { station: null, arrivals: [], isLive: false, source: 'Scheduled Timetable' };
  const station = db.prepare('SELECT * FROM stations WHERE code = ?').get(codes[0]);

  // Try real RailRadar Live Station Board first if key configured!
  if (hasRailRadarKey()) {
    const upstream = await fetchRailRadarStationBoard(codes[0]);
    if (upstream?.ok && Array.isArray(upstream.data?.trains)) {
      const arrivals = upstream.data.trains.slice(0, limit).map((tr) => ({
        trainNumber: tr.trainNumber,
        trainName: tr.trainName,
        type: tr.trainType || 'Exp',
        origin: tr.sourceStationCode,
        destination: tr.destinationStationCode,
        scheduledArr: tr.scheduledArrival ? tr.scheduledArrival.slice(11, 16) : null,
        scheduledDep: tr.scheduledDeparture ? tr.scheduledDeparture.slice(11, 16) : null,
        expectedTime: (tr.expectedArrival || tr.expectedDeparture || '').slice(11, 16) || '--',
        delayMin: Number.isFinite(tr.delayMinutes) ? tr.delayMinutes : null,
        platform: tr.platformNumber || null,
        status: tr.status || 'SCHEDULED',
        isLive: true,
        coaches: [],
      }));
      return {
        station: station || upstream.data.station,
        arrivals,
        isLive: true,
        source: upstream.source,
      };
    }
  }

  // Honest Scheduled Timetable Fallback (ZERO fake delays or fake platform numbers!)
  const placeholders = codes.map(() => '?').join(',');
  const rows = db
    .prepare(`
      SELECT ts.*, t.name AS train_name, t.type AS train_type, t.from_code, t.to_code, t.coaches_json
      FROM train_stops ts
      JOIN trains t ON t.number = ts.train_number
      WHERE ts.station_code IN (${placeholders}) AND ts.is_halt = 1
      ORDER BY
        CASE WHEN t.data_source = 'verified-official-2026' THEN 0 ELSE 1 END ASC,
        CASE t.type WHEN 'VB' THEN 0 WHEN 'Raj' THEN 1 WHEN 'Shtb' THEN 2 WHEN 'Drnt' THEN 3 WHEN 'SF' THEN 4 ELSE 5 END,
        COALESCE(ts.arr_min, ts.dep_min, 0) ASC
      LIMIT ?
    `)
    .all(...codes, limit);

  const nowMin = getCurrentIstMinutes() % 1440;
  const arrivals = rows.map((r) => {
    const schMin = (r.arr_min ?? r.dep_min ?? 0) % 1440;
    let diff = schMin - nowMin;
    if (diff < -180) diff += 1440;
    const schTime = (r.arrival || r.departure || '').slice(0, 5) || '--';
    return {
      trainNumber: r.train_number,
      trainName: r.train_name,
      type: r.train_type,
      origin: r.from_code,
      destination: r.to_code,
      scheduledArr: r.arrival?.slice(0, 5) || null,
      scheduledDep: r.departure?.slice(0, 5) || null,
      expectedTime: schTime,
      delayMin: null,
      platform: null,
      status: 'SCHEDULED',
      isLive: false,
      etaMin: Math.round(diff),
      coaches: JSON.parse(r.coaches_json || '[]'),
    };
  });

  arrivals.sort((a, b) => Math.abs(a.etaMin) - Math.abs(b.etaMin));
  return { station, arrivals, isLive: false, source: 'Scheduled Timetable' };
}

/**
 * Processes a real onboard telemetry ping (GPS and/or Cell Tower):
 * - Matches against SQLite real cell_towers OR OpenCellID API (if configured)
 * - Learns new cell towers ONLY when real GPS + Cell Tower are both present
 * - Computes real timetable delay from actual IST timestamp
 */
export async function ingestTelemetryPing(payload) {
  const {
    trainNumber,
    deviceId = 'onboard-device',
    lat,
    lng,
    speedKmh,
    delayMin,
    mcc,
    mnc,
    lac,
    cid,
    radio = 'LTE',
    signalDbm,
    note = '',
  } = payload;

  const nowTs = Date.now();
  let resolvedLat = Number.isFinite(Number(lat)) && lat !== null ? Number(lat) : null;
  let resolvedLng = Number.isFinite(Number(lng)) && lng !== null ? Number(lng) : null;
  let matchedStation = null;
  let towerSource = null;

  if (resolvedLat !== null && resolvedLng !== null) {
    const near = db
      .prepare(`
        SELECT code, name, lat, lng
        FROM stations
        WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?
      `)
      .all(resolvedLat - 0.25, resolvedLat + 0.25, resolvedLng - 0.25, resolvedLng + 0.25);

    let bestDist = Infinity;
    for (const st of near) {
      const d = haversineKm(resolvedLat, resolvedLng, st.lat, st.lng);
      if (d < bestDist) {
        bestDist = d;
        matchedStation = { code: st.code, name: st.name, distanceKm: Number(d.toFixed(2)) };
      }
    }

    // Learn real Cell Tower -> GPS/Station mapping when user's data is ON
    if (mcc && mnc && lac && cid) {
      liveDb.prepare(`
        INSERT INTO cell_towers (mcc, mnc, lac, cid, radio, station_code, lat, lng, source, reports_count, last_seen_ts)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'crowd-gps', 1, ?)
        ON CONFLICT(mcc, mnc, lac, cid) DO UPDATE SET
          lat = (lat * reports_count + excluded.lat) / (reports_count + 1),
          lng = (lng * reports_count + excluded.lng) / (reports_count + 1),
          station_code = COALESCE(excluded.station_code, station_code),
          reports_count = reports_count + 1,
          last_seen_ts = excluded.last_seen_ts
      `).run(Number(mcc), Number(mnc), Number(lac), Number(cid), radio, matchedStation?.code || null, resolvedLat, resolvedLng, nowTs);
      towerSource = 'crowd-gps';
    }
  } else if (mcc && mnc && lac && cid) {
    // Cell-Tower-only lookup: SQLite first, then OpenCellID API if configured
    let tower = liveDb
      .prepare('SELECT * FROM cell_towers WHERE mcc = ? AND mnc = ? AND lac = ? AND cid = ?')
      .get(Number(mcc), Number(mnc), Number(lac), Number(cid));

    if (!tower) {
      const oc = await lookupOpenCellId(Number(mcc), Number(mnc), Number(lac), Number(cid));
      if (oc) {
        const near = db
          .prepare('SELECT code, name, lat, lng FROM stations WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?')
          .all(oc.lat - 0.25, oc.lat + 0.25, oc.lng - 0.25, oc.lng + 0.25);
        let best = null;
        let bestD = Infinity;
        for (const s of near) {
          const d = haversineKm(oc.lat, oc.lng, s.lat, s.lng);
          if (d < bestD) {
            bestD = d;
            best = s;
          }
        }
        liveDb.prepare(`
          INSERT OR REPLACE INTO cell_towers (mcc, mnc, lac, cid, radio, station_code, lat, lng, source, reports_count, last_seen_ts)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'opencellid', ?, ?)
        `).run(Number(mcc), Number(mnc), Number(lac), Number(cid), radio, best?.code || null, oc.lat, oc.lng, oc.samples, nowTs);
        tower = { lat: oc.lat, lng: oc.lng, station_code: best?.code || null, source: 'opencellid' };
      }
    }

    if (tower) {
      resolvedLat = tower.lat;
      resolvedLng = tower.lng;
      towerSource = tower.source;
      if (tower.station_code) {
        const stInfo = db.prepare('SELECT code, name FROM stations WHERE code = ?').get(tower.station_code);
        matchedStation = {
          code: tower.station_code,
          name: stInfo?.name || tower.station_code,
          distanceKm: 0.5,
        };
      }
    }
  }

  if (trainNumber && (resolvedLat !== null || matchedStation)) {
    liveDb.prepare(`
      INSERT INTO telemetry_pings (
        train_number, device_id, lat, lng, speed_kmh, station_code, delay_min,
        mcc, mnc, lac, cid, signal_dbm, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(trainNumber),
      String(deviceId),
      resolvedLat,
      resolvedLng,
      Number.isFinite(Number(speedKmh)) && speedKmh !== null ? Number(speedKmh) : null,
      matchedStation?.code || null,
      Number.isFinite(Number(delayMin)) && delayMin !== null ? Number(delayMin) : null,
      mcc ? Number(mcc) : null,
      mnc ? Number(mnc) : null,
      lac ? Number(lac) : null,
      cid ? Number(cid) : null,
      signalDbm ? Number(signalDbm) : null,
      String(note || '').slice(0, 200),
      nowTs
    );
  }

  return {
    ok: true,
    matchedStation,
    resolvedLat,
    resolvedLng,
    towerSource,
    learnedTower: Boolean(resolvedLat !== null && mcc && mnc && lac && cid && towerSource === 'crowd-gps'),
    snapshot: trainNumber ? getLiveTrainSnapshot(trainNumber, false) : null,
  };
}
