import { Capacitor, registerPlugin } from '@capacitor/core';
import type { NativeTelemetrySnapshot } from '../types/rail';

interface CellTowerRadarPluginInterface {
  requestPermissions(): Promise<{ granted: boolean; fineLocation: boolean; phoneState: boolean }>;
  getTelemetrySnapshot(): Promise<NativeTelemetrySnapshot>;
  triggerArrivalAlarm(opts: { title: string; body: string }): Promise<{ ok: boolean }>;
}

const CellTowerRadar = registerPlugin<CellTowerRadarPluginInterface>('CellTowerRadar');

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function requestRadarPermissions(): Promise<boolean> {
  if (isNativeAndroid()) {
    try {
      const res = await CellTowerRadar.requestPermissions();
      return Boolean(res?.granted);
    } catch {
      return false;
    }
  }
  return true;
}

export async function captureTelemetrySnapshot(): Promise<NativeTelemetrySnapshot> {
  if (isNativeAndroid()) {
    try {
      return await CellTowerRadar.getTelemetrySnapshot();
    } catch {
      // Fallback to web geolocation if native call fails
    }
  }

  // Web Browser Geolocation fallback
  const gps = await new Promise<{ lat: number | null; lng: number | null; speedKmh: number | null; accuracyM: number | null }>(
    (resolve) => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        resolve({ lat: null, lng: null, speedKmh: null, accuracyM: null });
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const spd = pos.coords.speed !== null && Number.isFinite(pos.coords.speed) ? Math.round(pos.coords.speed * 3.6) : null;
          resolve({
            lat: Number(pos.coords.latitude.toFixed(5)),
            lng: Number(pos.coords.longitude.toFixed(5)),
            speedKmh: spd,
            accuracyM: Math.round(pos.coords.accuracy),
          });
        },
        () => resolve({ lat: null, lng: null, speedKmh: null, accuracyM: null }),
        { enableHighAccuracy: true, timeout: 4500, maximumAge: 5000 }
      );
    }
  );

  return {
    platform: 'web',
    gpsAvailable: gps.lat !== null,
    lat: gps.lat,
    lng: gps.lng,
    speedKmh: gps.speedKmh,
    accuracyM: gps.accuracyM,
    altitudeM: null,
    cellSupported: false,
    towers: [],
    timestamp: Date.now(),
    permissionState: gps.lat !== null ? 'granted' : 'web-browser-gps-unavailable-or-denied',
  };
}

export async function fireDestinationAlarm(title: string, body: string) {
  if (isNativeAndroid()) {
    try {
      await CellTowerRadar.triggerArrivalAlarm({ title, body });
      return;
    } catch {
      // continue to web fallback
    }
  }
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate([400, 200, 400, 200, 600]);
    }
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      const ctx = new Ctx();
      [0, 0.28, 0.56].forEach((offset) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.18, ctx.currentTime + offset);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + offset);
        osc.stop(ctx.currentTime + offset + 0.22);
      });
    }
  } catch {
    // Audio playback may require user gesture in some browsers
  }
}
