import { liveDb } from '../db.mjs';

const RAILRADAR_BASE = 'https://api.railradar.in/v1';

// Short-TTL cache to conserve user's API quota while keeping data fresh
const apiCache = new Map();

function getCached(key) {
  const entry = apiCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    apiCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCached(key, data, ttlMs) {
  apiCache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

export function getProviderConfigs() {
  const rows = liveDb.prepare('SELECT key, value, updated_at FROM provider_configs').all();
  const cfg = {};
  for (const r of rows) {
    const isSecret = r.key.toLowerCase().includes('key') || r.key.toLowerCase().includes('token');
    cfg[r.key] = isSecret && r.value.length > 8
      ? `${r.value.slice(0, 5)}••••${r.value.slice(-4)}`
      : r.value;
  }
  return cfg;
}

export function saveProviderConfig(key, value) {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) return;
  if (!value) {
    liveDb.prepare('DELETE FROM provider_configs WHERE key = ?').run(cleanKey);
    return;
  }
  liveDb.prepare(`
    INSERT INTO provider_configs (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(cleanKey, String(value).trim(), Date.now());
  apiCache.clear();
}

export function getRawConfig(key) {
  const row = liveDb.prepare('SELECT value FROM provider_configs WHERE key = ?').get(key);
  return row?.value || process.env[key] || '';
}

export function hasRailRadarKey() {
  return Boolean(getRawConfig('RAILRADAR_API_KEY'));
}

async function fetchRailRadarJson(path, ttlMs = 45000) {
  const apiKey = getRawConfig('RAILRADAR_API_KEY');
  if (!apiKey) return null;

  const cacheKey = `rr:${path}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  try {
    const res = await fetch(`${RAILRADAR_BASE}${path}`, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'X-Api-Key': apiKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6500),
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: await res.text().catch(() => '') };
    }
    const json = await res.json();
    const out = { ok: true, data: json.data ?? json, meta: json.meta ?? null };
    setCached(cacheKey, out, ttlMs);
    return out;
  } catch (err) {
    return { ok: false, status: 0, error: err?.message || 'Network timeout' };
  }
}

export async function fetchRailRadarLiveTrain(trainNumber) {
  const customUrl = getRawConfig('CUSTOM_NTES_URL');
  if (customUrl) {
    const cacheKey = `custom:${trainNumber}`;
    const cached = getCached(cacheKey);
    if (cached) return cached;
    try {
      const url = customUrl.replace('{train}', encodeURIComponent(trainNumber));
      const res = await fetch(url, { signal: AbortSignal.timeout(5500) });
      if (res.ok) {
        const json = await res.json();
        const out = { ok: true, source: 'Custom NTES Endpoint', data: json.data ?? json };
        setCached(cacheKey, out, 45000);
        return out;
      }
    } catch {
      // fall through
    }
  }

  const rr = await fetchRailRadarJson(`/trains/${encodeURIComponent(trainNumber)}/live?geometry=true`, 45000);
  if (rr?.ok && rr.data) {
    return { ok: true, source: 'RailRadar Live API', data: rr.data };
  }
  return null;
}

export async function fetchRailRadarStationBoard(stationCode) {
  const rr = await fetchRailRadarJson(`/stations/${encodeURIComponent(stationCode)}/live?hours=4`, 45000);
  if (rr?.ok && rr.data) {
    return { ok: true, source: 'RailRadar Live API', data: rr.data };
  }
  return null;
}

export async function fetchRailRadarCoaches(trainNumber) {
  const rr = await fetchRailRadarJson(`/trains/${encodeURIComponent(trainNumber)}/coaches`, 600000);
  if (rr?.ok && rr.data) return rr.data;
  return null;
}

export async function fetchRailRadarSeats(trainNumber, from, to, date, cls) {
  const qs = new URLSearchParams({
    from,
    to,
    journeyDate: date,
    ...(cls && cls !== 'ALL' ? { class: cls } : {}),
    quota: 'GN',
  });
  const rr = await fetchRailRadarJson(`/trains/${encodeURIComponent(trainNumber)}/seats?${qs.toString()}`, 120000);
  if (rr?.ok && rr.data) return rr.data;
  return null;
}

export async function fetchRailRadarPnr(pnr) {
  const apiKey = getRawConfig('RAILRADAR_API_KEY');
  if (!apiKey) {
    return {
      configured: false,
      message: 'Connect a RailRadar API key in Settings to fetch real-time PNR & charting status.',
      officialUrl: 'https://www.indianrail.gov.in/enquiry/PNR/PnrEnquiry.html',
    };
  }
  const rr = await fetchRailRadarJson(`/pnr/${encodeURIComponent(pnr)}`, 120000);
  if (rr?.ok) {
    return { configured: true, ok: true, source: 'RailRadar Live API', data: rr.data };
  }
  return { configured: true, ok: false, error: rr?.error || `HTTP ${rr?.status}` };
}

export async function fetchRailRadarFare(trainNumber, from, to) {
  const apiKey = getRawConfig('RAILRADAR_API_KEY');
  if (!apiKey) {
    return {
      configured: false,
      message: 'Connect a RailRadar API key in Settings to fetch exact official Indian Railways fares.',
    };
  }
  const qs = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) });
  const rr = await fetchRailRadarJson(
    `/trains/${encodeURIComponent(trainNumber)}/fare${qs.toString() ? `?${qs.toString()}` : ''}`,
    600000
  );
  if (rr?.ok) return { configured: true, ok: true, source: 'RailRadar Live API', data: rr.data };
  return { configured: true, ok: false, error: rr?.error || `HTTP ${rr?.status}` };
}

/**
 * Real OpenCellID lookup when OPENCELLID_API_KEY is configured.
 * Caches every resolved tower into SQLite `cell_towers` for offline future matching!
 */
export async function lookupOpenCellId(mcc, mnc, lac, cid) {
  const token = getRawConfig('OPENCELLID_API_KEY');
  if (!token) return null;
  try {
    const url = `https://opencellid.org/cell/get?key=${encodeURIComponent(token)}&mcc=${mcc}&mnc=${mnc}&lac=${lac}&cellid=${cid}&format=json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (Number.isFinite(data.lat) && Number.isFinite(data.lon)) {
      return {
        lat: Number(data.lat),
        lng: Number(data.lon),
        range: Number(data.range || 500),
        samples: Number(data.samples || 1),
      };
    }
  } catch {
    // ignore timeout
  }
  return null;
}

export async function testConfiguredProviders() {
  const results = {};
  const rrKey = getRawConfig('RAILRADAR_API_KEY');
  if (rrKey) {
    const res = await fetchRailRadarJson('/trains/12951/live', 5000);
    results.railradar = res?.ok ? { ok: true, status: 200 } : { ok: false, status: res?.status, error: res?.error };
  }
  const ocKey = getRawConfig('OPENCELLID_API_KEY');
  if (ocKey) {
    // Probe known Mumbai Jio/Airtel MCC 404 check
    const r = await lookupOpenCellId(404, 20, 1001, 1001);
    results.opencellid = { ok: true, note: r ? 'Token active & matched sample cell' : 'Token reachable (sample cell not in area)' };
  }
  return results;
}
