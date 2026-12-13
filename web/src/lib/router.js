import { useEffect, useState } from 'react';

// Hash routes: #home, #board, #board/<id>, #board/new, #agents, #agents/<id>, #agents/new, #import
export function parseHash(hash) {
  const [page, ...rest] = String(hash || '').replace(/^#/, '').split('/');
  return { page: page || 'home', arg: rest.join('/') };
}

export function useRoute() {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function navigate(hash) { window.location.hash = hash; }
