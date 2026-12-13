export function fmtTs(s) { return s ? String(s).replace('T', ' ').slice(0, 16) : ''; }

// "40m ago" from a sqlite UTC timestamp ('YYYY-MM-DD HH:MM:SS'); now is injectable for tests.
export function ago(s, now = Date.now()) {
  if (!s) return '';
  const t = Date.parse(`${String(s).replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) return '';
  const m = Math.floor((now - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export const elapsed = (s) => (!Number.isFinite(s) ? '' : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);

export const fmtUsd = (n) => (Number.isFinite(n) ? `$${n >= 100 ? n.toFixed(0) : n.toFixed(2)}` : '');
export const fmtTokens = (n) => { n = Number(n) || 0; return n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k` : String(n); };
export const shortPath = (p) => String(p || '').replace(/^\/Users\/[^/]+/, '~') || '(no project)';
