import { isNativeAndroid } from './nativeCellRadar';

const SERVER_URL_KEY = 'railpulse_server_url';

export function getServerBaseUrl(): string {
  const saved = localStorage.getItem(SERVER_URL_KEY);
  if (saved && saved.trim()) return saved.trim().replace(/\/+$/, '');
  if (isNativeAndroid()) {
    return 'https://chartvaccency.vercel.app';
  }
  return '';
}

export function setServerBaseUrl(url: string) {
  if (!url.trim()) localStorage.removeItem(SERVER_URL_KEY);
  else localStorage.setItem(SERVER_URL_KEY, url.trim().replace(/\/+$/, ''));
}

export function getWsUrl(): string {
  const base = getServerBaseUrl();
  if (base) {
    return base.replace(/^http/, 'ws') + '/ws';
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${getServerBaseUrl()}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}
