import { useEffect, useState } from 'react';
import { Check, Database, Download, ExternalLink, FlaskConical, KeyRound, Languages, Server, Shield } from 'lucide-react';
import { apiFetch, getServerBaseUrl, setServerBaseUrl } from '../services/api';
import { downloadAndCacheOfflinePack, getCachedOfflinePack } from '../services/offlineEngine';
import { getT } from '../i18n/translations';
import type { LangCode } from '../types/rail';

interface SettingsViewProps {
  lang: LangCode;
  setLang: (l: LangCode) => void;
}

export function SettingsView({ lang, setLang }: SettingsViewProps) {
  const t = getT(lang).settings;
  const [serverUrl, setServerUrl] = useState(() => getServerBaseUrl());
  const [health, setHealth] = useState<{
    stations: number;
    trains: number;
    verifiedTrains?: number;
    towers: number;
    recentPings: number;
    railRadarConfigured?: boolean;
  } | null>(null);
  const [railRadarKey, setRailRadarKey] = useState('');
  const [openCellIdKey, setOpenCellIdKey] = useState('');
  const [customNtesUrl, setCustomNtesUrl] = useState('');
  const [configuredKeys, setConfiguredKeys] = useState<Record<string, string>>({});
  const [testResults, setTestResults] = useState<Record<string, unknown> | null>(null);
  const [offlineStatus, setOfflineStatus] = useState('Checking...');
  const [savedNotice, setSavedNotice] = useState('');

  useEffect(() => {
    apiFetch<{ stats: NonNullable<typeof health> }>('/api/health')
      .then((res) => setHealth(res.stats))
      .catch(() => setHealth(null));

    apiFetch<{ providers: Record<string, string> }>('/api/settings/providers')
      .then((res) => setConfiguredKeys(res.providers || {}))
      .catch(() => {});

    getCachedOfflinePack().then((p) => {
      if (p) setOfflineStatus(`Cached v${p.version} (${p.stations.length} stations, ${p.trains.length} trains, ${p.towers.length} real towers)`);
      else setOfflineStatus('Not cached locally yet');
    });
  }, []);

  const saveServer = () => {
    setServerBaseUrl(serverUrl);
    setSavedNotice('Backend Server URL saved! Testing connection...');
    apiFetch<{ stats: NonNullable<typeof health> }>('/api/health')
      .then((res) => {
        setHealth(res.stats);
        setSavedNotice('Connected successfully to RailPulse server!');
      })
      .catch(() => setSavedNotice('Saved URL, but could not reach server yet.'));
  };

  const saveProviders = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ providers: Record<string, string> }>('/api/settings/providers', {
        method: 'POST',
        body: JSON.stringify({
          ...(railRadarKey ? { RAILRADAR_API_KEY: railRadarKey } : {}),
          ...(openCellIdKey ? { OPENCELLID_API_KEY: openCellIdKey } : {}),
          ...(customNtesUrl ? { CUSTOM_NTES_URL: customNtesUrl } : {}),
        }),
      });
      setConfiguredKeys(res.providers || {});
      setRailRadarKey('');
      setOpenCellIdKey('');
      setCustomNtesUrl('');
      setSavedNotice('Real API Keys saved! Running live connectivity test...');
      const test = await apiFetch<{ results: Record<string, unknown> }>('/api/settings/providers/test', { method: 'POST' });
      setTestResults(test.results || {});
    } catch {
      setSavedNotice('Unable to save provider settings (server offline).');
    }
  };

  const runApiTests = async () => {
    try {
      const test = await apiFetch<{ results: Record<string, unknown> }>('/api/settings/providers/test', { method: 'POST' });
      setTestResults(test.results || {});
    } catch {
      setSavedNotice('Server offline.');
    }
  };

  const refreshOffline = async () => {
    setOfflineStatus('Downloading offline pack...');
    try {
      const p = await downloadAndCacheOfflinePack(getServerBaseUrl());
      setOfflineStatus(`Cached v${p.version} (${p.stations.length} stations, ${p.trains.length} trains, ${p.towers.length} real towers)`);
    } catch (err) {
      setOfflineStatus(`Download failed: ${(err as Error).message}`);
    }
  };

  return (
    <div className="space-y-4 max-w-4xl">
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5">
        <h2 className="text-lg sm:text-xl font-bold text-white flex items-center gap-2">
          <Shield className="w-5 h-5 text-emerald-400" /> {t.title}
        </h2>
        <p className="text-xs text-slate-400 mt-1">
          Configure real API tokens (RailRadar API + OpenCellID), Android APK server URL, offline cache, and bilingual UI.
        </p>
      </div>

      {savedNotice && (
        <div className="rounded-xl bg-emerald-500/15 border border-emerald-500/40 px-4 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
          <Check className="w-4 h-4" /> {savedNotice}
        </div>
      )}

      {/* Language Toggle */}
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Languages className="w-5 h-5 text-cyan-400" />
          <div>
            <div className="text-sm font-bold text-white">App Language / भाषा</div>
            <div className="text-xs text-slate-400">Switch between English and Hindi interface</div>
          </div>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setLang('en')}
            className={`px-4 py-2 rounded-xl text-xs font-bold ${
              lang === 'en' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'
            }`}
          >
            English
          </button>
          <button
            type="button"
            onClick={() => setLang('hi')}
            className={`px-4 py-2 rounded-xl text-xs font-bold ${
              lang === 'hi' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'
            }`}
          >
            हिन्दी (Hindi)
          </button>
        </div>
      </div>

      {/* Live API Keys (RailRadar + OpenCellID + Custom NTES) */}
      <form onSubmit={saveProviders} className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <KeyRound className="w-4 h-4 text-emerald-400" /> Real Live Data API Keys (Zero Dummy Data)
          </div>
          <div className="flex gap-2 text-xs">
            <a
              href="https://railradar.in"
              target="_blank"
              rel="noreferrer"
              className="text-cyan-300 underline inline-flex items-center gap-1"
            >
              Get Free RailRadar Key <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href="https://opencellid.org"
              target="_blank"
              rel="noreferrer"
              className="text-amber-300 underline inline-flex items-center gap-1"
            >
              Get Free OpenCellID Token <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
        <p className="text-xs text-slate-400">
          RailRadar provides a free developer tier (`rg_...`, 500 req/mo) for real-time live delays, platforms, PNR, seat availability, and station boards. OpenCellID resolves real GSM/LTE/5G Cell Tower IDs across India (MCC 404/405).
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="rr-key" className="block text-[11px] text-slate-400 mb-1">
              RailRadar API Key {configuredKeys.RAILRADAR_API_KEY && `(${configuredKeys.RAILRADAR_API_KEY})`}
            </label>
            <input
              id="rr-key"
              type="password"
              value={railRadarKey}
              onChange={(e) => setRailRadarKey(e.target.value)}
              placeholder="rg_..."
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
          </div>
          <div>
            <label htmlFor="oc-key" className="block text-[11px] text-slate-400 mb-1">
              OpenCellID Token {configuredKeys.OPENCELLID_API_KEY && `(${configuredKeys.OPENCELLID_API_KEY})`}
            </label>
            <input
              id="oc-key"
              type="password"
              value={openCellIdKey}
              onChange={(e) => setOpenCellIdKey(e.target.value)}
              placeholder="pk...."
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
          </div>
          <div>
            <label htmlFor="ntes-url" className="block text-[11px] text-slate-400 mb-1">
              Custom NTES Live URL {configuredKeys.CUSTOM_NTES_URL && '(Configured)'}
            </label>
            <input
              id="ntes-url"
              type="text"
              value={customNtesUrl}
              onChange={(e) => setCustomNtesUrl(e.target.value)}
              placeholder="https://.../trains/{train}"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs"
          >
            Save &amp; Verify API Keys
          </button>
          <button
            type="button"
            onClick={runApiTests}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-300 font-bold text-xs inline-flex items-center gap-1.5"
          >
            <FlaskConical className="w-3.5 h-3.5" /> Test Configured Keys
          </button>
        </div>

        {testResults && (
          <pre className="rounded-xl bg-slate-950 border border-slate-800 p-3 text-[11px] font-mono text-cyan-200 overflow-x-auto">
            {JSON.stringify(testResults, null, 2)}
          </pre>
        )}
      </form>

      {/* Server Connection */}
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Server className="w-4 h-4 text-cyan-400" /> Backend Server URL (for Android APK Sync)
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="http://192.168.1.x:3001 (leave blank on Web)"
            className="flex-1 min-w-[220px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
          />
          <button
            type="button"
            onClick={saveServer}
            className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs"
          >
            Save &amp; Test
          </button>
        </div>
        {health && (
          <div className="text-[11px] font-mono text-emerald-300">
            Connected: {health.stations} stations · {health.trains} trains ({health.verifiedTrains} verified 2026 flagship) · {health.towers} real cell towers · RailRadar Key: {health.railRadarConfigured ? 'Active' : 'Not set'}
          </div>
        )}
      </div>

      {/* Offline Pack Cache */}
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Database className="w-5 h-5 text-amber-400" />
          <div>
            <div className="text-sm font-bold text-white">Offline Inside-Train India Pack</div>
            <div className="text-xs font-mono text-slate-400">{offlineStatus}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={refreshOffline}
          className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5"
        >
          <Download className="w-4 h-4" /> Refresh Offline Cache
        </button>
      </div>
    </div>
  );
}
