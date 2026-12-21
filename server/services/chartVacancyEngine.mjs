import { db, liveDb, expandStationCodes, getTrainDetails } from '../db.mjs';
import { fetchRailRadarCoaches, fetchRailRadarSeats, hasRailRadarKey } from './externalProviders.mjs';

export function getCoachSpec(coachCode) {
  const c = coachCode.toUpperCase();
  if (c === 'LOCO' || c === 'EOG' || c === 'SLR' || c === 'PC' || c.startsWith('GEN')) {
    return null;
  }
  if (c.startsWith('H')) return { cls: '1A', label: 'First AC', totalBerths: 24, layout: '1A' };
  if (c.startsWith('A')) return { cls: '2A', label: 'AC 2 Tier', totalBerths: 48, layout: '2A' };
  if (c.startsWith('B') || c.startsWith('G')) return { cls: '3A', label: 'AC 3 Tier', totalBerths: 72, layout: '3A' };
  if (c.startsWith('M')) return { cls: '3E', label: 'AC 3 Economy', totalBerths: 80, layout: '3E' };
  if (c.startsWith('E')) return { cls: 'EC', label: 'Exec Chair Car', totalBerths: 52, layout: 'EC' };
  if (c.startsWith('C')) return { cls: 'CC', label: 'AC Chair Car', totalBerths: 78, layout: 'CC' };
  if (c.startsWith('D')) return { cls: '2S', label: 'Second Sitting', totalBerths: 100, layout: 'CC' };
  return { cls: 'SL', label: 'Sleeper', totalBerths: 72, layout: 'SL' };
}

export function getBerthType(layout, num) {
  if (layout === '1A') return num % 2 === 1 ? 'LB' : 'UB';
  if (layout === '2A') return ['LB', 'UB', 'LB', 'UB', 'SL', 'SU'][(num - 1) % 6];
  if (layout === 'EC') return ['W', 'A', 'A', 'W'][(num - 1) % 4];
  if (layout === 'CC' || layout === '2S') return ['W', 'M', 'A', 'A', 'W'][(num - 1) % 5];
  return ['LB', 'MB', 'UB', 'LB', 'MB', 'UB', 'SL', 'SU'][(num - 1) % 8];
}

/**
 * Builds STRICTLY REAL vacancy matrix for a train:
 * - Zero fake/seeded random vacancies!
 * - Each segment starts as `null` (unknown / unverified) unless populated by:
 *   1) Imported official IRCTC Chart data (`source = 'irctc-chart-import'`)
 *   2) Real onboard crowd reports (`source = 'crowd'`)
 */
