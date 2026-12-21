import type { ChartVacancyResult, CoachVacancy, TrainStop } from '../types/rail';
import { ensureOfflinePack } from './offlineEngine';

const ALIAS_MAP: Record<string, string[]> = {
  MMCT: ['MMCT', 'BCT', 'BDTS', 'DDR', 'CSTM', 'CSMT', 'LTT'],
  BCT: ['BCT', 'MMCT', 'BDTS', 'DDR', 'CSTM', 'CSMT', 'LTT'],
  NDLS: ['NDLS', 'NZM', 'DLI', 'ANVT', 'DEE'],
  HWH: ['HWH', 'SDAH', 'KOAA', 'SHM'],
  MAS: ['MAS', 'MGR', 'MS', 'TBM'],
  SBC: ['SBC', 'KSR', 'YPR', 'SMVB'],
  BPL: ['BPL', 'HBJ', 'RKMP'],
  HBJ: ['HBJ', 'RKMP', 'BPL'],
  RKMP: ['RKMP', 'HBJ', 'BPL'],
  ALD: ['ALD', 'PRYJ'],
  PRYJ: ['PRYJ', 'ALD'],
  MGS: ['MGS', 'DDU'],
  DDU: ['DDU', 'MGS'],
  JHS: ['JHS', 'VGLJ'],
  VGLJ: ['VGLJ', 'JHS'],
};

function expand(code: string): string[] {
  const u = code.trim().toUpperCase();
  return ALIAS_MAP[u] || [u];
}

function coachMeta(code: string) {
  const c = code.toUpperCase();
  if (['LOCO', 'EOG', 'SLR', 'PC'].includes(c) || c.startsWith('GEN')) return null;
  if (c.startsWith('H')) return { cls: '1A', label: 'First AC', totalBerths: 24, layout: '1A' };
  if (c.startsWith('A')) return { cls: '2A', label: 'AC 2 Tier', totalBerths: 48, layout: '2A' };
  if (c.startsWith('B') || c.startsWith('G')) return { cls: '3A', label: 'AC 3 Tier', totalBerths: 72, layout: '3A' };
  if (c.startsWith('M')) return { cls: '3E', label: 'AC 3 Economy', totalBerths: 80, layout: '3E' };
  if (c.startsWith('E')) return { cls: 'EC', label: 'Exec Chair Car', totalBerths: 52, layout: 'EC' };
  if (c.startsWith('C')) return { cls: 'CC', label: 'AC Chair Car', totalBerths: 78, layout: 'CC' };
  return { cls: 'SL', label: 'Sleeper', totalBerths: 72, layout: 'SL' };
}

function berthType(layout: string, n: number): string {
  if (layout === '1A') return n % 2 === 1 ? 'LB' : 'UB';
  if (layout === '2A') return ['LB', 'UB', 'LB', 'UB', 'SL', 'SU'][(n - 1) % 6];
  if (layout === 'EC') return ['W', 'A', 'A', 'W'][(n - 1) % 4];
  if (layout === 'CC') return ['W', 'M', 'A', 'A', 'W'][(n - 1) % 5];
  return ['LB', 'MB', 'UB', 'LB', 'MB', 'UB', 'SL', 'SU'][(n - 1) % 8];
}

/**
 * Offline train schedule & coach layout fallback (ZERO synthetic/fake vacant berths).
 */
export async function searchOfflineChartVacancy(
  from: string,
  to: string,
  _date: string,
  _cls: string,
  trainFilter: string
): Promise<ChartVacancyResult[]> {
  const pack = await ensureOfflinePack();
  if (!pack) return [];

  const fCodes = expand(from);
  const tCodes = expand(to);
  const out: ChartVacancyResult[] = [];

  for (const tr of pack.trains) {
    if (trainFilter && tr.no !== trainFilter.trim()) continue;
    const halts: TrainStop[] = tr.st
      .filter((s) => s.h === 1)
      .map((s, idx) => ({
        seq: idx,
        station_code: s.c,
        station_name: s.n,
        arrival: s.a,
        departure: s.d,
        arr_min: s.am,
        dep_min: s.dm,
        day: s.dy,
        is_halt: 1,
        lat: s.la,
        lng: s.ln,
        km: s.k,
      }));
    if (halts.length < 2) continue;

    let fromIdx = 0;
    let toIdx = halts.length - 1;
    if (!trainFilter) {
      fromIdx = halts.findIndex((h) => fCodes.includes(h.station_code));
      if (fromIdx < 0) continue;
      toIdx = halts.findIndex((h, i) => i > fromIdx && tCodes.includes(h.station_code));
      if (toIdx <= fromIdx) continue;
    }

    const segCount = halts.length - 1;
    const coaches: CoachVacancy[] = [];
    const summaryMap = new Map<string, { cls: string; label: string; fullVacant: number; partialVacantBerths: number; coaches: number }>();

    for (const cCode of tr.ch) {
      const meta = coachMeta(cCode);
      if (!meta) continue;
      const berths = [];
      for (let b = 1; b <= meta.totalBerths; b++) {
        berths.push({
          number: b,
          type: berthType(meta.layout, b),
          segVacant: new Array<boolean | null>(segCount).fill(null),
        });
      }
      const prev = summaryMap.get(meta.cls) || {
        cls: meta.cls,
        label: meta.label,
        fullVacant: 0,
        partialVacantBerths: 0,
        coaches: 0,
      };
      prev.coaches += 1;
      summaryMap.set(meta.cls, prev);
      coaches.push({ coach: cCode, cls: meta.cls, label: meta.label, layout: meta.layout, totalBerths: meta.totalBerths, berths });
    }

    out.push({
      train: {
        number: tr.no,
        name: tr.nm,
        type: tr.tp,
        zone: tr.zn,
        from_code: tr.fr,
        to_code: tr.to,
        departure: tr.dp,
        arrival: tr.ar,
        distance: tr.km,
        coachOrder: tr.ch,
      },
      fromStop: halts[fromIdx],
      toStop: halts[toIdx],
      halts,
      fromHaltIdx: fromIdx,
      toHaltIdx: toIdx,
      vacancyStatus: 'NO_VACANCY_DATA',
      directSeats: [],
      directCount: 0,
      chains: [],
      classSummary: Array.from(summaryMap.values()),
      coaches,
    });
    if (out.length >= 10) break;
  }
  return out;
}
