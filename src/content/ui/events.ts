type Listener = () => void;

const listeners = new Set<Listener>();

export function onStatsChanged(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function notifyStatsChanged(): void {
  for (const cb of [...listeners]) {
    try {
      cb();
    } catch {
      // ignore
    }
  }
}

export function isZhihuDarkTheme(): boolean {
  try {
    const html = document.documentElement;
    const body = document.body;
    if (!html) return false;
    if (html.getAttribute('data-zc-theme') === 'dark') return true;
    if (html.getAttribute('data-zc-theme') === 'light') return false;
    if (html.getAttribute('data-theme') === 'dark') return true;
    if (html.getAttribute('data-theme') === 'light') return false;
    if (html.classList.contains('Dark') || html.classList.contains('dark')) return true;
    if (html.classList.contains('Light') || html.classList.contains('light')) return false;
    if (body && (body.classList.contains('Dark') || body.classList.contains('dark'))) return true;
    if (body && (body.classList.contains('Light') || body.classList.contains('light'))) return false;
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  } catch {
    return false;
  }
}