export function buildTrainVacancyMatrix(trainNumber, dateStr, overrideCoaches = null) {
  const train = getTrainDetails(trainNumber);
  if (!train) return null;

  const halts = train.stops.filter((s) => s.is_halt === 1);
  if (halts.length < 2) return null;
  const segCount = halts.length - 1;

  const haltIdxByCode = new Map();
  halts.forEach((h, idx) => haltIdxByCode.set(h.station_code, idx));

  // Query real reports for this train & date (plus timeless recent crowd reports from last 18h)
  const recentCutoff = Date.now() - 18 * 3600 * 1000;
  const reports = liveDb
    .prepare(
      `SELECT * FROM crowd_vacancy_reports
       WHERE train_number = ? AND (journey_date = ? OR (journey_date = '' AND created_at > ?))
       ORDER BY created_at ASC`
    )
    .all(train.number, dateStr, recentCutoff);

  const reportsMap = new Map();
  let hasImportedChart = false;
  let hasCrowdReports = false;

  for (const r of reports) {
    if (r.source === 'irctc-chart-import') hasImportedChart = true;
    else hasCrowdReports = true;
    const key = `${r.coach}:${r.berth}`;
    if (!reportsMap.has(key)) reportsMap.set(key, []);
    reportsMap.get(key).push(r);
  }

  const coachList = Array.isArray(overrideCoaches) && overrideCoaches.length > 0 ? overrideCoaches : train.coaches;
  const coaches = [];

  for (const coachCode of coachList) {
    const spec = getCoachSpec(coachCode);
    if (!spec) continue;

    const berths = [];
    for (let b = 1; b <= spec.totalBerths; b++) {
      const berthType = getBerthType(spec.layout, b);
      // null = unknown/no chart data yet; true = verified vacant; false = verified occupied
      const segState = new Array(segCount).fill(null);
      const bReports = reportsMap.get(`${coachCode}:${b}`);
      let sourceLabel = null;

      if (bReports) {
        for (const rep of bReports) {
          const fIdx = haltIdxByCode.get(rep.from_code);
          const tIdx = haltIdxByCode.get(rep.to_code);
          if (fIdx !== undefined && tIdx !== undefined && tIdx > fIdx) {
            const val = rep.status === 'VACANT';
            for (let s = fIdx; s < tIdx; s++) segState[s] = val;
            sourceLabel = rep.source;
          }
        }
      }

      berths.push({
        number: b,
        type: berthType,
        segVacant: segState,
        crowdVerified: Boolean(bReports && bReports.length > 0),
        source: sourceLabel,
      });
    }

    coaches.push({
      coach: coachCode,
      cls: spec.cls,
      label: spec.label,
      layout: spec.layout,
      totalBerths: spec.totalBerths,
      berths,
    });
  }

  return {
    train: {
      number: train.number,
      name: train.name,
      type: train.type,
      zone: train.zone,
      from_code: train.from_code,
      to_code: train.to_code,
      departure: train.departure,
      arrival: train.arrival,
      distance: train.distance,
      runningDays: train.running_days || 'MTWTFSS',
      dataSource: train.data_source || 'datameet-cc0',
      coachOrder: coachList,
    },
    date: dateStr,
    halts,
    coaches,
    hasImportedChart,
    hasCrowdReports,
    totalReports: reports.length,
  };
}

/**
 * Real Seat-Chain Solver on verified vacant segments ONLY (`segVacant[s] === true`).
 * Never uses guessed or fabricated seats!
 */
