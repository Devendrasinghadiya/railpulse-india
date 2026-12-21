import { lazy, Suspense, useEffect, useState } from 'react';
import {
  Armchair,
  BookOpen,
  Box,
  Languages,
  Navigation,
  Radio,
  Settings,
  TrainFront,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { ChartVacancyView } from './components/ChartVacancyView';
import { InsideTrainView } from './components/InsideTrainView';
import { RailJournalView } from './components/RailJournalView';
import { SettingsView } from './components/SettingsView';
import { getT } from './i18n/translations';
import { ensureOfflinePack } from './services/offlineEngine';
import type { AppTab, LangCode } from './types/rail';

const LiveRadarMapView = lazy(() =>
  import('./components/LiveRadarMapView').then((m) => ({ default: m.LiveRadarMapView }))
);
const Train3DView = lazy(() => import('./components/Train3DView').then((m) => ({ default: m.Train3DView })));

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('chart');
  const [lang, setLang] = useState<LangCode>('en');
  const [focusTrain, setFocusTrain] = useState<string>('12951');
  const [online, setOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));

  const t = getT(lang);

  useEffect(() => {
    const onOn = () => setOnline(true);
    const onOff = () => setOnline(false);
    window.addEventListener('online', onOn);
    window.addEventListener('offline', onOff);
    // Defer pre-caching offline India pack until after initial UI settles
    const cacheTimer = setTimeout(() => {
      ensureOfflinePack().catch(() => {});
    }, 2500);
    return () => {
      clearTimeout(cacheTimer);
      window.removeEventListener('online', onOn);
      window.removeEventListener('offline', onOff);
    };
  }, []);

  const navItems: { id: AppTab; label: string; icon: typeof Armchair }[] = [
    { id: 'chart', label: t.tabs.chart, icon: Armchair },
    { id: 'radar', label: t.tabs.radar, icon: Radio },
    { id: '3d', label: t.tabs['3d'], icon: Box },
    { id: 'inside', label: t.tabs.inside, icon: Navigation },
    { id: 'journal', label: t.tabs.journal, icon: BookOpen },
    { id: 'settings', label: t.tabs.settings, icon: Settings },
  ];

  const jumpTo3D = (trainNo: string) => {
    setFocusTrain(trainNo);
    setActiveTab('3d');
  };

  const jumpToRadar = (trainNo: string) => {
    setFocusTrain(trainNo);
    setActiveTab('radar');
  };

  const jumpToInside = (trainNo: string) => {
    setFocusTrain(trainNo);
    setActiveTab('inside');
  };

  return (
    <div className="min-h-screen bg-[#070b14] text-slate-100 pb-20 md:pb-8">
      {/* Top Command Header */}
      <header className="sticky top-0 z-30 bg-[#070b14]/90 backdrop-blur-xl border-b border-slate-800/80">
        <div className="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500 to-cyan-500 flex items-center justify-center shadow-lg shadow-emerald-500/20 shrink-0">
              <TrainFront className="w-5 h-5 text-slate-950" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-lg font-extrabold tracking-tight text-white truncate">
                  RailPulse <span className="text-emerald-400">India</span>
                </h1>
                <span className="hidden sm:inline-flex px-2 py-0.5 rounded-full bg-slate-800 text-[10px] font-mono text-cyan-300 border border-slate-700">
                  UNIFIED PRO
                </span>
              </div>
              <p className="text-[11px] text-slate-400 truncate hidden sm:block">{t.brandSub}</p>
            </div>
          </div>

          {/* Desktop Navigation Pills */}
          <nav className="hidden lg:flex items-center gap-1 bg-slate-900/90 p-1 rounded-xl border border-slate-800">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${
                    active
                      ? 'bg-emerald-500 text-slate-950 shadow-sm shadow-emerald-500/25'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Status & Language Toggle */}
          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-mono font-bold inline-flex items-center gap-1 border ${
                online
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
              }`}
            >
              {online ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              <span className="hidden sm:inline">{online ? 'Online' : 'Offline Mode'}</span>
            </span>

            <button
              type="button"
              onClick={() => setLang((l) => (l === 'en' ? 'hi' : 'en'))}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Languages className="w-3.5 h-3.5 text-cyan-400" />
              {lang === 'en' ? 'हिं' : 'EN'}
            </button>
          </div>
        </div>

        {/* Tablet Secondary Tab Row */}
        <div className="hidden md:flex lg:hidden max-w-7xl mx-auto px-4 pb-2 gap-1.5 overflow-x-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 shrink-0 ${
                  active ? 'bg-emerald-500 text-slate-950' : 'bg-slate-900 text-slate-300'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-3 sm:px-4 pt-4 sm:pt-6">
        {activeTab === 'chart' && (
          <ChartVacancyView
            lang={lang}
            onJumpTo3D={jumpTo3D}
            onJumpToRadar={jumpToRadar}
            onJumpToSettings={() => setActiveTab('settings')}
          />
        )}
        {activeTab === 'radar' && (
          <Suspense fallback={<div className="py-20 text-center text-sm text-slate-400">Loading Live India Radar...</div>}>
            <LiveRadarMapView
              lang={lang}
              initialTrain={focusTrain}
              onJumpTo3D={jumpTo3D}
              onJumpToInside={jumpToInside}
              onJumpToSettings={() => setActiveTab('settings')}
            />
          </Suspense>
        )}
        {activeTab === '3d' && (
          <Suspense fallback={<div className="py-20 text-center text-sm text-slate-400">Initializing 3D Train Studio...</div>}>
            <Train3DView lang={lang} initialTrain={focusTrain} />
          </Suspense>
        )}
        {activeTab === 'inside' && <InsideTrainView lang={lang} initialTrain={focusTrain} />}
        {activeTab === 'journal' && <RailJournalView lang={lang} onJumpToSettings={() => setActiveTab('settings')} />}
        {activeTab === 'settings' && <SettingsView lang={lang} setLang={setLang} />}
      </main>

      {/* Mobile Bottom Navigation Bar (APK-ready Ergonomics) */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#090f1d]/95 backdrop-blur-lg border-t border-slate-800 grid grid-cols-6 px-1 py-1.5">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center py-1 rounded-lg transition ${
                active ? 'text-emerald-400' : 'text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="text-[9px] font-semibold mt-0.5 truncate max-w-[56px]">{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
export default App;
