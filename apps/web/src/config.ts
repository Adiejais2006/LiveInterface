export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';
export const COLLAB_URL = import.meta.env.VITE_COLLAB_URL ?? 'http://localhost:4001';

export function toWebSocketUrl(httpUrl: string): string {
  if (httpUrl.startsWith('https://')) {
    return `wss://${httpUrl.slice('https://'.length)}`;
  }
  if (httpUrl.startsWith('http://')) {
    return `ws://${httpUrl.slice('http://'.length)}`;
  }
  if (httpUrl.startsWith('/') && typeof window !== 'undefined') {
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProtocol}//${window.location.host}${httpUrl}`;
  }
  return httpUrl;
}

export const API_WS_URL = toWebSocketUrl(API_URL);
export const COLLAB_WS_URL = toWebSocketUrl(COLLAB_URL);
