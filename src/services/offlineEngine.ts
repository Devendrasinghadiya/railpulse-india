import type { CellTowerReading, Station, TrainStop } from '../types/rail';

export interface OfflineTrainCompact {
  no: string;
  nm: string;
  tp: string;
  zn: string;
  fr: string;
  to: string;
  dp: string | null;
  ar: string | null;
  km: number;
  ch: string[];
  st: {
    c: string;
    n: string;
    a: string | null;
    d: string | null;
    am: number | null;
    dm: number | null;
    dy: number;
    h: number;
    la: number | null;
    ln: number | null;
    k: number;
  }[];
}

export interface OfflinePack {
  version: string;
  generatedAt: string;
  stations: { c: string; n: string; la: number; ln: number; z: string | null; s: string | null; al: string }[];
  trains: OfflineTrainCompact[];
  towers: [number, number, number, number, string, number, number][]; // [mcc, mnc, lac, cid, stationCode, lat, lng]
}

const DB_NAME = 'railpulse_offline_v1';
const STORE_NAME = 'packs';
const PACK_KEY = 'india_pack';
const QUEUE_KEY = 'railpulse_telemetry_queue';

let memoryPack: OfflinePack | null = null;

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getCachedOfflinePack(): Promise<OfflinePack | null> {
  if (memoryPack) return memoryPack;
  try {
    const idb = await openIdb();
    const val = await new Promise<OfflinePack | undefined>((resolve, reject) => {
      const tx = idb.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(PACK_KEY);
      req.onsuccess = () => resolve(req.result as OfflinePack | undefined);
      req.onerror = () => reject(req.error);
    });
    if (val) {
      memoryPack = val;
      return val;
    }
  } catch {
    // IndexedDB unavailable
  }
  return null;
}

export async function downloadAndCacheOfflinePack(baseUrl = ''): Promise<OfflinePack> {
  const url = `${baseUrl}/offline-pack.json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch offline pack (${res.status})`);
  const pack = (await res.json()) as OfflinePack;
  memoryPack = pack;
  try {
    const idb = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(pack, PACK_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Keep in memoryPack if IndexedDB quota blocks
  }
  return pack;
}

