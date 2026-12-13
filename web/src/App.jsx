import { useEffect, useState } from 'react';
import { useRoute, navigate } from './lib/router.js';
import { useTheme } from './lib/theme.js';
import { ToastProvider } from './lib/toast.jsx';
import Home from './pages/Home.jsx';
import Board from './pages/Board.jsx';
import Agents from './pages/Agents.jsx';
import Usage from './pages/Usage.jsx';
import Import from './pages/Import.jsx';
import Settings from './pages/Settings.jsx';
import { api } from './api.js';
import { setJiraBase } from './lib/jira.js';
import CommandPalette from './components/CommandPalette.jsx';
import LoginBanner from './components/LoginBanner.jsx';

const PAGES = {
  home: Home,
  board: Board,
  agents: Agents,
  usage: Usage,
  import: Import,
  settings: Settings,
};
const NAV = [['home', 'Home'], ['board', 'Board'], ['agents', 'Agents'], ['usage', 'Usage'], ['import', 'Import'], ['settings', 'Settings']];

export default function App() {
  const route = useRoute();
  const { theme, toggle } = useTheme();
  const [palette, setPalette] = useState(false);
  useEffect(() => {
    const on = (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((p) => !p); } };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  useEffect(() => { api('GET', '/api/settings').then((s) => setJiraBase(s.jira_base_url)).catch(() => {}); }, []);
  useEffect(() => window.claudeBoard?.onOpenTicket?.((id) => navigate(`#board/${id}/thread`)), []);
  const Page = PAGES[route.page] || PAGES.home;
  return (
    <ToastProvider>
      <div className="flex h-screen bg-bg text-ink">
        {/* pt-10 leaves room for the macOS traffic lights (titleBarStyle hiddenInset); the rail is a drag region. */}
        <aside className="flex w-52 shrink-0 flex-col border-r border-line bg-panel/70 pt-10 [-webkit-app-region:drag]">
          <div className="px-4 pb-3 text-sm font-semibold tracking-tight">Claude Board</div>
          <nav className="flex flex-col gap-0.5 px-2 [-webkit-app-region:no-drag]">
            {NAV.map(([key, label]) => (
              <a key={key} href={`#${key}`} aria-current={route.page === key ? 'page' : undefined}
                className={`rounded-lg px-3 py-1.5 text-sm transition ${route.page === key ? 'bg-accent/10 font-medium text-accent' : 'text-muted hover:bg-line/50 hover:text-ink'}`}>
                {label}
              </a>
            ))}
          </nav>
          <div className="mt-auto flex items-center justify-between px-4 py-3 text-xs text-muted [-webkit-app-region:no-drag]">
            <button type="button" onClick={() => setPalette(true)} className="hover:text-ink" title="Command palette">⌘K</button>
            <button type="button" onClick={toggle} className="hover:text-ink">{theme === 'dark' ? 'Light' : 'Dark'}</button>
          </div>
        </aside>
        <main className="flex-1 overflow-auto p-5">
          <LoginBanner />
          <Page arg={route.arg} />
        </main>
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </ToastProvider>
  );
}
