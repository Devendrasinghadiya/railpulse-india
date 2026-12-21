import { useEffect, useRef, useState } from 'react';
import { MapPin, Search } from 'lucide-react';
import { apiFetch } from '../services/api';
import { getCachedOfflinePack } from '../services/offlineEngine';
import type { Station } from '../types/rail';

interface StationPickerProps {
  label: string;
  value: string;
  onChange: (code: string, name?: string) => void;
  placeholder?: string;
}

const POPULAR_STATIONS: Station[] = [
  { code: 'NDLS', name: 'NEW DELHI', lat: 28.642, lng: 77.22, zone: 'NR' },
  { code: 'MMCT', name: 'MUMBAI CENTRAL (BCT)', lat: 18.969, lng: 72.819, zone: 'WR' },
  { code: 'CSTM', name: 'MUMBAI CSMT', lat: 18.94, lng: 72.835, zone: 'CR' },
  { code: 'BPL', name: 'BHOPAL JN', lat: 23.267, lng: 77.413, zone: 'WCR' },
  { code: 'KOTA', name: 'KOTA JN', lat: 25.223, lng: 75.88, zone: 'WCR' },
  { code: 'CNB', name: 'KANPUR CENTRAL', lat: 26.454, lng: 80.351, zone: 'NCR' },
  { code: 'BSB', name: 'VARANASI JN', lat: 25.327, lng: 82.986, zone: 'NR' },
  { code: 'HWH', name: 'HOWRAH JN', lat: 22.583, lng: 88.342, zone: 'ER' },
  { code: 'MAS', name: 'CHENNAI CENTRAL', lat: 13.082, lng: 80.275, zone: 'SR' },
  { code: 'SBC', name: 'BENGALURU CITY (KSR)', lat: 12.978, lng: 77.571, zone: 'SWR' },
  { code: 'ADI', name: 'AHMEDABAD JN', lat: 23.026, lng: 72.601, zone: 'WR' },
  { code: 'PNBE', name: 'PATNA JN', lat: 25.603, lng: 85.137, zone: 'ECR' },
];

export function StationPicker({ label, value, onChange, placeholder }: StationPickerProps) {
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Station[]>(POPULAR_STATIONS);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery(value);
  }, [value]);

  useEffect(() => {
    const handleOut = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOut);
    return () => document.removeEventListener('mousedown', handleOut);
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const trimmed = query.trim();
    if (!trimmed) {
      setItems(POPULAR_STATIONS);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch<{ stations: Station[] }>(
          `/api/stations/search?q=${encodeURIComponent(trimmed)}&limit=12`
        );
        if (active && res.stations.length > 0) {
          setItems(res.stations);
          return;
        }
      } catch {
        // Offline fallback below
      }
      const pack = await getCachedOfflinePack();
      if (active && pack) {
        const u = trimmed.toUpperCase();
        const matches = pack.stations
          .filter((s) => s.c.includes(u) || s.n.toUpperCase().includes(u) || s.al.includes(u))
          .slice(0, 12)
          .map((s) => ({ code: s.c, name: s.n, lat: s.la, lng: s.ln, zone: s.z }));
        setItems(matches);
      }
    }, 150);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, open]);

  const inputId = `station-picker-${label.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase()}`;
  return (
    <div ref={wrapRef} className="relative">
      <label htmlFor={inputId} className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
        {label}
      </label>
      <div className="relative flex items-center">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
        <input
          id={inputId}
          name={inputId}
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            const v = e.target.value.toUpperCase();
            setQuery(v);
            onChange(v);
            setOpen(true);
          }}
          placeholder={placeholder || 'Code or City (NDLS, BPL)'}
          className="w-full bg-slate-900/90 border border-slate-700/80 focus:border-emerald-500 rounded-xl pl-9 pr-3 py-2.5 text-sm font-mono font-semibold text-white placeholder:text-slate-500 outline-none transition"
        />
      </div>

      {open && items.length > 0 && (
        <div className="absolute z-40 mt-1.5 w-full max-h-64 overflow-y-auto rounded-xl bg-slate-900 border border-slate-700 shadow-2xl divide-y divide-slate-800/70">
          {items.map((st) => (
            <button
              key={st.code}
              type="button"
              onClick={() => {
                setQuery(st.code);
                onChange(st.code, st.name);
                setOpen(false);
              }}
              className="w-full text-left px-3 py-2.5 hover:bg-slate-800/80 flex items-center justify-between gap-2 transition"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-xs font-bold shrink-0">
                  {st.code}
                </span>
                <span className="text-xs text-slate-200 truncate">{st.name}</span>
              </div>
              {st.zone && (
                <span className="text-[10px] font-mono text-slate-500 flex items-center gap-1 shrink-0">
                  <MapPin className="w-3 h-3" /> {st.zone}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