export async function ensureOfflinePack(baseUrl = ''): Promise<OfflinePack | null> {
  const cached = await getCachedOfflinePack();
  if (cached) return cached;
  try {
    return await downloadAndCacheOfflinePack(baseUrl);
  } catch {
    return null;
  }
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function matchOfflinePosition(
  pack: OfflinePack,
  trainNo: string,
  lat: number | null,
  lng: number | null,
  towers: CellTowerReading[]
): {
  method: 'GPS' | 'CELL_TOWER' | 'TIMETABLE_ESTIMATE';
  matchedLat: number | null;
  matchedLng: number | null;
  nearestStation: Station | null;
  nearestDistKm: number | null;
  currentStop: TrainStop | null;
  nextHalt: TrainStop | null;
  kmRemainingToNextHalt: number | null;
  matchedTower: [number, number, number, number, string, number, number] | null;
} {
  let matchedLat = lat;
  let matchedLng = lng;
  let method: 'GPS' | 'CELL_TOWER' | 'TIMETABLE_ESTIMATE' = 'TIMETABLE_ESTIMATE';
  let matchedTower: [number, number, number, number, string, number, number] | null = null;

  if (matchedLat !== null && matchedLng !== null) {
    method = 'GPS';
  } else if (towers.length > 0) {
    for (const t of towers) {
      const hit = pack.towers.find((pt) => pt[0] === t.mcc && pt[1] === t.mnc && pt[2] === t.lac && pt[3] === t.cid);
      if (hit) {
        matchedTower = hit;
        matchedLat = hit[5];
        matchedLng = hit[6];
        method = 'CELL_TOWER';
        break;
      }
    }
    // Partial LAC fallback if exact CID isn't cached yet
    if (!matchedTower) {
      const lacHit = pack.towers.find((pt) => towers.some((t) => t.mcc === pt[0] && t.mnc === pt[1] && t.lac === pt[2]));
      if (lacHit) {
        matchedTower = lacHit;
        matchedLat = lacHit[5];
        matchedLng = lacHit[6];
        method = 'CELL_TOWER';
      }
    }
  }

  const tr = pack.trains.find((t) => t.no === trainNo);
  let nearestStation: Station | null = null;
  let nearestDistKm: number | null = null;
  let currentStop: TrainStop | null = null;
  let nextHalt: TrainStop | null = null;
  let kmRemainingToNextHalt: number | null = null;

  if (matchedLat !== null && matchedLng !== null) {
    // Search stations near matched coordinates
    let bestD = Infinity;
    for (const s of pack.stations) {
      const d = haversineKm(matchedLat, matchedLng, s.la, s.ln);
      if (d < bestD) {
        bestD = d;
        nearestStation = { code: s.c, name: s.n, lat: s.la, lng: s.ln, zone: s.z, state: s.s, aliases: s.al };
      }
    }
    nearestDistKm = Number.isFinite(bestD) ? Number(bestD.toFixed(1)) : null;

    if (tr && tr.st.length > 0) {
      let bestStopIdx = 0;
      let bestStopDist = Infinity;
      tr.st.forEach((st, idx) => {
        if (st.la !== null && st.ln !== null) {
          const d = haversineKm(matchedLat!, matchedLng!, st.la, st.ln);
          if (d < bestStopDist) {
            bestStopDist = d;
            bestStopIdx = idx;
          }
        }
      });
      const cs = tr.st[bestStopIdx];
      currentStop = {
        seq: bestStopIdx,
        station_code: cs.c,
        station_name: cs.n,
        arrival: cs.a,
        departure: cs.d,
        arr_min: cs.am,
        dep_min: cs.dm,
        day: cs.dy,
        is_halt: cs.h,
        lat: cs.la,
        lng: cs.ln,
        km: cs.k,
      };
      const nh = tr.st.find((st, idx) => idx > bestStopIdx && st.h === 1) || tr.st[tr.st.length - 1];
      const nhIdx = tr.st.indexOf(nh);
      nextHalt = {
        seq: nhIdx,
        station_code: nh.c,
        station_name: nh.n,
        arrival: nh.a,
        departure: nh.d,
        arr_min: nh.am,
        dep_min: nh.dm,
        day: nh.dy,
        is_halt: nh.h,
        lat: nh.la,
        lng: nh.ln,
        km: nh.k,
      };
      if (nh.la !== null && nh.ln !== null) {
        kmRemainingToNextHalt = Number(haversineKm(matchedLat, matchedLng, nh.la, nh.ln).toFixed(1));
      } else {
        kmRemainingToNextHalt = Math.max(0, nh.k - cs.k);
      }
    }
  }

  return {
    method,
    matchedLat,
    matchedLng,
    nearestStation,
    nearestDistKm,
    currentStop,
    nextHalt,
    kmRemainingToNextHalt,
    matchedTower,
  };
}

export interface QueuedPing {
  trainNumber: string;
  deviceId: string;
  lat: number | null;
  lng: number | null;
  speedKmh: number | null;
  delayMin?: number | null;
  mcc?: number;
  mnc?: number;
  lac?: number;
  cid?: number;
  radio?: string;
  signalDbm?: number;
  note?: string;
  queuedAt: number;
}

export function getQueuedPings(): QueuedPing[] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
  } catch {
    return [];
  }
}

export function enqueueOfflinePing(ping: QueuedPing) {
  const list = getQueuedPings();
  list.push(ping);
  localStorage.setItem(QUEUE_KEY, JSON.stringify(list.slice(-50)));
}

export function clearQueuedPings() {
  localStorage.removeItem(QUEUE_KEY);
}
