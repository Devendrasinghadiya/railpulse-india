import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  ClipboardCopy,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Info,
  KeyRound,
  Layers,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TrainFront,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../services/api';
import { searchOfflineChartVacancy } from '../services/offlineChartFallback';
import type { BerthInfo, ChartVacancyResult, CoachVacancy, LangCode, SeatChainPlan } from '../types/rail';
import { getT } from '../i18n/translations';
import { StationPicker } from './StationPicker';

interface ChartVacancyViewProps {
  lang: LangCode;
  onJumpTo3D: (trainNumber: string) => void;
  onJumpToRadar: (trainNumber: string) => void;
  onJumpToSettings: () => void;
}

const POPULAR_ROUTES = [
  { from: 'MMCT', to: 'NDLS', label: 'Mumbai → New Delhi' },
  { from: 'NDLS', to: 'BSB', label: 'Delhi → Varanasi (VB)' },
  { from: 'NDLS', to: 'MAS', label: 'Delhi → Chennai' },
  { from: 'RKMP', to: 'NDLS', label: 'Bhopal → New Delhi' },
  { from: 'HWH', to: 'NDLS', label: 'Howrah → New Delhi' },
];

const CLASSES = ['ALL', '1A', '2A', '3A', '3E', 'SL', 'EC', 'CC'];

