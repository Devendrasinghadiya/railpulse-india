import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  Gauge,
  Navigation,
  Play,
  Radio,
  Satellite,
  Share2,
  Signal,
  Smartphone,
  Square,
  WifiOff,
} from 'lucide-react';
import { apiFetch } from '../services/api';
import {
  captureTelemetrySnapshot,
  fireDestinationAlarm,
  isNativeAndroid,
  requestRadarPermissions,
} from '../services/nativeCellRadar';
import {
  clearQueuedPings,
  enqueueOfflinePing,
  ensureOfflinePack,
  getQueuedPings,
  haversineKm,
  matchOfflinePosition,
  type OfflinePack,
  type OfflineTrainCompact,
} from '../services/offlineEngine';
import { getT } from '../i18n/translations';
import type { LangCode, NativeTelemetrySnapshot } from '../types/rail';

interface InsideTrainViewProps {
  lang: LangCode;
  initialTrain?: string;
}

export function InsideTrainView({ lang, initialTrain = '12951' }: InsideTrainViewProps) {
  const t = getT(lang).inside;
  const [pack, setPack] = useState<OfflinePack | null>(null);
  const [selectedTrainNo, setSelectedTrainNo] = useState(initialTrain);
  const [shareCrowdData, setShareCrowdData] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [autoTracking, setAutoTracking] = useState(false);
  const [telemetry, setTelemetry] = useState<NativeTelemetrySnapshot | null>(null);
  const [queuedCount, setQueuedCount] = useState(() => getQueuedPings().length);
  const [syncNotice, setSyncNotice] = useState('');

  // Wake-up alarm state
  const [alarmTargetCode, setAlarmTargetCode] = useState('');
  const [alarmRadiusKm, setAlarmRadiusKm] = useState(12);
  const [alarmArmed, setAlarmArmed] = useState(false);
  const [alarmTriggered, setAlarmTriggered] = useState(false);
  const watchRef = useRef<number | null>(null);

  useEffect(() => {
    if (initialTrain) setSelectedTrainNo(initialTrain);
  }, [initialTrain]);

  useEffect(() => {
    ensureOfflinePack().then((loaded) => {
      if (loaded) setPack(loaded);
    });
  }, []);

  const currentTrain: OfflineTrainCompact | null = useMemo(() => {
    if (!pack) return null;
    return pack.trains.find((tr) => tr.no === selectedTrainNo) || pack.trains[0] || null;
  }, [pack, selectedTrainNo]);

  useEffect(() => {
    if (currentTrain && currentTrain.st.length > 1) {
      const halts = currentTrain.st.filter((s) => s.h === 1);
      setAlarmTargetCode(halts[halts.length - 1]?.c || currentTrain.to);
    }
  }, [currentTrain]);

  const matchInfo = useMemo(() => {
    if (!pack || !currentTrain) return null;
    return matchOfflinePosition(
      pack,
      currentTrain.no,
      telemetry?.lat ?? null,
      telemetry?.lng ?? null,
      telemetry?.towers ?? []
    );
  }, [pack, currentTrain, telemetry]);

  useEffect(() => {
    if (!alarmArmed || alarmTriggered || !pack || !alarmTargetCode || !matchInfo) return;
    if (matchInfo.matchedLat === null || matchInfo.matchedLng === null) return;
    const targetSt = pack.stations.find((s) => s.c === alarmTargetCode);
    if (!targetSt) return;
    const dist = haversineKm(matchInfo.matchedLat, matchInfo.matchedLng, targetSt.la, targetSt.ln);
    if (dist <= alarmRadiusKm) {
      setAlarmTriggered(true);
      setAlarmArmed(false);
      fireDestinationAlarm(
        `Approaching ${targetSt.n} (${targetSt.c})`,
        `Your train ${currentTrain?.no || ''} is ${dist.toFixed(1)} km away. Prepare to detrain!`
      );
    }
  }, [alarmArmed, alarmTriggered, pack, alarmTargetCode, alarmRadiusKm, matchInfo, currentTrain]);

  const flushOfflineQueue = async () => {
    const q = getQueuedPings();
    if (q.length === 0) return;
    try {
      for (const item of q) {
        await apiFetch('/api/telemetry/ping', {
          method: 'POST',
          body: JSON.stringify(item),
        });
      }
      clearQueuedPings();
      setQueuedCount(0);
      setSyncNotice(`Synced ${q.length} offline telemetry ping(s) to live crowd radar!`);
      setTimeout(() => setSyncNotice(''), 3500);
    } catch {
      setSyncNotice('Still offline — pings remain safely queued.');
    }
  };

  const pushOrQueuePing = async (snap: NativeTelemetrySnapshot) => {
    if (!shareCrowdData || !currentTrain) return;
    if (snap.lat === null && snap.towers.length === 0) return;
    const primaryTower = snap.towers[0];
    const ping = {
      trainNumber: currentTrain.no,
      deviceId: isNativeAndroid() ? 'android-apk-user' : 'web-traveler',
      lat: snap.lat,
      lng: snap.lng,
      speedKmh: snap.speedKmh,
      mcc: primaryTower?.mcc,
      mnc: primaryTower?.mnc,
      lac: primaryTower?.lac,
      cid: primaryTower?.cid,
      radio: primaryTower?.radio,
      signalDbm: primaryTower?.dbm,
      note: snap.cellSupported ? 'Real Cell+GPS Telemetry' : 'Real GPS Telemetry',
      queuedAt: Date.now(),
    };

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      enqueueOfflinePing(ping);
      setQueuedCount(getQueuedPings().length);
      setSyncNotice('Offline mode: real sensor ping saved locally for upload when data returns.');
      return;
    }

    try {
      const res = await apiFetch<{ learnedTower?: boolean; matchedStation?: { code: string } }>(
        '/api/telemetry/ping',
        { method: 'POST', body: JSON.stringify(ping) }
      );
      setSyncNotice(
        res.learnedTower
          ? `Live GPS + Cell Tower near ${res.matchedStation?.code || 'track'} shared & learned for all users!`
          : res.matchedStation
          ? `Live position near ${res.matchedStation.code} shared with fellow ${currentTrain.no} passengers!`
          : `Telemetry ping recorded.`
      );
      setTimeout(() => setSyncNotice(''), 4000);
    } catch {
      enqueueOfflinePing(ping);
      setQueuedCount(getQueuedPings().length);
      setSyncNotice('Server unreachable — sensor ping queued locally.');
    }
  };

  const handleScanNow = async () => {
    setScanning(true);
    try {
      await requestRadarPermissions();
      const snap = await captureTelemetrySnapshot();
      setTelemetry(snap);
      if (snap.gpsAvailable || snap.towers.length > 0) {
        await pushOrQueuePing(snap);
      } else {
        setSyncNotice(
          isNativeAndroid()
            ? 'No GPS lock or CellInfo yet. Move near a window and ensure Location permission is enabled.'
            : 'Browser location permission denied or unavailable. Allow Location access in your browser to track live GPS!'
        );
      }
    } finally {
      setScanning(false);
    }
  };

  const syncRealTowersFromServer = async () => {
    try {
      const res = await apiFetch<{ towers: [number, number, number, number, string, number, number][] }>('/api/towers/export');
      if (pack && Array.isArray(res.towers)) {
        setPack({ ...pack, towers: res.towers });
        setSyncNotice(`Synced ${res.towers.length} real cell-tower signatures from server into local memory!`);
      }
    } catch {
      setSyncNotice('Unable to reach server to download tower database.');
    }
  };

  // Real continuous hardware/GPS auto-tracking loop
  useEffect(() => {
    if (!autoTracking) {
      if (watchRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchRef.current);
        watchRef.current = null;
      }
      return;
    }

    let timer: ReturnType<typeof setInterval> | null = null;
    if (isNativeAndroid()) {
      handleScanNow();
      timer = setInterval(handleScanNow, 15000);
    } else if (typeof navigator !== 'undefined' && navigator.geolocation) {
      watchRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          const snap: NativeTelemetrySnapshot = {
            platform: 'web',
            gpsAvailable: true,
            lat: Number(pos.coords.latitude.toFixed(5)),
            lng: Number(pos.coords.longitude.toFixed(5)),
            speedKmh:
              pos.coords.speed !== null && Number.isFinite(pos.coords.speed)
                ? Math.round(pos.coords.speed * 3.6)
                : null,
            accuracyM: Math.round(pos.coords.accuracy),
            altitudeM: pos.coords.altitude ? Math.round(pos.coords.altitude) : null,
            cellSupported: false,
            towers: [],
            timestamp: Date.now(),
            permissionState: 'granted',
          };
          setTelemetry(snap);
          pushOrQueuePing(snap);
        },
        () => {
          setSyncNotice('Browser GPS unavailable. Allow Location access to auto-track.');
          setAutoTracking(false);
        },
        { enableHighAccuracy: true, maximumAge: 5000 }
      );
    }

    return () => {
      if (timer) clearInterval(timer);
      if (watchRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchRef.current);
        watchRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoTracking, selectedTrainNo]);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-gradient-to-br from-slate-900 via-slate-900 to-cyan-950/30 border border-slate-800 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-xs font-bold mb-2">
              <Smartphone className="w-3.5 h-3.5" />
              {isNativeAndroid() ? 'Android Real Cell-Tower + GPS Engine' : 'Real GPS + Offline India Timetable'}
            </div>
            <h2 className="text-xl font-bold text-white">{t.title}</h2>
            <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-3xl">{t.subtitle}</p>
          </div>

          <div className="flex items-center gap-2 rounded-xl bg-slate-950/80 border border-slate-800 px-3 py-2 text-xs">
            <CheckCircle2 className={`w-4 h-4 ${pack ? 'text-emerald-400' : 'text-amber-400'}`} />
            <div>
              <div className="font-bold text-white">{t.offlineReady}</div>
              <div className="text-[11px] font-mono text-slate-400">
                {pack ? `${pack.stations.length} stns · ${pack.trains.length} trains · ${pack.towers.length} real towers` : 'Loading...'}
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 mt-4 pt-4 border-t border-slate-800/80 items-center">
          <div className="md:col-span-5">
            <label htmlFor="inside-train-select" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
              {t.selectTrain}
            </label>
            <select
              id="inside-train-select"
              value={selectedTrainNo}
              onChange={(e) => setSelectedTrainNo(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm font-mono font-bold text-white outline-none"
            >
              {(pack?.trains || []).slice(0, 80).map((tr) => (
                <option key={tr.no} value={tr.no}>
                  {tr.no} · {tr.nm} ({tr.fr}→{tr.to})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-7 flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2.5 cursor-pointer bg-slate-950/80 border border-slate-800 rounded-xl px-3.5 py-2.5">
              <input
                type="checkbox"
                checked={shareCrowdData}
                onChange={(e) => setShareCrowdData(e.target.checked)}
                className="w-4 h-4 accent-emerald-500"
              />
              <div>
                <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                  <Share2 className="w-3.5 h-3.5" /> {t.shareDataToggle}
                </div>
                <div className="text-[10px] text-slate-400">
                  Shares real GPS &amp; hardware cell towers when mobile data is ON
                </div>
              </div>
            </label>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleScanNow}
                disabled={scanning}
                className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 transition"
              >
                <Satellite className="w-4 h-4" /> {scanning ? 'Reading Sensors...' : t.scanNow}
              </button>
              <button
                type="button"
                onClick={() => setAutoTracking((v) => !v)}
                className={`px-3.5 py-2.5 rounded-xl font-bold text-xs inline-flex items-center gap-1.5 border transition ${
                  autoTracking
                    ? 'bg-rose-500/20 border-rose-500/50 text-rose-200'
                    : 'bg-cyan-500/20 hover:bg-cyan-500/30 border-cyan-500/40 text-cyan-200'
                }`}
              >
                {autoTracking ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {autoTracking ? 'Stop Auto-Track' : t.simCellBtn}
              </button>
            </div>
          </div>
        </div>
      </div>

      {syncNotice && (
        <div className="rounded-xl bg-cyan-500/15 border border-cyan-500/30 px-4 py-2.5 text-xs text-cyan-200 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <Radio className="w-4 h-4 shrink-0" /> {syncNotice}
          </span>
          {queuedCount > 0 && (
            <button
              type="button"
              onClick={flushOfflineQueue}
              className="px-2.5 py-1 rounded bg-cyan-500 text-slate-950 font-bold text-[11px]"
            >
              {t.flushNow} ({queuedCount})
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Navigation className="w-3.5 h-3.5 text-emerald-400" /> {t.currentStation}
              </div>
              <div className="text-xl font-mono font-extrabold text-emerald-300 mt-1">
                {matchInfo?.currentStop?.station_code || matchInfo?.nearestStation?.code || '--'}
              </div>
              <div className="text-xs text-slate-300 truncate">
                {matchInfo?.currentStop?.station_name || matchInfo?.nearestStation?.name || 'Awaiting GPS / Cell Lock'}
              </div>
              <div className="text-[10px] font-mono text-slate-500 mt-1">
                Lock: {telemetry?.gpsAvailable ? 'Real GPS' : telemetry?.towers.length ? 'Real Cell Tower' : 'Standby'}
              </div>
            </div>

            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {t.nextHalt}
              </div>
              <div className="text-xl font-mono font-extrabold text-amber-300 mt-1">
                {matchInfo?.nextHalt?.station_code || '--'}
              </div>
              <div className="text-xs text-slate-300 truncate">
                {matchInfo?.nextHalt?.station_name || '--'}
              </div>
              <div className="text-[10px] font-mono text-slate-400 mt-1">
                {matchInfo?.kmRemainingToNextHalt !== null && matchInfo?.kmRemainingToNextHalt !== undefined
                  ? `${matchInfo.kmRemainingToNextHalt} km away`
                  : '--'}
              </div>
            </div>

            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Gauge className="w-3.5 h-3.5 text-cyan-400" /> {t.liveSpeed}
              </div>
              <div className="text-2xl font-mono font-extrabold text-cyan-300 mt-1">
                {telemetry?.speedKmh !== null && telemetry?.speedKmh !== undefined ? telemetry.speedKmh : '--'}{' '}
                <span className="text-xs font-normal">km/h</span>
              </div>
              <div className="text-[11px] font-mono text-slate-400 mt-1">
                {telemetry?.gpsAvailable
                  ? `GPS ±${telemetry.accuracyM ?? '?'}m`
                  : telemetry?.towers.length
                  ? 'Cell-Tower Match'
                  : 'No Sensor Lock'}
              </div>
            </div>
          </div>

          {currentTrain && (
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold text-white">
                  Offline Route Progress · {currentTrain.no} {currentTrain.nm}
                </h3>
                <span className="text-[11px] font-mono text-slate-400">{currentTrain.km} km</span>
              </div>
              <div className="max-h-80 overflow-y-auto space-y-1.5 pr-1">
                {currentTrain.st.map((st, idx) => {
                  const isCurrent = matchInfo?.currentStop?.seq === idx;
                  const isPassed = matchInfo?.currentStop ? idx < matchInfo.currentStop.seq : false;
                  return (
                    <div
                      key={`${st.c}-${idx}`}
                      className={`flex items-center justify-between px-3 py-2 rounded-xl border text-xs ${
                        isCurrent
                          ? 'bg-emerald-500/20 border-emerald-400 text-white'
                          : isPassed
                          ? 'bg-slate-950/40 border-slate-800/50 text-slate-500'
                          : 'bg-slate-950/80 border-slate-800 text-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                            isCurrent
                              ? 'bg-emerald-400 ring-4 ring-emerald-500/30'
                              : st.h === 1
                              ? 'bg-cyan-400'
                              : 'bg-slate-600'
                          }`}
                        />
                        <span className="font-mono font-bold w-12 shrink-0">{st.c}</span>
                        <span className="truncate">{st.n}</span>
                        {st.h === 0 && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">Pass</span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] shrink-0 text-right">
                        <span className="text-slate-300">{(st.a || st.d || '--').slice(0, 5)}</span>
                        <span className="text-slate-500 ml-2">{st.k} km</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Signal className="w-4 h-4 text-cyan-400" /> {t.cellTowersTitle}
              </h3>
              <button
                type="button"
                onClick={syncRealTowersFromServer}
                className="text-[11px] font-bold text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1"
              >
                <CloudDownload className="w-3.5 h-3.5" /> Sync Real Towers
              </button>
            </div>

            {telemetry && telemetry.towers.length > 0 ? (
              <div className="space-y-2">
                {telemetry.towers.map((tw, i) => (
                  <div
                    key={`${tw.cid}-${i}`}
                    className="rounded-xl bg-slate-950/80 border border-slate-800 p-3 text-xs font-mono flex items-center justify-between gap-2"
                  >
                    <div>
                      <div className="text-white font-bold">
                        {tw.radio} · MCC {tw.mcc} / MNC {tw.mnc}
                      </div>
                      <div className="text-slate-400 text-[11px]">
                        LAC/TAC: {tw.lac} · CID/NCI: {tw.cid}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-emerald-300 font-bold">{tw.dbm} dBm</div>
                      {tw.registered && <div className="text-[10px] text-cyan-300">Serving</div>}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3.5 text-xs text-slate-400">
                {isNativeAndroid()
                  ? 'Tap "Scan Real GPS & Cell Tower" and allow Location + Phone State permissions to read live hardware Cell IDs from your SIM modem.'
                  : 'Web browsers cannot read cellular radio hardware IDs for security. Use real GPS above on Web, or install RailPulse-India-debug.apk on your Android phone for real offline Cell-Tower triangulation!'}
              </div>
            )}
          </div>

          <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              {alarmArmed ? <BellRing className="w-4 h-4 text-amber-400 animate-bounce" /> : <Bell className="w-4 h-4 text-amber-400" />}
              {t.alarmTitle}
            </h3>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="alarm-station" className="block text-[10px] text-slate-400 uppercase mb-1">
                  Target Station
                </label>
                <select
                  id="alarm-station"
                  value={alarmTargetCode}
                  onChange={(e) => {
                    setAlarmTargetCode(e.target.value);
                    setAlarmTriggered(false);
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-xs font-mono text-white"
                >
                  {(currentTrain?.st.filter((s) => s.h === 1) || []).map((s) => (
                    <option key={s.c} value={s.c}>
                      {s.c} · {s.n}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="alarm-radius" className="block text-[10px] text-slate-400 uppercase mb-1">
                  Wake Before
                </label>
                <select
                  id="alarm-radius"
                  value={alarmRadiusKm}
                  onChange={(e) => setAlarmRadiusKm(Number(e.target.value))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-xs font-mono text-white"
                >
                  <option value={5}>5 km before</option>
                  <option value={12}>12 km before</option>
                  <option value={25}>25 km before</option>
                </select>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setAlarmTriggered(false);
                setAlarmArmed((v) => !v);
              }}
              className={`w-full py-2.5 rounded-xl font-bold text-xs transition ${
                alarmArmed
                  ? 'bg-amber-500 text-slate-950'
                  : 'bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30'
              }`}
            >
              {alarmArmed ? `${t.alarmArmed} (${alarmTargetCode})` : t.setAlarm}
            </button>

            {alarmTriggered && (
              <div className="rounded-xl bg-amber-500/20 border border-amber-400 p-3 text-xs text-amber-200 font-bold">
                ALARM RINGING: Approaching {alarmTargetCode}! Check luggage and proceed to coach door.
              </div>
            )}
          </div>

          <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <WifiOff className="w-4 h-4 text-slate-400" />
              <div>
                <div className="text-xs font-bold text-white">{t.queuedPings}</div>
                <div className="text-[11px] font-mono text-slate-400">{queuedCount} pending offline ping(s)</div>
              </div>
            </div>
            <button
              type="button"
              onClick={flushOfflineQueue}
              disabled={queuedCount === 0}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-bold text-cyan-300 inline-flex items-center gap-1.5"
            >
              <CloudUpload className="w-3.5 h-3.5" /> Sync
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