export function solveSeatChains(matrix, fromHaltIdx, toHaltIdx, classFilter = 'ALL') {
  const { halts, coaches } = matrix;
  const segStart = fromHaltIdx;
  const segEnd = toHaltIdx;
  const totalSegs = segEnd - segStart;
  if (totalSegs <= 0) return { directSeats: [], directCount: 0, chains: [], classSummary: [] };

  const classSummary = {};
  const directSeats = [];
  const intervalsByStart = Array.from({ length: segEnd }, () => []);

  for (let cIdx = 0; cIdx < coaches.length; cIdx++) {
    const c = coaches[cIdx];
    if (!classSummary[c.cls]) {
      classSummary[c.cls] = { cls: c.cls, label: c.label, fullVacant: 0, partialVacantBerths: 0, coaches: 0 };
    }
    classSummary[c.cls].coaches += 1;

    const inFilter = !classFilter || classFilter === 'ALL' || c.cls === classFilter;

    for (const berth of c.berths) {
      let allVacant = true;
      let anyVacant = false;
      for (let s = segStart; s < segEnd; s++) {
        if (berth.segVacant[s] === true) anyVacant = true;
        else allVacant = false;
      }
      if (allVacant) classSummary[c.cls].fullVacant += 1;
      else if (anyVacant) classSummary[c.cls].partialVacantBerths += 1;

      if (!inFilter || !anyVacant) continue;

      if (allVacant) {
        directSeats.push({
          coach: c.coach,
          cls: c.cls,
          berth: berth.number,
          type: berth.type,
          crowdVerified: berth.crowdVerified,
          coachIndex: cIdx,
        });
      }

      let s = segStart;
      while (s < segEnd) {
        if (berth.segVacant[s] !== true) {
          s++;
          continue;
        }
        let e = s + 1;
        while (e < segEnd && berth.segVacant[e] === true) e++;
        intervalsByStart[s].push({
          startIdx: s,
          endIdx: e,
          coach: c.coach,
          coachIndex: cIdx,
          cls: c.cls,
          berth: berth.number,
          type: berth.type,
          crowdVerified: berth.crowdVerified,
          len: e - s,
        });
        s = e;
      }
    }
  }

  const berthScore = (t) => (t === 'LB' || t === 'SL' || t === 'W' ? 0 : t === 'SU' || t === 'UB' ? 1 : 2);
  for (let s = segStart; s < segEnd; s++) {
    intervalsByStart[s].sort((a, b) => b.len - a.len || berthScore(a.type) - berthScore(b.type));
  }

  const chains = [];
  if (directSeats.length > 0) {
    const bestDirect = directSeats
      .slice()
      .sort((a, b) => berthScore(a.type) - berthScore(b.type) || a.coachIndex - b.coachIndex)[0];
    chains.push({
      id: `direct-${bestDirect.coach}-${bestDirect.berth}`,
      switches: 0,
      coveragePct: 100,
      hasGap: false,
      segments: [
        {
          fromCode: halts[segStart].station_code,
          fromName: halts[segStart].station_name,
          depTime: halts[segStart].departure || halts[segStart].arrival,
          toCode: halts[segEnd].station_code,
          toName: halts[segEnd].station_name,
          arrTime: halts[segEnd].arrival || halts[segEnd].departure,
          coach: bestDirect.coach,
          cls: bestDirect.cls,
          berth: bestDirect.berth,
          type: bestDirect.type,
          vacant: true,
          crowdVerified: bestDirect.crowdVerified,
        },
      ],
      tteSummary: `Direct Berth: ${bestDirect.coach}-${bestDirect.berth} (${bestDirect.type}) | ${halts[segStart].station_code} -> ${halts[segEnd].station_code}`,
    });
  }

  // Multi-leg seat-split search across real vacant intervals
  const usedSignatures = new Set(chains.map((c) => c.tteSummary));
  const queue = [];
  const splitStartPool = intervalsByStart[segStart].filter((iv) => iv.endIdx < segEnd);
  for (const iv of splitStartPool.slice(0, 10)) {
    queue.push({ pos: iv.endIdx, legs: [iv], coachChanges: 0 });
  }

  let expansions = 0;
  while (queue.length > 0 && chains.length < 6 && expansions < 500) {
    expansions++;
    queue.sort((a, b) => a.legs.length - b.legs.length || b.pos - a.pos || a.coachChanges - b.coachChanges);
    const curr = queue.shift();

    if (curr.pos === segEnd) {
      const plan = formatChainPlan(curr.legs, halts, segStart, segEnd);
      if (!usedSignatures.has(plan.tteSummary)) {
        usedSignatures.add(plan.tteSummary);
        chains.push(plan);
      }
      continue;
    }
    if (curr.legs.length >= 5) continue;

    const prevLeg = curr.legs[curr.legs.length - 1];
    for (const nextIv of intervalsByStart[curr.pos].slice(0, 8)) {
      if (nextIv.coach === prevLeg.coach && nextIv.berth === prevLeg.berth) continue;
      const pen = nextIv.coach === prevLeg.coach ? 0 : Math.abs(nextIv.coachIndex - prevLeg.coachIndex) <= 1 ? 1 : 2;
      queue.push({ pos: nextIv.endIdx, legs: [...curr.legs, nextIv], coachChanges: curr.coachChanges + pen });
    }
  }

  // Partial coverage best-effort chain if user imported only some segments so far
  const anyVacantAnywhere = intervalsByStart.some((arr) => arr.length > 0);
  if (chains.length === 0 && anyVacantAnywhere) {
    const greedyLegs = [];
    let cursor = segStart;
    while (cursor < segEnd) {
      const cands = intervalsByStart[cursor];
      if (cands.length > 0) {
        greedyLegs.push({ ...cands[0], vacant: true });
        cursor = cands[0].endIdx;
      } else {
        let gapEnd = cursor + 1;
        while (gapEnd < segEnd && intervalsByStart[gapEnd].length === 0) gapEnd++;
        greedyLegs.push({
          startIdx: cursor,
          endIdx: gapEnd,
          coach: 'UNCOVERED',
          cls: classFilter !== 'ALL' ? classFilter : '--',
          berth: '--',
          type: 'GAP',
          vacant: false,
        });
        cursor = gapEnd;
      }
    }
    if (greedyLegs.some((l) => l.vacant)) {
      chains.push(formatChainPlan(greedyLegs, halts, segStart, segEnd));
    }
  }

  return {
    directSeats: directSeats.slice(0, 60),
    directCount: directSeats.length,
    chains,
    classSummary: Object.values(classSummary),
  };
}

