export const MOSCOW_NODE = 'https://recro-player.ru';
export const VERCEL_NODE = 'https://recro-player.vercel.app';
export const STREAM_DIRECT_NODE = 'https://api.recro.site';
export const MOSCOW_DIRECT_NODE = 'https://recro.80.87.202.157.sslip.io';
export const RENDER_NODE = 'https://recro.onrender.com';
export const MONOBLOCK_NODE = 'https://node-home.80.87.202.157.sslip.io';

export const CLUSTER_BACKENDS = [
  VERCEL_NODE,        // Основной быстрый прокси (recro-player.vercel.app)
  MOSCOW_NODE,        // Резервный домен (recro-player.ru)
];

export function resolveDefaultBackend(): string {
  if (typeof window === 'undefined') return 'http://127.0.0.1:8085';
  const host = window.location.hostname || '';
  if (host === 'localhost' || host === '127.0.0.1') {
    return `http://${host}:8085`;
  }

  if (host.includes('onrender.com')) {
    return window.location.origin.replace(/\/+$/, '');
  }

  if (host.includes('node-home')) {
    return MONOBLOCK_NODE;
  }

  if (host === 'recro.site' || host.endsWith('.recro.site')) {
    return window.location.origin.replace(/\/+$/, '');
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const saved = localStorage.getItem('recro_fastest_backend');
      if (saved) {
        const isStaleRu = saved.includes('recro-player.ru') && !saved.includes('vercel.app');
        if (saved.includes('177.3.217.64') || saved.includes('80.87.202.157') || saved.includes('onrender.com') || isStaleRu) {
          localStorage.removeItem('recro_fastest_backend');
        } else if (saved.startsWith('http')) {
          return saved;
        }
      }
    } catch {}
  }

  if (host.includes('vercel.app')) {
    return window.location.origin.replace(/\/+$/, '');
  }

  if (host.includes('recro-player.ru')) {
    return VERCEL_NODE;
  }

  return VERCEL_NODE;
}

export function getClusterCandidates(): string[] {
  if (typeof window === 'undefined') return ['http://127.0.0.1:8085'];
  const candidates: string[] = [];
  const host = window.location.hostname || '';
  if (host === 'localhost' || host === '127.0.0.1') {
    return [`http://${host}:8085`];
  }

  if (host === 'recro.site' || host.endsWith('.recro.site')) {
    candidates.push(window.location.origin.replace(/\/+$/, ''), VERCEL_NODE);
  } else if (host.includes('onrender.com')) {
    candidates.push(window.location.origin.replace(/\/+$/, ''), VERCEL_NODE, MOSCOW_NODE);
  } else if (host.includes('vercel.app')) {
    candidates.push(window.location.origin.replace(/\/+$/, ''), MOSCOW_NODE);
  } else {
    candidates.push(VERCEL_NODE, MOSCOW_NODE);
  }
  return Array.from(new Set(candidates.map((u) => u.replace(/\/+$/, ''))));
}

/** Whether the node is backed by Render and may need cold-start wake time. */
export function isCloudColdStartNode(url: string): boolean {
  return Boolean(url && url.includes('onrender.com'));
}

export function getNodeDisplayName(url: string): string {
  if (!url) return 'Основной сервер';
  if (url.includes('node-home') || url === MONOBLOCK_NODE) {
    return 'Домашний моноблок';
  }
  if (url.includes('recro.site')) {
    return 'Основной (recro.site)';
  }
  if (url.includes('vercel.app')) {
    return 'Основной (recro-player.vercel.app)';
  }
  if (url.includes('onrender.com') || url === RENDER_NODE) {
    return 'Render (Франкфурт)';
  }
  if (url.includes('recro-player.ru') || url === MOSCOW_NODE) {
    return 'Основной (recro-player.ru)';
  }
  if (url.includes('80.87.202.157') || url === MOSCOW_DIRECT_NODE) {
    return 'Москва (резерв)';
  }
  if (url.includes('localhost') || url.includes('127.0.0.1')) {
    return 'Локальный сервер';
  }
  return 'Облачный узел';
}