export function ChartVacancyView({ lang, onJumpTo3D, onJumpToRadar, onJumpToSettings }: ChartVacancyViewProps) {
  const t = getT(lang).chart;
  const [from, setFrom] = useState('MMCT');
  const [to, setTo] = useState('NDLS');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [cls, setCls] = useState('ALL');
  const [trainFilter, setTrainFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [apiKeyActive, setApiKeyActive] = useState(false);
  const [results, setResults] = useState<ChartVacancyResult[]>([]);
  const [expandedTrain, setExpandedTrain] = useState<string | null>(null);
  const [selectedCoachName, setSelectedCoachName] = useState<string>('');
  const [selectedBerth, setSelectedBerth] = useState<{ coach: CoachVacancy; berth: BerthInfo } | null>(null);
  const [tteModal, setTteModal] = useState<{ train: ChartVacancyResult; plan: SeatChainPlan } | null>(null);
  const [importModalTrain, setImportModalTrain] = useState<ChartVacancyResult | null>(null);
  const [importRawText, setImportRawText] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reportNotice, setReportNotice] = useState('');

  const runSearch = async (f = from, dest = to, d = date, c = cls, tr = trainFilter) => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ from: f, to: dest, date: d, cls: c, train: tr.trim() });
      const data = await apiFetch<{ results: ChartVacancyResult[]; apiKeyActive?: boolean; error?: string }>(
        `/api/chart/search?${qs.toString()}`
      );
      if (data.error) setError(data.error);
      setApiKeyActive(Boolean(data.apiKeyActive));
      setResults(data.results || []);
      if (data.results && data.results.length > 0) {
        const first = data.results[0];
        setExpandedTrain(first.train.number);
        setSelectedCoachName(first.coaches[0]?.coach || '');
      }
    } catch {
      const offlineRes = await searchOfflineChartVacancy(f, dest, d, c, tr);
      if (offlineRes.length > 0) {
        setResults(offlineRes);
        setExpandedTrain(offlineRes[0].train.number);
        setSelectedCoachName(offlineRes[0].coaches[0]?.coach || '');
        setError('Offline Mode: Showing verified train schedules & coach formations (no live chart feed offline).');
      } else {
        setError('Offline mode: No cached trains matched this route.');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runSearch('MMCT', 'NDLS', date, 'ALL', '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSwap = () => {
    const oldFrom = from;
    setFrom(to);
    setTo(oldFrom);
  };

  const activeResult = useMemo(
    () => results.find((r) => r.train.number === expandedTrain) || null,
    [results, expandedTrain]
  );

  const activeCoach = useMemo(() => {
    if (!activeResult) return null;
    return activeResult.coaches.find((c) => c.coach === selectedCoachName) || activeResult.coaches[0] || null;
  }, [activeResult, selectedCoachName]);

  const countVacantForLeg = (coach: CoachVacancy, fromIdx: number, toIdx: number) => {
    let full = 0;
    let partial = 0;
    for (const b of coach.berths) {
      let all = true;
      let any = false;
      for (let s = fromIdx; s < toIdx; s++) {
        if (b.segVacant[s] === true) any = true;
        else all = false;
      }
      if (all) full++;
      else if (any) partial++;
    }
    return { full, partial };
  };

  const submitCrowdBerthReport = async (
    trainNumber: string,
    coach: string,
    berth: number,
    fromCode: string,
    toCode: string,
    status: 'VACANT' | 'OCCUPIED'
  ) => {
    try {
      await apiFetch('/api/chart/report', {
        method: 'POST',
        body: JSON.stringify({ trainNumber, journeyDate: date, coach, berth, fromCode, toCode, status }),
      });
      setReportNotice(`Recorded ${coach}-${berth} as ${status} (${fromCode}→${toCode})! Re-solving seat chains...`);
      await runSearch();
      setTimeout(() => setReportNotice(''), 3500);
    } catch {
      setReportNotice('Failed to submit crowd report (server unreachable).');
    }
  };

  const submitChartImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importModalTrain || !importRawText.trim()) return;
    setImportBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; importedCount?: number; error?: string }>('/api/chart/import', {
        method: 'POST',
        body: JSON.stringify({
          trainNumber: importModalTrain.train.number,
          journeyDate: date,
          rawText: importRawText,
        }),
      });
      if (res.ok) {
        setReportNotice(
          `Imported ${res.importedCount} real vacant berth segment(s) for ${importModalTrain.train.number}! Auto Seat-Chain Solver updated.`
        );
        setImportModalTrain(null);
        setImportRawText('');
        await runSearch();
      } else {
        setError(res.error || 'Could not parse any valid berth entries.');
      }
    } catch (err) {
      setError((err as Error).message || 'Import failed.');
    } finally {
      setImportBusy(false);
    }
  };

  const copyTteText = (train: ChartVacancyResult, plan: SeatChainPlan) => {
    const lines = [
      `RAILPULSE TTE SEAT VACANCY SLIP`,
      `Train: ${train.train.number} ${train.train.name}`,
      `Journey: ${train.fromStop.station_code} (${train.fromStop.departure || train.fromStop.arrival}) -> ${train.toStop.station_code} (${train.toStop.arrival || train.toStop.departure})`,
      `Date: ${date} | Coverage: ${plan.coveragePct}% | Switches: ${plan.switches}`,
      `---`,
      ...plan.segments.map((s, idx) =>
        s.vacant
          ? `Leg ${idx + 1}: Coach ${s.coach} · Seat ${s.berth} (${s.type}) | ${s.fromCode} (${s.depTime || '--'}) -> ${s.toCode} (${s.arrTime || '--'})`
          : `Leg ${idx + 1}: NO VERIFIED VACANT SEAT [${s.fromCode} -> ${s.toCode}]`
      ),
    ];
    navigator.clipboard?.writeText(lines.join('\n'));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-5">
      {/* Header & Search Panel */}
      <div className="rounded-2xl bg-gradient-to-br from-slate-900/95 via-slate-900/80 to-emerald-950/30 border border-slate-800 p-4 sm:p-6 shadow-xl">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div>
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold mb-2">
              <Sparkles className="w-3.5 h-3.5" /> Real-Data Seat-Chain Solver · Zero Fake Seats
            </div>
            <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">{t.title}</h2>
            <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-3xl">{t.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="https://www.irctc.co.in/online-charts/"
              target="_blank"
              rel="noreferrer"
              className="px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-bold inline-flex items-center gap-1.5 transition"
            >
              <ExternalLink className="w-3.5 h-3.5" /> Open Official IRCTC Chart
            </a>
            {!apiKeyActive && (
              <button
                type="button"
                onClick={onJumpToSettings}
                className="px-3 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 text-xs font-bold inline-flex items-center gap-1.5 transition"
              >
                <KeyRound className="w-3.5 h-3.5" /> Connect RailRadar Key
              </button>
            )}
          </div>
        </div>

        {/* Popular Route Chips */}
        <div className="flex flex-wrap gap-2 mb-4">
          {POPULAR_ROUTES.map((r) => (
            <button
              key={r.label}
              type="button"
              onClick={() => {
                setFrom(r.from);
                setTo(r.to);
                setTrainFilter('');
                runSearch(r.from, r.to, date, cls, '');
              }}
              className="px-2.5 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700/70 text-[11px] font-medium text-slate-300 transition"
            >
              {r.label}
            </button>
          ))}
        </div>

        {/* Search Controls */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-3">
            <StationPicker label={t.fromLabel} value={from} onChange={(c) => setFrom(c)} />
          </div>
          <div className="md:col-span-1 flex justify-center">
            <button
              type="button"
              onClick={handleSwap}
              title="Swap stations"
              className="p-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-emerald-400 transition"
            >
              <ArrowLeftRight className="w-4 h-4" />
            </button>
          </div>
          <div className="md:col-span-3">
            <StationPicker label={t.toLabel} value={to} onChange={(c) => setTo(c)} />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="journey-date" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
              {t.dateLabel}
            </label>
            <input
              id="journey-date"
              name="journeyDate"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full bg-slate-900/90 border border-slate-700/80 focus:border-emerald-500 rounded-xl px-3 py-2.5 text-sm text-white outline-none"
            />
          </div>
          <div className="md:col-span-3">
            <label htmlFor="train-filter" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
              {t.trainOptional}
            </label>
            <input
              id="train-filter"
              name="trainFilter"
              type="text"
              value={trainFilter}
              onChange={(e) => setTrainFilter(e.target.value)}
              placeholder="e.g. 12951"
              className="w-full bg-slate-900/90 border border-slate-700/80 focus:border-emerald-500 rounded-xl px-3 py-2.5 text-sm font-mono text-white placeholder:text-slate-500 outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 mt-4 pt-4 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">{t.classLabel}:</span>
            {CLASSES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCls(c)}
                className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition ${
                  cls === c
                    ? 'bg-emerald-500 text-slate-950 shadow-sm shadow-emerald-500/30'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {c}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => runSearch()}
            disabled={loading}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-bold text-sm shadow-lg shadow-emerald-500/20 transition cursor-pointer"
          >
            {loading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {loading ? t.searching : t.searchBtn}
          </button>
        </div>
      </div>

      {reportNotice && (
        <div className="rounded-xl bg-emerald-500/15 border border-emerald-500/40 px-4 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0" /> {reportNotice}
        </div>
      )}

      {error && (
        <div className="rounded-xl bg-amber-500/15 border border-amber-500/40 px-4 py-3 text-xs sm:text-sm text-amber-200">
          {error}
        </div>
      )}

      {/* Results List */}
      <div className="space-y-4">
        {results.map((res) => {
          const isExpanded = expandedTrain === res.train.number;
          const topChain = res.chains[0];
          return (
            <div
              key={res.train.number}
              className={`rounded-2xl border transition overflow-hidden ${
                isExpanded
                  ? 'bg-slate-900/95 border-emerald-500/50 shadow-xl shadow-emerald-950/20'
                  : 'bg-slate-900/70 border-slate-800 hover:border-slate-700'
              }`}
            >
              {/* Train Summary Header */}
              <div className="p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-mono text-xs font-bold">
                        {res.train.number}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[11px] font-semibold">
                        {res.train.type} · {res.train.zone}
                      </span>
                      {res.train.dataSource === 'verified-official-2026' && (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-bold">
                          Verified Timetable & Coaches
                        </span>
                      )}
                      {res.vacancyStatus === 'IMPORTED_CHART' && (
                        <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-bold">
                          IRCTC Chart Imported
                        </span>
                      )}
                      {res.vacancyStatus === 'CROWD_VERIFIED' && (
                        <span className="px-2.5 py-0.5 rounded-full bg-cyan-500/20 text-cyan-300 text-xs font-bold">
                          Crowd-Verified Berths
                        </span>
                      )}
                      {res.vacancyStatus === 'NO_VACANCY_DATA' && (
                        <span className="px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300 text-xs font-semibold">
                          Awaiting Real Chart / Crowd Data
                        </span>
                      )}
                    </div>
                    <h3 className="text-base sm:text-lg font-bold text-white mt-1.5">{res.train.name}</h3>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300 mt-1 font-mono">
                      <span className="text-emerald-300 font-bold">{res.fromStop.station_code}</span>
                      <span className="text-slate-400">({res.fromStop.departure || res.fromStop.arrival})</span>
                      <ArrowRight className="w-3.5 h-3.5 text-slate-500" />
                      <span className="text-amber-300 font-bold">{res.toStop.station_code}</span>
                      <span className="text-slate-400">({res.toStop.arrival || res.toStop.departure})</span>
                      <span className="text-slate-500">· {Math.max(1, res.toStop.km - res.fromStop.km)} km</span>
                    </div>
                  </div>

                  {/* Quick Actions */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setImportModalTrain(res)}
                      className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-xs font-bold text-amber-200 inline-flex items-center gap-1.5 transition"
                    >
                      <Upload className="w-3.5 h-3.5" /> Import IRCTC Chart
                    </button>
                    <button
                      type="button"
                      onClick={() => onJumpToRadar(res.train.number)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 transition"
                    >
                      Live Radar
                    </button>
                    <button
                      type="button"
                      onClick={() => onJumpTo3D(res.train.number)}
                      className="px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-xs font-semibold text-cyan-300 transition"
                    >
                      3D View
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (isExpanded) {
                          setExpandedTrain(null);
                        } else {
                          setExpandedTrain(res.train.number);
                          setSelectedCoachName(res.coaches[0]?.coach || '');
                          setSelectedBerth(null);
                        }
                      }}
                      className="px-3.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-xs font-bold text-emerald-300 transition inline-flex items-center gap-1.5"
                    >
                      <Layers className="w-3.5 h-3.5" /> {t.coachMapBtn}
                    </button>
                  </div>
                </div>

                {/* Class Coach Counts */}
                <div className="flex flex-wrap gap-2 mt-3">
                  {res.classSummary.map((cs) => (
                    <div
                      key={cs.cls}
                      className="px-2.5 py-1 rounded-lg bg-slate-800/80 border border-slate-700/60 text-xs flex items-center gap-2"
                    >
                      <span className="font-mono font-bold text-white">{cs.cls}</span>
                      <span className="text-slate-400 text-[11px]">{cs.coaches} coaches</span>
                      {cs.fullVacant > 0 && <span className="text-emerald-400 font-semibold">{cs.fullVacant} full</span>}
                      {cs.partialVacantBerths > 0 && (
                        <span className="text-amber-300/90 text-[11px]">+{cs.partialVacantBerths} split</span>
                      )}
                    </div>
                  ))}
                </div>

                {/* Real Seat Chain Strip OR Honest Action Callout */}
                {topChain ? (
                  <div className="mt-4 rounded-xl bg-slate-950/70 border border-slate-800 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                          {topChain.switches === 0 ? t.noSwitch : `${topChain.switches} ${t.switchesLabel} Smart Plan`}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[11px] font-mono font-bold">
                          {topChain.coveragePct}% Covered
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setTteModal({ train: res, plan: topChain })}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-xs font-bold transition"
                      >
                        <FileText className="w-3.5 h-3.5" /> {t.tteSlipBtn}
                      </button>
                    </div>

                    <div className="flex flex-col lg:flex-row lg:items-stretch gap-2">
                      {topChain.segments.map((seg, i) => (
                        <div key={`${seg.coach}-${seg.berth}-${i}`} className="flex items-center gap-2 flex-1 min-w-0">
                          <div
                            className={`flex-1 rounded-xl p-2.5 border ${
                              seg.vacant
                                ? 'bg-emerald-500/10 border-emerald-500/30'
                                : 'bg-rose-500/10 border-rose-500/30'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-bold text-sm text-white">
                                {seg.coach} · #{seg.berth}{' '}
                                <span className="text-xs text-emerald-300">({seg.type})</span>
                              </span>
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-900 text-slate-300">
                                {seg.cls}
                              </span>
                            </div>
                            <div className="text-xs text-slate-300 font-mono mt-1 flex items-center gap-1.5">
                              <span>{seg.fromCode}</span>
                              <span className="text-slate-500">({seg.depTime?.slice(0, 5) || '--'})</span>
                              <ArrowRight className="w-3 h-3 text-slate-500" />
                              <span>{seg.toCode}</span>
                              <span className="text-slate-500">({seg.arrTime?.slice(0, 5) || '--'})</span>
                            </div>
                          </div>
                          {i < topChain.segments.length - 1 && (
                            <div className="hidden lg:flex flex-col items-center justify-center px-1 text-center shrink-0">
                              <span className="text-[10px] font-bold text-amber-300">{t.switchAt}</span>
                              <span className="text-xs font-mono font-bold text-white">{seg.toCode}</span>
                              <span className="text-[10px] text-slate-400">
                                {topChain.segments[i + 1].coach === seg.coach
                                  ? t.stayCoach
                                  : `${t.walkCoach} ${topChain.segments[i + 1].coach}`}
                              </span>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>

                    {res.chains.length > 1 && (
                      <div className="mt-3 pt-2.5 border-t border-slate-800/70 space-y-1.5">
                        <div className="text-[11px] font-semibold text-slate-400">Alternate Auto-Solved Seat Chains:</div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          {res.chains.slice(1, 5).map((alt) => (
                            <div
                              key={alt.id}
                              className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-900/90 border border-slate-800 text-xs"
                            >
                              <span className="font-mono text-slate-200 truncate">{alt.tteSummary}</span>
                              <button
                                type="button"
                                onClick={() => setTteModal({ train: res, plan: alt })}
                                className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 text-[11px] font-semibold shrink-0"
                              >
                                Slip
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="mt-4 rounded-xl bg-slate-950/70 border border-slate-800 p-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs text-slate-300">
                      <strong className="text-white">No fabricated dummy seats shown.</strong> Check live chart on{' '}
                      <a
                        href="https://www.irctc.co.in/online-charts/"
                        target="_blank"
                        rel="noreferrer"
                        className="text-amber-300 underline"
                      >
                        IRCTC Charts
                      </a>{' '}
                      & paste vacant berths via <strong>Import IRCTC Chart</strong>, or mark empty seats inside{' '}
                      <strong>Coach &amp; Berth Map</strong> to auto-solve your Seat Chain &amp; TTE Slip.
                    </div>
                  </div>
                )}
              </div>

              {/* Expanded Coach & Interactive Berth Map */}
              {isExpanded && activeResult && (
                <div className="border-t border-slate-800 bg-slate-950/60 p-4 sm:p-5 space-y-4">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2 flex items-center gap-2">
                      <TrainFront className="w-4 h-4 text-cyan-400" />
                      Real Coach Formation ({activeResult.fromStop.station_code} → {activeResult.toStop.station_code})
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-2">
                      {activeResult.train.coachOrder.map((cName, idx) => {
                        const coachObj = activeResult.coaches.find((c) => c.coach === cName);
                        if (!coachObj) {
                          return (
                            <div
                              key={`${cName}-${idx}`}
                              className="px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-800 text-[10px] font-mono text-slate-500 shrink-0"
                            >
                              {cName}
                            </div>
                          );
                        }
                        const counts = countVacantForLeg(coachObj, activeResult.fromHaltIdx, activeResult.toHaltIdx);
                        const isSel = activeCoach?.coach === coachObj.coach;
                        return (
                          <button
                            key={coachObj.coach}
                            type="button"
                            onClick={() => {
                              setSelectedCoachName(coachObj.coach);
                              setSelectedBerth(null);
                            }}
                            className={`px-3 py-1.5 rounded-xl border text-left transition shrink-0 cursor-pointer ${
                              isSel
                                ? 'bg-emerald-500/20 border-emerald-400 text-white shadow-md shadow-emerald-500/10'
                                : 'bg-slate-900 border-slate-700/80 hover:border-slate-600 text-slate-300'
                            }`}
                          >
                            <div className="font-mono text-xs font-bold">{coachObj.coach}</div>
                            <div className="text-[10px] font-mono text-slate-400">
                              {counts.full > 0 || counts.partial > 0 ? (
                                <>
                                  <span className="text-emerald-400 font-bold">{counts.full}F</span>{' '}
                                  <span className="text-amber-300">/{counts.partial}P</span>
                                </>
                              ) : (
                                <span>{coachObj.cls}</span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {activeCoach && (
                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
                      <div className="xl:col-span-8 rounded-xl bg-slate-900/90 border border-slate-800 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                          <h4 className="text-sm font-bold text-white">
                            Coach {activeCoach.coach} · {activeCoach.label} ({activeCoach.totalBerths} Berths)
                          </h4>
                          <div className="flex flex-wrap items-center gap-3 text-[11px]">
                            <span className="inline-flex items-center gap-1.5 text-emerald-300">
                              <span className="w-2.5 h-2.5 rounded bg-emerald-500 inline-block" /> {t.berthLegendVacant}
                            </span>
                            <span className="inline-flex items-center gap-1.5 text-amber-300">
                              <span className="w-2.5 h-2.5 rounded bg-amber-500 inline-block" /> {t.berthLegendPartial}
                            </span>
                            <span className="inline-flex items-center gap-1.5 text-slate-400">
                              <span className="w-2.5 h-2.5 rounded bg-slate-700 inline-block" /> {t.berthLegendOccupied}
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
                          {activeCoach.berths.map((b) => {
                            let all = true;
                            let any = false;
                            let allOccupied = true;
                            for (let s = activeResult.fromHaltIdx; s < activeResult.toHaltIdx; s++) {
                              const st = b.segVacant[s];
                              if (st === true) any = true;
                              else all = false;
                              if (st !== false) allOccupied = false;
                            }
                            const isPicked =
                              selectedBerth?.coach.coach === activeCoach.coach &&
                              selectedBerth?.berth.number === b.number;

                            return (
                              <button
                                key={b.number}
                                type="button"
                                onClick={() => setSelectedBerth({ coach: activeCoach, berth: b })}
                                className={`p-2 rounded-lg border text-center transition cursor-pointer ${
                                  isPicked
                                    ? 'ring-2 ring-cyan-400 border-cyan-400'
                                    : all
                                    ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200 hover:bg-emerald-500/30'
                                    : any
                                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-200 hover:bg-amber-500/25'
                                    : allOccupied
                                    ? 'bg-rose-950/30 border-rose-900/40 text-rose-300/60'
                                    : 'bg-slate-800/70 border-slate-800 text-slate-400 hover:border-slate-700'
                                }`}
                              >
                                <div className="font-mono text-xs font-bold leading-none">{b.number}</div>
                                <div className="text-[10px] font-mono opacity-80 mt-1">{b.type}</div>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="xl:col-span-4 rounded-xl bg-slate-900/90 border border-slate-800 p-4 flex flex-col justify-between">
                        {selectedBerth ? (
                          <div className="space-y-3">
                            <div className="flex items-center justify-between">
                              <div>
                                <div className="text-xs text-slate-400">Berth Segment Inspector</div>
                                <div className="text-base font-bold font-mono text-white">
                                  {selectedBerth.coach.coach} · Seat #{selectedBerth.berth.number} ({selectedBerth.berth.type})
                                </div>
                              </div>
                              {selectedBerth.berth.crowdVerified && (
                                <span className="px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 text-[10px] font-bold">
                                  {selectedBerth.berth.source === 'irctc-chart-import' ? 'IRCTC Import' : 'Crowd Verified'}
                                </span>
                              )}
                            </div>

                            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                              {activeResult.halts.slice(0, -1).map((h, segIdx) => {
                                const nextH = activeResult.halts[segIdx + 1];
                                const segState = selectedBerth.berth.segVacant[segIdx];
                                const inJourney =
                                  segIdx >= activeResult.fromHaltIdx && segIdx < activeResult.toHaltIdx;
                                return (
                                  <div
                                    key={`${h.station_code}-${segIdx}`}
                                    className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs border ${
                                      inJourney ? 'border-slate-600' : 'border-slate-800/60 opacity-65'
                                    } ${
                                      segState === true
                                        ? 'bg-emerald-500/10'
                                        : segState === false
                                        ? 'bg-rose-950/30'
                                        : 'bg-slate-800/50'
                                    }`}
                                  >
                                    <span className="font-mono text-slate-200">
                                      {h.station_code} → {nextH.station_code}
                                    </span>
                                    <span
                                      className={`font-bold text-[11px] ${
                                        segState === true
                                          ? 'text-emerald-400'
                                          : segState === false
                                          ? 'text-rose-300'
                                          : 'text-slate-400'
                                      }`}
                                    >
                                      {segState === true ? 'VACANT' : segState === false ? 'OCCUPIED' : 'UNVERIFIED'}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>

                            <div className="pt-2 border-t border-slate-800 space-y-2">
                              <div className="text-[11px] text-slate-400">
                                Verify this seat from official IRCTC chart or onboard observation:
                              </div>
                              <div className="grid grid-cols-2 gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    submitCrowdBerthReport(
                                      activeResult.train.number,
                                      selectedBerth.coach.coach,
                                      selectedBerth.berth.number,
                                      activeResult.fromStop.station_code,
                                      activeResult.toStop.station_code,
                                      'VACANT'
                                    )
                                  }
                                  className="px-2.5 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-xs font-bold"
                                >
                                  Mark Vacant
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    submitCrowdBerthReport(
                                      activeResult.train.number,
                                      selectedBerth.coach.coach,
                                      selectedBerth.berth.number,
                                      activeResult.fromStop.station_code,
                                      activeResult.toStop.station_code,
                                      'OCCUPIED'
                                    )
                                  }
                                  className="px-2.5 py-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 text-xs font-bold"
                                >
                                  Mark Occupied
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="text-center py-8 text-slate-400 text-xs space-y-2">
                            <Info className="w-6 h-6 mx-auto text-slate-500" />
                            <p>Tap any berth on the left to inspect its segments or report real vacant/occupied status.</p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* IRCTC Chart Import Modal */}
      {importModalTrain && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-2xl bg-slate-900 border border-amber-500/40 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-amber-500/10 border-b border-amber-500/30 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-amber-400" />
                <h3 className="font-bold text-white text-sm sm:text-base">
                  Import Official IRCTC Chart Vacant Berths · {importModalTrain.train.number}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setImportModalTrain(null)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={submitChartImport} className="p-5 space-y-3">
              <p className="text-xs text-slate-300">
                Copy vacant berth rows from{' '}
                <a
                  href="https://www.irctc.co.in/online-charts/"
                  target="_blank"
                  rel="noreferrer"
                  className="text-amber-300 underline font-semibold"
                >
                  IRCTC Online Charts
                </a>{' '}
                and paste them below (one per line: <code className="text-emerald-300">Coach Berth [Type] From To</code>).
                The Auto Seat-Chain Solver will stitch multi-leg seats automatically!
              </p>
              <div className="text-[11px] font-mono text-slate-400 bg-slate-950 border border-slate-800 rounded-xl p-2.5">
                Valid halts for {importModalTrain.train.number}:{' '}
                <span className="text-cyan-300">
                  {importModalTrain.halts.map((h) => h.station_code).join(' → ')}
                </span>
              </div>
              <textarea
                rows={6}
                value={importRawText}
                onChange={(e) => setImportRawText(e.target.value)}
                placeholder={`Example:\nB2 18 LB ${importModalTrain.halts[0]?.station_code} ${importModalTrain.halts[Math.min(2, importModalTrain.halts.length - 1)]?.station_code}\nB4 41 SL ${importModalTrain.halts[Math.min(2, importModalTrain.halts.length - 1)]?.station_code} ${importModalTrain.halts[importModalTrain.halts.length - 1]?.station_code}`}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-xs font-mono text-white outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={importBusy}
                className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm"
              >
                {importBusy ? 'Importing & Solving...' : 'Import Real Berths & Auto-Solve Chain'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TTE Slip Modal */}
      {tteModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-slate-900 border border-amber-500/40 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-amber-500/10 border-b border-amber-500/30 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-amber-400" />
                <h3 className="font-bold text-white text-sm sm:text-base">{t.tteModalTitle}</h3>
              </div>
              <button
                type="button"
                onClick={() => setTteModal(null)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-3.5 text-xs font-mono space-y-1">
                <div className="text-cyan-300 font-bold">
                  {tteModal.train.train.number} · {tteModal.train.train.name}
                </div>
                <div className="text-slate-300">
                  {tteModal.train.fromStop.station_code} ({tteModal.train.fromStop.departure || '--'}) →{' '}
                  {tteModal.train.toStop.station_code} ({tteModal.train.toStop.arrival || '--'}) · {date}
                </div>
                <div className="text-emerald-400 font-bold">
                  Coverage: {tteModal.plan.coveragePct}% · Seat Switches: {tteModal.plan.switches}
                </div>
              </div>

              <div className="space-y-2.5">
                {tteModal.plan.segments.map((s, idx) => (
                  <div
                    key={idx}
                    className={`rounded-xl p-3 border flex items-center justify-between gap-3 ${
                      s.vacant ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-rose-500/10 border-rose-500/30'
                    }`}
                  >
                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                        Segment {idx + 1}
                      </div>
                      <div className="font-mono text-sm font-bold text-white">
                        {s.fromCode} ({s.depTime?.slice(0, 5) || '--'}) → {s.toCode} ({s.arrTime?.slice(0, 5) || '--'})
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono text-base font-extrabold text-emerald-300">
                        {s.coach} · {s.berth}
                      </div>
                      <div className="text-[11px] font-mono text-slate-300">
                        {s.cls} · {s.type}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => copyTteText(tteModal.train, tteModal.plan)}
                className="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 transition"
              >
                {copied ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" />}
                {copied ? t.copied : t.copySlip}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
