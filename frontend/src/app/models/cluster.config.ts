export const MOSCOW_NODE = 'https://recro-player.ru';
export const MOSCOW_DIRECT_NODE = 'https://recro.80.87.202.157.sslip.io';
export const RENDER_NODE = 'https://recro.onrender.com';
export const MONOBLOCK_NODE = 'https://node-home.80.87.202.157.sslip.io';

export const CLUSTER_BACKENDS = [
  MOSCOW_NODE,        // 1. Основной VPS (recro-player.ru)
  RENDER_NODE,        // 2. Render Франкфурт (облачный резерв)
];

export function resolveDefaultBackend(): string {
  if (typeof window === 'undefined') return 'http://127.0.0.1:8085';
  const host = window.location.hostname || '';
  if (host === 'localhost' || host === '127.0.0.1') {
    return `http://${host}:8085`;
  }

  // Host-specific origins that serve both frontend and backend directly
  if (host.includes('onrender.com')) {
    return window.location.origin.replace(/\/+$/, '');
  }

  if (host.includes('node-home')) {
    return MONOBLOCK_NODE;
  }

  // Check if we have a valid saved healthy backend (purge dead/legacy nodes)
  if (typeof localStorage !== 'undefined') {
    try {
      const saved = localStorage.getItem('recro_fastest_backend');
      if (saved) {
        const isStaleOnVercel = host.includes('vercel.app') && (saved.includes('recro-player.ru') || saved.includes('onrender.com'));
        if (saved.includes('177.3.217.64') || saved.includes('80.87.202.157') || isStaleOnVercel) {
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
    return MOSCOW_NODE;
  }

  return RENDER_NODE;
}

export function getClusterCandidates(): string[] {
  if (typeof window === 'undefined') return ['http://127.0.0.1:8085'];
  const candidates: string[] = [];
  const host = window.location.hostname || '';
  if (host === 'localhost' || host === '127.0.0.1') {
    return [`http://${host}:8085`];
  }

  if (host.includes('onrender.com')) {
    candidates.push(window.location.origin.replace(/\/+$/, ''), MOSCOW_NODE);
  } else if (host.includes('vercel.app')) {
    candidates.push(window.location.origin.replace(/\/+$/, ''), RENDER_NODE);
  } else if (host.includes('recro-player.ru')) {
    candidates.push(MOSCOW_NODE, RENDER_NODE);
  } else {
    candidates.push(RENDER_NODE, MOSCOW_NODE);
  }
  return Array.from(new Set(candidates.map((u) => u.replace(/\/+$/, ''))));
}

/** Whether the node is backed by Render (directly or via Vercel rewrite) and may need cold-start wake time. */
export function isCloudColdStartNode(url: string): boolean {
  return Boolean(url && (url.includes('onrender.com') || url.includes('recro-player.ru')));
}

export function getNodeDisplayName(url: string): string {
  if (!url) return 'Основной сервер';
  if (url.includes('node-home') || url === MONOBLOCK_NODE) {
    return 'Домашний моноблок';
  }
  if (url.includes('vercel.app')) {
    return 'Основной (VPS)';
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