function formatChainPlan(legs, halts, segStart, segEnd) {
  let coveredSegs = 0;
  const segments = legs.map((leg) => {
    const isVac = leg.vacant !== false;
    if (isVac) coveredSegs += leg.endIdx - leg.startIdx;
    return {
      fromCode: halts[leg.startIdx].station_code,
      fromName: halts[leg.startIdx].station_name,
      depTime: halts[leg.startIdx].departure || halts[leg.startIdx].arrival,
      toCode: halts[leg.endIdx].station_code,
      toName: halts[leg.endIdx].station_name,
      arrTime: halts[leg.endIdx].arrival || halts[leg.endIdx].departure,
      coach: leg.coach,
      cls: leg.cls,
      berth: leg.berth,
      type: leg.type,
      vacant: isVac,
      crowdVerified: Boolean(leg.crowdVerified),
    };
  });

  const totalSegs = segEnd - segStart;
  const coveragePct = Math.round((coveredSegs / totalSegs) * 100);
  const switches = Math.max(0, segments.filter((s) => s.vacant).length - 1);
  const hasGap = coveragePct < 100;
  const tteParts = segments.map((s) =>
    s.vacant ? `${s.coach}-${s.berth}(${s.type}) [${s.fromCode}->${s.toCode}]` : `GAP [${s.fromCode}->${s.toCode}]`
  );

  return {
    id: segments.map((s) => `${s.coach}-${s.berth}-${s.fromCode}`).join('_'),
    switches,
    coveragePct,
    hasGap,
    segments,
    tteSummary: tteParts.join('  =>  '),
  };
}

/**
 * Parses pasted IRCTC Chart text or structured entries and persists them to SQLite,
 * then immediately solves the best seat-split chain!
 * Accepted line formats:
 *   B2 18 LB MMCT BRC
 *   B4-41 SL BRC -> NDLS
 *   A1, 24, LB, KOTA, NDLS
 */
export function importOfficialChartVacancies({ trainNumber, journeyDate, rawText = '', entries = [] }) {
  const train = getTrainDetails(trainNumber);
  if (!train) return { ok: false, error: `Train ${trainNumber} not found` };
  const dateStr = journeyDate || new Date().toISOString().slice(0, 10);
  const halts = train.stops.filter((s) => s.is_halt === 1);
  const haltSet = new Set(halts.map((h) => h.station_code));

  const parsed = Array.isArray(entries) ? [...entries] : [];
  if (rawText && typeof rawText === 'string') {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    for (const line of lines) {
      // Match patterns like "B2 18 LB MMCT BRC" or "B4-41 (SL) BRC->NDLS" or CSV
      const cleaned = line.replace(/[-–—>|,/()]/g, ' ').replace(/\s+/g, ' ').trim();
      const tokens = cleaned.split(' ');
      if (tokens.length < 4) continue;
      const coach = tokens[0].toUpperCase();
      const berth = Number(tokens[1]);
      if (!Number.isFinite(berth) || berth < 1 || berth > 120) continue;

      let type = '';
      let fromIdxToken = 2;
      if (['LB', 'MB', 'UB', 'SL', 'SU', 'W', 'M', 'A', 'WS', 'MS', 'AS'].includes(tokens[2].toUpperCase())) {
        type = tokens[2].toUpperCase();
        fromIdxToken = 3;
      }
      if (tokens.length <= fromIdxToken + 1) continue;
      const fromCode = tokens[fromIdxToken].toUpperCase();
      const toCode = tokens[fromIdxToken + 1].toUpperCase();
      if (!haltSet.has(fromCode) || !haltSet.has(toCode)) continue;

      parsed.push({ coach, berth, berthType: type, fromCode, toCode });
    }
  }

  if (parsed.length === 0) {
    return {
      ok: false,
      error: `No valid halt pairs matched for train ${trainNumber}. Valid halts: ${halts.map((h) => h.station_code).join(', ')}`,
    };
  }

  const stmt = liveDb.prepare(`
    INSERT INTO crowd_vacancy_reports (
      train_number, journey_date, coach, berth, berth_type, cls, from_code, to_code, status, source, reporter_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'VACANT', 'irctc-chart-import', 'official-chart-import', ?)
  `);

  const nowTs = Date.now();
  let inserted = 0;
  liveDb.exec('BEGIN');
  for (const item of parsed) {
    const coach = String(item.coach || '').toUpperCase().trim();
    const berth = Number(item.berth);
    const fromCode = String(item.fromCode || '').toUpperCase().trim();
    const toCode = String(item.toCode || '').toUpperCase().trim();
    if (!coach || !Number.isFinite(berth) || !haltSet.has(fromCode) || !haltSet.has(toCode)) continue;
    const spec = getCoachSpec(coach);
    stmt.run(
      train.number,
      dateStr,
      coach,
      berth,
      item.berthType || (spec ? getBerthType(spec.layout, berth) : ''),
      spec?.cls || '',
      fromCode,
      toCode,
      nowTs
    );
    inserted++;
  }
  liveDb.exec('COMMIT');

  return { ok: true, importedCount: inserted, date: dateStr };
}

