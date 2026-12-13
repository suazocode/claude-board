// Runs in the renderer before the page, sandboxed. The token arrives via additionalArguments in main.cjs.
const { contextBridge, ipcRenderer } = require('electron');

function arg(name) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : '';
}

contextBridge.exposeInMainWorld('claudeBoard', {
  baseUrl: '',            // the page is loaded from the server, so API calls are same-origin
  token: arg('claude-board-token'),
  isElectron: true,
  // Needed to decide a Fable request: main only hands it to this window. Async, and never in argv.
  decideSecret: () => ipcRenderer.invoke('decide-secret'),
  platform: process.platform,
  // Main sends 'open-ticket' when a notification is clicked; the page navigates to it.
  onOpenTicket: (cb) => { const h = (_e, id) => cb(id); ipcRenderer.on('open-ticket', h); return () => ipcRenderer.removeListener('open-ticket', h); },
});
