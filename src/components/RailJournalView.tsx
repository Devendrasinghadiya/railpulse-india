import { useEffect, useState } from 'react';
import { BookOpen, Calculator, ExternalLink, KeyRound, MessageSquare, Plus, Send, Train } from 'lucide-react';
import { apiFetch, getWsUrl } from '../services/api';
import { getT } from '../i18n/translations';
import type { LangCode, RailfanMessage } from '../types/rail';

interface JournalEntry {
  id: string;
  date: string;
  trainNo: string;
  from: string;
  to: string;
  loco: string;
  km: number;
  note: string;
}

const JOURNAL_KEY = 'railpulse_personal_journal';

export function RailJournalView({ lang, onJumpToSettings }: { lang: LangCode; onJumpToSettings: () => void }) {
  const t = getT(lang).journal;
  const [tab, setTab] = useState<'chat' | 'trips' | 'fare'>('chat');

  const [messages, setMessages] = useState<RailfanMessage[]>([]);
  const [author, setAuthor] = useState('RailYatri');
  const [trainRef, setTrainRef] = useState('');
  const [locoRef, setLocoRef] = useState('');
  const [text, setText] = useState('');

  const [trips, setTrips] = useState<JournalEntry[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(JOURNAL_KEY) || '[]');
    } catch {
      return [];
    }
  });
  const [tripForm, setTripForm] = useState({ trainNo: '12951', from: 'MMCT', to: 'NDLS', loco: '', km: '1384', note: '' });

  // Live PNR & Official Fare State
  const [pnrInput, setPnrInput] = useState('');
  const [pnrResult, setPnrResult] = useState<Record<string, unknown> | null>(null);
  const [pnrLoading, setPnrLoading] = useState(false);

  const [fareTrainNo, setFareTrainNo] = useState('12951');
  const [fareFrom, setFareFrom] = useState('MMCT');
  const [fareTo, setFareTo] = useState('NDLS');
  const [fareResult, setFareResult] = useState<Record<string, unknown> | null>(null);
  const [fareLoading, setFareLoading] = useState(false);

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const loadMsgs = () =>
      apiFetch<{ messages: RailfanMessage[] }>('/api/community/messages?room=global')
        .then((res) => active && setMessages(res.messages || []))
        .catch(() => {});

    loadMsgs();

    apiFetch<{ stats?: { wsSupported?: boolean } }>('/api/health')
      .then((h) => {
        if (!active) return;
        if (h?.stats?.wsSupported) {
          try {
            ws = new WebSocket(getWsUrl());
            ws.onmessage = (ev) => {
              try {
                const data = JSON.parse(ev.data);
                if (data.type === 'CHAT_MESSAGE' && data.message) {
                  setMessages((prev) => {
                    if (prev.some((m) => m.id === data.message.id)) return prev;
                    return [...prev, data.message];
                  });
                }
              } catch {
                // ignore
              }
            };
          } catch {
            // offline
          }
        } else {
          pollTimer = setInterval(loadMsgs, 12000);
        }
      })
      .catch(() => {});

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

  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      const res = await apiFetch<{ message: RailfanMessage }>('/api/community/messages', {
        method: 'POST',
        body: JSON.stringify({
          room: 'global',
          author: author || 'RailYatri',
          badge: locoRef ? 'Loco Spotter' : 'Traveler',
          trainNumber: trainRef || undefined,
          locoNumber: locoRef || undefined,
          message: text,
        }),
      });
      if (res.message) {
        setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      }
      setText('');
    } catch {
      // ignore
    }
  };

  const addTrip = (e: React.FormEvent) => {
    e.preventDefault();
    const entry: JournalEntry = {
      id: String(Date.now()),
      date: new Date().toISOString().slice(0, 10),
      trainNo: tripForm.trainNo,
      from: tripForm.from.toUpperCase(),
      to: tripForm.to.toUpperCase(),
      loco: tripForm.loco,
      km: Number(tripForm.km) || 0,
      note: tripForm.note,
    };
    const next = [entry, ...trips];
    setTrips(next);
    localStorage.setItem(JOURNAL_KEY, JSON.stringify(next));
    setTripForm({ ...tripForm, note: '' });
  };

  const lookupPnr = async () => {
    if (!/^\d{10}$/.test(pnrInput)) {
      setPnrResult({ error: 'Please enter a valid 10-digit numeric PNR.' });
      return;
    }
    setPnrLoading(true);
    try {
      const res = await apiFetch<Record<string, unknown>>(`/api/pnr/${pnrInput}`);
      setPnrResult(res);
    } catch (err) {
      setPnrResult({ error: (err as Error).message });
    } finally {
      setPnrLoading(false);
    }
  };

  const lookupFare = async () => {
    setFareLoading(true);
    try {
      const qs = new URLSearchParams({ from: fareFrom, to: fareTo });
      const res = await apiFetch<Record<string, unknown>>(`/api/trains/${encodeURIComponent(fareTrainNo)}/fare?${qs.toString()}`);
      setFareResult(res);
    } catch (err) {
      setFareResult({ error: (err as Error).message });
    } finally {
      setFareLoading(false);
    }
  };

  const totalKm = trips.reduce((acc, item) => acc + item.km, 0);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg sm:text-xl font-bold text-white flex items-center gap-2">
          <BookOpen className="w-5 h-5 text-amber-400" /> {t.title}
        </h2>
        <div className="flex gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800">
          {(
            [
              ['chat', t.chatTab, MessageSquare],
              ['trips', t.tripsTab, Train],
              ['fare', t.fareTab, Calculator],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition ${
                tab === id ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'chat' && (
        <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-4">
          <div className="h-80 overflow-y-auto space-y-2.5 pr-1">
            {messages.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-500 text-center px-4">
                No messages posted yet. Be the first traveler or railfan to share a real train crossing, loco spotting, or vacant seat update!
              </div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="rounded-xl bg-slate-950/80 border border-slate-800 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-emerald-300">{m.author}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-[10px] text-slate-300">{m.badge}</span>
                      {m.train_number && (
                        <span className="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 font-mono text-[10px] font-bold">
                          #{m.train_number}
                        </span>
                      )}
                      {m.loco_number && (
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 font-mono text-[10px] font-bold">
                          {m.loco_number}
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] font-mono text-slate-500">
                      {new Date(m.created_at).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-slate-200">{m.message}</p>
                </div>
              ))
            )}
          </div>

          <form onSubmit={sendMessage} className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-3 border-t border-slate-800">
            <input
              type="text"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              placeholder="Your Name"
              className="sm:col-span-2 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
            />
            <input
              type="text"
              value={trainRef}
              onChange={(e) => setTrainRef(e.target.value)}
              placeholder="Train # (opt)"
              className="sm:col-span-2 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
            <input
              type="text"
              value={locoRef}
              onChange={(e) => setLocoRef(e.target.value)}
              placeholder="Loco e.g. WAP-7 37245"
              className="sm:col-span-2 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
            <input
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Post real train status, loco spotting, or vacant seat..."
              className="sm:col-span-4 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
            />
            <button
              type="submit"
              className="sm:col-span-2 py-2 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs inline-flex items-center justify-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" /> Post
            </button>
          </form>
        </div>
      )}

      {tab === 'trips' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form onSubmit={addTrip} className="lg:col-span-5 rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
            <h3 className="text-sm font-bold text-white">Log a Train Journey</h3>
            <div className="grid grid-cols-2 gap-2.5">
              <input
                type="text"
                value={tripForm.trainNo}
                onChange={(e) => setTripForm({ ...tripForm, trainNo: e.target.value })}
                placeholder="Train #"
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
              />
              <input
                type="number"
                value={tripForm.km}
                onChange={(e) => setTripForm({ ...tripForm, km: e.target.value })}
                placeholder="Distance (km)"
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
              />
              <input
                type="text"
                value={tripForm.from}
                onChange={(e) => setTripForm({ ...tripForm, from: e.target.value })}
                placeholder="From (e.g. MMCT)"
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
              />
              <input
                type="text"
                value={tripForm.to}
                onChange={(e) => setTripForm({ ...tripForm, to: e.target.value })}
                placeholder="To (e.g. NDLS)"
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
              />
            </div>
            <input
              type="text"
              value={tripForm.loco}
              onChange={(e) => setTripForm({ ...tripForm, loco: e.target.value })}
              placeholder="Locomotive observed (optional)"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
            <input
              type="text"
              value={tripForm.note}
              onChange={(e) => setTripForm({ ...tripForm, note: e.target.value })}
              placeholder="Notes (coach, berth, punctuality...)"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
            />
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs inline-flex items-center justify-center gap-1.5"
            >
              <Plus className="w-4 h-4" /> Save to Personal RailJournal
            </button>
          </form>

          <div className="lg:col-span-7 rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">My Travel Log ({trips.length} trips)</h3>
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 font-mono text-xs font-bold">
                Total Distance: {totalKm.toLocaleString()} km
              </span>
            </div>
            {trips.length === 0 ? (
              <div className="text-xs text-slate-400 py-8 text-center">
                No logged journeys yet. Add your real train trips on the left!
              </div>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {trips.map((tr) => (
                  <div key={tr.id} className="rounded-xl bg-slate-950/80 border border-slate-800 p-3 text-xs flex justify-between gap-2">
                    <div>
                      <div className="font-mono font-bold text-cyan-300">
                        {tr.trainNo} · {tr.from} → {tr.to}
                      </div>
                      <div className="text-slate-400 mt-0.5">{tr.loco ? `${tr.loco} · ` : ''}{tr.date}</div>
                      {tr.note && <div className="text-slate-200 mt-1">{tr.note}</div>}
                    </div>
                    <div className="font-mono font-bold text-amber-300 shrink-0">{tr.km} km</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'fare' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
            <h3 className="text-sm font-bold text-white">Live 10-Digit PNR Enquiry</h3>
            <div className="flex gap-2">
              <input
                type="text"
                maxLength={10}
                value={pnrInput}
                onChange={(e) => setPnrInput(e.target.value.replace(/\D/g, ''))}
                placeholder="Enter 10-digit PNR"
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono text-white"
              />
              <button
                type="button"
                onClick={lookupPnr}
                disabled={pnrLoading}
                className="px-4 py-2 rounded-xl bg-cyan-500 text-slate-950 font-bold text-xs"
              >
                {pnrLoading ? 'Checking...' : 'Check Live PNR'}
              </button>
            </div>
            {pnrResult && (
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-3 text-xs space-y-2">
                {pnrResult.configured === false ? (
                  <>
                    <div className="text-amber-200">{String(pnrResult.message)}</div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={onJumpToSettings}
                        className="px-3 py-1.5 rounded-lg bg-cyan-500/20 text-cyan-300 font-bold inline-flex items-center gap-1"
                      >
                        <KeyRound className="w-3.5 h-3.5" /> Add Free RailRadar Key
                      </button>
                      <a
                        href="https://www.indianrail.gov.in/enquiry/PNR/PnrEnquiry.html"
                        target="_blank"
                        rel="noreferrer"
                        className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-200 font-bold inline-flex items-center gap-1"
                      >
                        <ExternalLink className="w-3.5 h-3.5" /> Official IRCTC/IndianRail PNR
                      </a>
                    </div>
                  </>
                ) : (
                  <pre className="text-[11px] font-mono text-emerald-200 overflow-x-auto">
                    {JSON.stringify(pnrResult.data || pnrResult.error, null, 2)}
                  </pre>
                )}
              </div>
            )}
          </div>

          <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
            <h3 className="text-sm font-bold text-white">Official Train Fare Lookup (Live API)</h3>
            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                value={fareTrainNo}
                onChange={(e) => setFareTrainNo(e.target.value)}
                placeholder="Train #"
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
              />
              <input
                type="text"
                value={fareFrom}
                onChange={(e) => setFareFrom(e.target.value.toUpperCase())}
                placeholder="From (MMCT)"
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
              />
              <input
                type="text"
                value={fareTo}
                onChange={(e) => setFareTo(e.target.value.toUpperCase())}
                placeholder="To (NDLS)"
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
              />
            </div>
            <button
              type="button"
              onClick={lookupFare}
              disabled={fareLoading}
              className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs"
            >
              {fareLoading ? 'Fetching...' : 'Fetch Official Fare'}
            </button>
            {fareResult && (
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-3 text-xs">
                {fareResult.configured === false ? (
                  <div className="text-amber-200 flex items-center justify-between gap-2">
                    <span>{String(fareResult.message)}</span>
                    <button
                      type="button"
                      onClick={onJumpToSettings}
                      className="px-2.5 py-1 rounded bg-cyan-500/20 text-cyan-300 font-bold shrink-0"
                    >
                      Settings
                    </button>
                  </div>
                ) : (
                  <pre className="text-[11px] font-mono text-emerald-200 overflow-x-auto">
                    {JSON.stringify(fareResult.data || fareResult.error, null, 2)}
                  </pre>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