export async function searchCorridorChartVacancy({ from, to, date, cls = 'ALL', trainNumber = '' }) {
  const dateStr = date || new Date().toISOString().slice(0, 10);
  const apiKeyActive = hasRailRadarKey();

  if (trainNumber) {
    let liveCoaches = null;
    let liveAvailability = null;
    if (apiKeyActive) {
      const [cRes, sRes] = await Promise.all([
        fetchRailRadarCoaches(trainNumber),
        from && to ? fetchRailRadarSeats(trainNumber, from, to, dateStr, cls) : Promise.resolve(null),
      ]);
      if (cRes?.coaches?.length) {
        liveCoaches = ['LOCO', ...cRes.coaches.map((c) => c.coachId || c.coach)];
      }
      liveAvailability = sRes;
    }

    const matrix = buildTrainVacancyMatrix(trainNumber, dateStr, liveCoaches);
    if (!matrix) return { error: `Train ${trainNumber} not found`, results: [] };
    let fromIdx = 0;
    let toIdx = matrix.halts.length - 1;
    if (from) {
      const fCodes = expandStationCodes(from);
      const found = matrix.halts.findIndex((h) => fCodes.includes(h.station_code));
      if (found >= 0) fromIdx = found;
    }
    if (to) {
      const tCodes = expandStationCodes(to);
      const found = matrix.halts.findIndex((h, i) => i > fromIdx && tCodes.includes(h.station_code));
      if (found > fromIdx) toIdx = found;
    }
    const solved = solveSeatChains(matrix, fromIdx, toIdx, cls);
    const vacancyStatus = matrix.hasImportedChart
      ? 'IMPORTED_CHART'
      : matrix.hasCrowdReports
      ? 'CROWD_VERIFIED'
      : liveAvailability
      ? 'LIVE_AVAILABILITY_API'
      : 'NO_VACANCY_DATA';

    return {
      date: dateStr,
      from: matrix.halts[fromIdx]?.station_code,
      to: matrix.halts[toIdx]?.station_code,
      apiKeyActive,
      results: [
        {
          train: matrix.train,
          fromStop: matrix.halts[fromIdx],
          toStop: matrix.halts[toIdx],
          halts: matrix.halts,
          fromHaltIdx: fromIdx,
          toHaltIdx: toIdx,
          vacancyStatus,
          liveAvailability,
          ...solved,
          coaches: matrix.coaches,
        },
      ],
    };
  }

  const fromCodes = expandStationCodes(from);
  const toCodes = expandStationCodes(to);
  if (fromCodes.length === 0 || toCodes.length === 0) {
    return { date: dateStr, from, to, apiKeyActive, results: [] };
  }

  const METRO_EXPAND = {
    MMCT: ['MMCT', 'BCT', 'BDTS', 'DDR', 'CSTM', 'CSMT', 'LTT'],
    BCT: ['BCT', 'MMCT', 'BDTS', 'DDR', 'CSTM', 'CSMT', 'LTT'],
    NDLS: ['NDLS', 'NZM', 'DLI', 'ANVT', 'DEE'],
    HWH: ['HWH', 'SDAH', 'KOAA', 'SHM'],
    MAS: ['MAS', 'MGR', 'MS', 'TBM'],
    SBC: ['SBC', 'KSR', 'YPR', 'SMVB'],
  };

  function queryCandidates(fList, tList) {
    const fPh = fList.map(() => '?').join(',');
    const tPh = tList.map(() => '?').join(',');
    return db
      .prepare(`
        SELECT DISTINCT
          t.number,
          t.type,
          s1.station_code AS matched_from,
          s2.station_code AS matched_to,
          s1.seq AS seq1,
          s2.seq AS seq2
        FROM train_stops s1
        JOIN train_stops s2 ON s1.train_number = s2.train_number
        JOIN trains t ON t.number = s1.train_number
        WHERE s1.station_code IN (${fPh})
          AND s2.station_code IN (${tPh})
          AND s1.is_halt = 1
          AND s2.is_halt = 1
          AND s1.seq < s2.seq
          AND t.type NOT IN ('MEMU','DEMU','Pass')
        ORDER BY
          CASE WHEN t.data_source = 'verified-official-2026' THEN 0 ELSE 1 END ASC,
          CASE WHEN t.number LIKE '0%' THEN 1 ELSE 0 END ASC,
          CASE t.type WHEN 'VB' THEN 0 WHEN 'Raj' THEN 1 WHEN 'Shtb' THEN 2 WHEN 'Drnt' THEN 3 WHEN 'SF' THEN 4 ELSE 5 END,
          (s2.km - s1.km) ASC
        LIMIT 18
      `)
      .all(...fList, ...tList);
  }

  let candidates = queryCandidates(fromCodes, toCodes);
  if (candidates.length < 6) {
    const fWide = METRO_EXPAND[fromCodes[0]] || fromCodes;
    const tWide = METRO_EXPAND[toCodes[0]] || toCodes;
    if (fWide.length > fromCodes.length || tWide.length > toCodes.length) {
      const extra = queryCandidates(fWide, tWide);
      const seen = new Set(candidates.map((c) => c.number));
      for (const e of extra) {
        if (!seen.has(e.number)) {
          candidates.push(e);
          seen.add(e.number);
        }
      }
      candidates = candidates.slice(0, 18);
    }
  }

  const results = [];
  for (const cand of candidates) {
    const matrix = buildTrainVacancyMatrix(cand.number, dateStr);
    if (!matrix) continue;
    const fromIdx = matrix.halts.findIndex((h) => h.station_code === cand.matched_from);
    const toIdx = matrix.halts.findIndex((h, i) => i > fromIdx && h.station_code === cand.matched_to);
    if (fromIdx < 0 || toIdx <= fromIdx) continue;

    const solved = solveSeatChains(matrix, fromIdx, toIdx, cls);
    const vacancyStatus = matrix.hasImportedChart
      ? 'IMPORTED_CHART'
      : matrix.hasCrowdReports
      ? 'CROWD_VERIFIED'
      : 'NO_VACANCY_DATA';

    results.push({
      train: matrix.train,
      fromStop: matrix.halts[fromIdx],
      toStop: matrix.halts[toIdx],
      halts: matrix.halts,
      fromHaltIdx: fromIdx,
      toHaltIdx: toIdx,
      vacancyStatus,
      liveAvailability: null,
      ...solved,
      coaches: matrix.coaches,
    });
  }

  // Rank trains with verified/imported seat chains first, then verified 2026 flagship schedules
  results.sort((a, b) => {
    const aHas = a.chains.length > 0 ? 1 : 0;
    const bHas = b.chains.length > 0 ? 1 : 0;
    if (bHas !== aHas) return bHas - aHas;
    const aCov = a.chains[0]?.coveragePct ?? 0;
    const bCov = b.chains[0]?.coveragePct ?? 0;
    if (bCov !== aCov) return bCov - aCov;
    const aVer = a.train.dataSource === 'verified-official-2026' ? 0 : 1;
    const bVer = b.train.dataSource === 'verified-official-2026' ? 0 : 1;
    if (aVer !== bVer) return aVer - bVer;
    return (a.train.number.startsWith('0') ? 1 : 0) - (b.train.number.startsWith('0') ? 1 : 0);
  });

  return {
    date: dateStr,
    from: fromCodes[0],
    to: toCodes[0],
    apiKeyActive,
    results,
  };
}
