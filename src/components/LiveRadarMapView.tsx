import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  Box,
  Clock,
  Compass,
  KeyRound,
  Navigation,
  Radio,
  RefreshCw,
  Search,
  Train,
} from 'lucide-react';
import { apiFetch, getWsUrl } from '../services/api';
import { getT } from '../i18n/translations';
import type { LangCode, LiveTrainSnapshot, Station, StationBoardRow, TrainSummary } from '../types/rail';
import { StationPicker } from './StationPicker';

interface LiveRadarMapViewProps {
  lang: LangCode;
  initialTrain?: string;
  onJumpTo3D: (trainNumber: string) => void;
  onJumpToInside: (trainNumber: string) => void;
  onJumpToSettings: () => void;
}

export function LiveRadarMapView({
  lang,
  initialTrain = '12951',
  onJumpTo3D,
  onJumpToInside,
  onJumpToSettings,
}: LiveRadarMapViewProps) {
  const t = getT(lang).radar;
  const [subTab, setSubTab] = useState<'map' | 'board'>('map');
  const [fleet, setFleet] = useState<LiveTrainSnapshot[]>([]);
  const [railRadarConfigured, setRailRadarConfigured] = useState(false);
  const [selectedTrainNo, setSelectedTrainNo] = useState(initialTrain);
  const [selectedDetail, setSelectedDetail] = useState<LiveTrainSnapshot | null>(null);
  const [crossings, setCrossings] = useState<LiveTrainSnapshot[]>([]);
  const [trainQuery, setTrainQuery] = useState('');
  const [trainMatches, setTrainMatches] = useState<TrainSummary[]>([]);
  const [wsConnected, setWsConnected] = useState(false);

  // Station Board state
  const [boardStationCode, setBoardStationCode] = useState('NDLS');
  const [boardStationInfo, setBoardStationInfo] = useState<Station | null>(null);
  const [boardRows, setBoardRows] = useState<StationBoardRow[]>([]);
  const [boardSource, setBoardSource] = useState('Scheduled Timetable');
  const [boardIsLive, setBoardIsLive] = useState(false);
  const [boardLoading, setBoardLoading] = useState(false);

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (initialTrain) setSelectedTrainNo(initialTrain);
  }, [initialTrain]);

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const loadRadar = () =>
      apiFetch<{ trains: LiveTrainSnapshot[]; railRadarConfigured?: boolean }>('/api/radar/live?limit=55')
        .then((res) => {
          if (!active) return;
          if (res.trains) setFleet(res.trains);
          setRailRadarConfigured(Boolean(res.railRadarConfigured));
        })
        .catch(() => {});

    loadRadar();

    apiFetch<{ stats?: { wsSupported?: boolean } }>('/api/health')
      .then((h) => {
        if (!active) return;
        const canWs = Boolean(h?.stats?.wsSupported);
        if (canWs) {
          try {
            ws = new WebSocket(getWsUrl());
            ws.onopen = () => active && setWsConnected(true);
            ws.onclose = () => active && setWsConnected(false);
            ws.onmessage = (ev) => {
              try {
                const msg = JSON.parse(ev.data);
                if (msg.type === 'RADAR_PULSE' && Array.isArray(msg.trains)) {
                  setFleet(msg.trains);
                } else if (msg.type === 'TRAIN_TELEMETRY' && msg.snapshot) {
                  setFleet((prev) => {
                    const idx = prev.findIndex((p) => p.number === msg.snapshot.number);
                    if (idx < 0) return [msg.snapshot, ...prev];
                    const copy = prev.slice();
                    copy[idx] = msg.snapshot;
                    return copy;
                  });
                }
              } catch {
                // ignore
              }
            };
          } catch {
            // fallback below
          }
        } else {
          // Serverless HTTP live polling mode (Vercel)
          pollTimer = setInterval(loadRadar, 12000);
        }
      })
      .catch(() => {
        pollTimer = setInterval(loadRadar, 12000);
      });

    return () => {
      active = false;
      if (pollTimer) clearInterval(pollTimer);
      if (ws) {
        if (ws.readyState === WebSocket.CONNECTING) {
          const sock = ws;
          sock.addEventListener('open', () => sock.close(), { once: true });
        } else if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!selectedTrainNo) return;
    let active = true;
    apiFetch<{ live: LiveTrainSnapshot; crossings: LiveTrainSnapshot[] }>(`/api/trains/${selectedTrainNo}`)
      .then((res) => {
        if (!active) return;
        setSelectedDetail(res.live);
        setCrossings(res.crossings || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [selectedTrainNo]);

  useEffect(() => {
    if (subTab !== 'map' || !mapContainerRef.current) return;
    if (mapRef.current) {
      mapRef.current.invalidateSize();
      return;
    }

    const map = L.map(mapContainerRef.current, {
      center: [22.9, 79.0],
      zoom: 5,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      maxZoom: 18,
    }).addTo(map);

    routeLayerRef.current = L.layerGroup().addTo(map);
    markersLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
      routeLayerRef.current = null;
    };
  }, [subTab]);

  useEffect(() => {
    const layer = markersLayerRef.current;
    if (!layer || subTab !== 'map') return;
    layer.clearLayers();

    for (const tr of fleet) {
      const isSelected = tr.number === selectedTrainNo;
      const color = tr.isLive
        ? tr.delayMin !== null && tr.delayMin > 15
          ? '#ef4444'
          : '#06b6d4'
        : tr.type === 'VB'
        ? '#38bdf8'
        : tr.type === 'Raj' || tr.type === 'Shtb'
        ? '#f59e0b'
        : '#64748b';

      const icon = L.divIcon({
        className: 'custom-train-dot',
        html: `<div style="position:relative;display:flex;align-items:center;justify-content:center;">
          ${
            isSelected
              ? `<span style="position:absolute;width:26px;height:26px;border-radius:9999px;border:2px solid ${color};opacity:0.65;"></span>`
              : ''
          }
          <div style="width:${isSelected ? 14 : 10}px;height:${isSelected ? 14 : 10}px;border-radius:9999px;background:${color};border:2px solid #070b14;box-shadow:0 0 10px ${color};"></div>
        </div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });

      const marker = L.marker([tr.lat, tr.lng], { icon });
      const label = tr.isLive
        ? `${tr.number} · LIVE ${tr.speedKmh ?? '--'} km/h (${tr.delayMin === 0 ? 'RT' : `+${tr.delayMin}m`})`
        : `${tr.number} · Scheduled (${tr.currentStation} → ${tr.nextHalt})`;
      marker.bindTooltip(label, { direction: 'top' });
      marker.on('click', () => setSelectedTrainNo(tr.number));
      marker.addTo(layer);
    }
  }, [fleet, selectedTrainNo, subTab]);

  useEffect(() => {
    const rLayer = routeLayerRef.current;
    const map = mapRef.current;
    if (!rLayer || !map || subTab !== 'map' || !selectedDetail) return;
    rLayer.clearLayers();

    if (selectedDetail.routeCoords && selectedDetail.routeCoords.length > 1) {
      L.polyline(selectedDetail.routeCoords, {
        color: '#06b6d4',
        weight: 3.5,
        opacity: 0.78,
        dashArray: '6, 4',
      }).addTo(rLayer);
    }

    if (selectedDetail.stops) {
      for (const st of selectedDetail.stops) {
        if (st.is_halt !== 1 || st.lat === null || st.lng === null) continue;
        L.circleMarker([st.lat, st.lng], {
          radius: 4.5,
          color: '#f8fafc',
          fillColor: '#10b981',
          fillOpacity: 1,
          weight: 1.5,
        })
          .bindTooltip(`${st.station_code} · ${st.station_name}`, { direction: 'top' })
          .addTo(rLayer);
      }
    }

    map.panTo([selectedDetail.lat, selectedDetail.lng], { animate: true });
  }, [selectedDetail, subTab]);

  useEffect(() => {
    if (!trainQuery.trim()) {
      setTrainMatches([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch<{ trains: TrainSummary[] }>(
          `/api/trains/search?q=${encodeURIComponent(trainQuery.trim())}&limit=8`
        );
        setTrainMatches(res.trains || []);
      } catch {
        setTrainMatches([]);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [trainQuery]);

  const loadStationBoard = async (code = boardStationCode) => {
    setBoardLoading(true);
    try {
      const res = await apiFetch<{
        station: Station | null;
        arrivals: StationBoardRow[];
        source: string;
        isLive: boolean;
      }>(`/api/stations/${encodeURIComponent(code)}/board?limit=25`);
      setBoardStationInfo(res.station);
      setBoardRows(res.arrivals || []);
      setBoardSource(res.source || 'Scheduled Timetable');
      setBoardIsLive(Boolean(res.isLive));
    } catch {
      setBoardRows([]);
    } finally {
      setBoardLoading(false);
    }
  };

  useEffect(() => {
    if (subTab === 'board') {
      loadStationBoard(boardStationCode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab]);

  const liveSelected = useMemo(
    () => selectedDetail || fleet.find((f) => f.number === selectedTrainNo) || null,
    [fleet, selectedTrainNo, selectedDetail]
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slate-900/90 border border-slate-800 p-4">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-white flex items-center gap-2">
            <Radio className={`w-5 h-5 ${wsConnected ? 'text-emerald-400 animate-pulse' : 'text-amber-400'}`} />
            {t.title}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {wsConnected ? 'WebSocket Relay Active' : 'HTTP Snapshot Mode'} ·{' '}
            {railRadarConfigured ? 'RailRadar Live API Connected' : 'Timetable + Crowd GPS Mesh (No Fake Delays)'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!railRadarConfigured && (
            <button
              type="button"
              onClick={onJumpToSettings}
              className="px-3 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 text-xs font-bold inline-flex items-center gap-1.5"
            >
              <KeyRound className="w-3.5 h-3.5" /> Add Free RailRadar Key
            </button>
          )}
          <div className="flex items-center gap-2 bg-slate-950 p-1 rounded-xl border border-slate-800">
            <button
              type="button"
              onClick={() => setSubTab('map')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                subTab === 'map' ? 'bg-cyan-500 text-slate-950' : 'text-slate-300 hover:text-white'
              }`}
            >
              {t.liveTrainsTab}
            </button>
            <button
              type="button"
              onClick={() => setSubTab('board')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                subTab === 'board' ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:text-white'
              }`}
            >
              {t.stationBoardTab}
            </button>
          </div>
        </div>
      </div>

      {subTab === 'map' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-8 space-y-3">
            <div className="relative">
              <div className="relative flex items-center">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5" />
                <input
                  id="radar-train-search"
                  name="radarTrainSearch"
                  type="text"
                  value={trainQuery}
                  onChange={(e) => setTrainQuery(e.target.value)}
                  placeholder={t.searchTrainPlaceholder}
                  className="w-full bg-slate-900 border border-slate-800 focus:border-cyan-500 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-slate-500 outline-none"
                />
              </div>
              {trainMatches.length > 0 && (
                <div className="absolute z-50 mt-1 w-full rounded-xl bg-slate-900 border border-slate-700 shadow-2xl divide-y divide-slate-800 max-h-60 overflow-y-auto">
                  {trainMatches.map((tm) => (
                    <button
                      key={tm.number}
                      type="button"
                      onClick={() => {
                        setSelectedTrainNo(tm.number);
                        setTrainQuery('');
                        setTrainMatches([]);
                      }}
                      className="w-full px-3.5 py-2.5 text-left hover:bg-slate-800 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 font-mono text-xs font-bold">
                          {tm.number}
                        </span>
                        <span className="text-xs text-slate-200 truncate">{tm.name}</span>
                      </div>
                      <span className="text-[11px] font-mono text-slate-400 shrink-0">
                        {tm.from_code}→{tm.to_code}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-2xl overflow-hidden border border-slate-800 relative h-[430px] sm:h-[520px] bg-slate-950">
              <div ref={mapContainerRef} className="w-full h-full z-10" />
              <div className="absolute bottom-3 left-3 z-20 rounded-xl bg-slate-950/90 border border-slate-800 px-3 py-1.5 text-[11px] flex flex-wrap gap-3 backdrop-blur">
                <span className="flex items-center gap-1.5 text-cyan-300">
                  <span className="w-2.5 h-2.5 rounded-full bg-cyan-400" /> Live GPS / API
                </span>
                <span className="flex items-center gap-1.5 text-amber-300">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-400" /> Raj / Shtb (Scheduled)
                </span>
                <span className="flex items-center gap-1.5 text-slate-300">
                  <span className="w-2.5 h-2.5 rounded-full bg-slate-500" /> SF / Exp (Scheduled)
                </span>
              </div>
            </div>
          </div>

          <div className="lg:col-span-4 space-y-4">
            {liveSelected && (
              <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 font-mono text-xs font-bold">
                        {liveSelected.number}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                          !liveSelected.isLive
                            ? 'bg-slate-800 text-slate-300'
                            : liveSelected.delayMin === 0
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : (liveSelected.delayMin ?? 0) <= 15
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {!liveSelected.isLive
                          ? 'Timetable Ref'
                          : liveSelected.delayMin === 0
                          ? 'Right Time'
                          : liveSelected.delayMin !== null
                          ? `+${liveSelected.delayMin}m Late`
                          : 'Live GPS'}
                      </span>
                    </div>
                    <h3 className="text-base font-bold text-white mt-1">{liveSelected.name}</h3>
                    <div className="text-[11px] font-mono text-slate-400">
                      Source: {liveSelected.source}
                      {liveSelected.loco ? ` · Loco: ${liveSelected.loco}` : ''}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5 text-center">
                    <div className="text-[10px] text-slate-400 uppercase">Speed</div>
                    <div className="text-sm font-mono font-bold text-cyan-300">
                      {liveSelected.speedKmh !== null ? `${liveSelected.speedKmh} km/h` : 'Scheduled'}
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5 text-center">
                    <div className="text-[10px] text-slate-400 uppercase">Section / At</div>
                    <div className="text-sm font-mono font-bold text-emerald-300">
                      {liveSelected.currentStation}
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5 text-center">
                    <div className="text-[10px] text-slate-400 uppercase">Next Halt</div>
                    <div className="text-sm font-mono font-bold text-amber-300">
                      {liveSelected.nextHalt}{' '}
                      {liveSelected.expectedPlatform ? `(PF-${liveSelected.expectedPlatform})` : ''}
                    </div>
                  </div>
                </div>

                <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3 text-xs text-slate-300 flex items-start gap-2">
                  <AlertTriangle className={`w-4 h-4 shrink-0 mt-0.5 ${liveSelected.isLive ? 'text-emerald-400' : 'text-amber-400'}`} />
                  <span>{liveSelected.plainEnglishAlert}</span>
                </div>

                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                    {t.coachPosTitle}
                  </div>
                  <div className="flex items-center gap-1 overflow-x-auto pb-1">
                    {liveSelected.coaches.map((c, idx) => (
                      <span
                        key={`${c}-${idx}`}
                        className={`px-2 py-1 rounded text-[10px] font-mono font-bold shrink-0 ${
                          c === 'LOCO'
                            ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                            : 'bg-slate-800 text-slate-200 border border-slate-700'
                        }`}
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onJumpTo3D(liveSelected.number)}
                    className="py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 transition"
                  >
                    <Box className="w-4 h-4" /> Open in 3D View
                  </button>
                  <button
                    type="button"
                    onClick={() => onJumpToInside(liveSelected.number)}
                    className="py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 font-bold text-xs flex items-center justify-center gap-1.5 transition"
                  >
                    <Navigation className="w-4 h-4" /> I&apos;m Inside Train
                  </button>
                </div>
              </div>
            )}

            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-2.5">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                <Compass className="w-4 h-4 text-cyan-400" /> {t.crossingTitle}
              </div>
              {crossings.length === 0 ? (
                <div className="text-xs text-slate-500">No tracked trains within 180 km right now.</div>
              ) : (
                <div className="space-y-2">
                  {crossings.map((ct) => (
                    <button
                      key={ct.number}
                      type="button"
                      onClick={() => setSelectedTrainNo(ct.number)}
                      className="w-full text-left px-3 py-2 rounded-xl bg-slate-950/70 hover:bg-slate-800/80 border border-slate-800 flex items-center justify-between gap-2 transition"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white truncate">
                          <span className="font-mono text-cyan-300 mr-1.5">{ct.number}</span>
                          {ct.name}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">
                          Near {ct.currentStation} · {ct.isLive ? `${ct.speedKmh} km/h` : 'Scheduled'}
                        </div>
                      </div>
                      <span className="text-xs font-mono font-bold text-amber-300 shrink-0">{ct.distanceKm} km</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-5">
              <StationPicker
                label="Station Code / Name"
                value={boardStationCode}
                onChange={(c) => setBoardStationCode(c)}
                placeholder={t.stationBoardPlaceholder}
              />
            </div>
            <div className="sm:col-span-3">
              <button
                type="button"
                onClick={() => loadStationBoard(boardStationCode)}
                disabled={boardLoading}
                className="w-full py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 transition"
              >
                {boardLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Clock className="w-4 h-4" />}
                {t.loadBoard}
              </button>
            </div>
            {boardStationInfo && (
              <div className="sm:col-span-4 text-right text-xs text-slate-400 font-mono">
                <div className="text-sm font-bold text-white">{boardStationInfo.name}</div>
                <div>
                  {boardStationInfo.code} · {boardSource}
                </div>
              </div>
            )}
          </div>

          {!boardIsLive && (
            <div className="rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-xs text-slate-300 flex flex-wrap items-center justify-between gap-2">
              <span>Showing verified scheduled timetable arrivals/departures (live delay &amp; platform require a RailRadar API key).</span>
              <button type="button" onClick={onJumpToSettings} className="text-cyan-300 font-bold underline">
                Configure in Settings
              </button>
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-950 text-slate-400 uppercase font-mono text-[11px]">
                  <th className="py-3 px-3">Train</th>
                  <th className="py-3 px-3">Route</th>
                  <th className="py-3 px-3">Sch Arr/Dep</th>
                  <th className="py-3 px-3">Exp Time</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3">PF</th>
                  <th className="py-3 px-3">Track</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {boardRows.map((row, idx) => (
                  <tr key={`${row.trainNumber}-${idx}`} className="hover:bg-slate-800/40">
                    <td className="py-2.5 px-3">
                      <div className="font-mono font-bold text-cyan-300">{row.trainNumber}</div>
                      <div className="text-slate-200 font-medium">{row.trainName}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-300">
                      {row.origin} → {row.destination}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-300">
                      {row.scheduledArr || '--'} / {row.scheduledDep || '--'}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-white">{row.expectedTime}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-2 py-0.5 rounded font-bold ${
                          !row.isLive
                            ? 'bg-slate-800 text-slate-300'
                            : row.delayMin === 0
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {!row.isLive
                          ? 'Scheduled'
                          : row.delayMin === 0
                          ? 'On Time'
                          : row.delayMin !== null
                          ? `+${row.delayMin}m`
                          : row.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-amber-300">
                      {row.platform ? `PF-${row.platform}` : '--'}
                    </td>
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedTrainNo(row.trainNumber);
                          setSubTab('map');
                        }}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 font-semibold inline-flex items-center gap-1"
                      >
                        <Train className="w-3 h-3" /> Radar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
