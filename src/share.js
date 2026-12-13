import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

// Lets the installed app make a copy of itself for a colleague: a zip of the .app in Downloads. Only an installed
// (packaged) app can do it; from source there is no bundle to zip, and the answer says what to run instead.
export class Share {
  constructor({ appPath = '', version = '', downloads = path.join(os.homedir(), 'Downloads'), exec = execFileP, reveal = () => {}, arch = process.arch } = {}) {
    this.appPath = appPath; this.version = version; this.downloads = downloads; this.exec = exec; this.reveal = reveal; this.arch = arch;
    this.busy = null;
  }

  get packaged() { return !!this.appPath && this.appPath.endsWith('.app') && fs.existsSync(this.appPath); }

  info() {
    return {
      version: this.version,
      packaged: this.packaged,
      app_path: this.appPath,
      file_name: this.fileName(),
      downloads: this.downloads,
      reason: this.packaged ? '' : 'This is running from source, so there is no app to copy. Run "npm run dist" in the repository, install the app it builds, and use this from there.',
    };
  }

  fileName() { return `Claude-Board-${this.version || 'dev'}-${this.arch === 'arm64' ? 'apple-silicon' : this.arch}.zip`; }

  // One at a time. ditto keeps the bundle's permissions, symlinks and signature intact (a plain zip does not).
  build() {
    if (!this.packaged) return Promise.reject(Object.assign(new Error(this.info().reason), { status: 400 }));
    if (this.busy) return this.busy;
    this.busy = (async () => {
      try {
        fs.mkdirSync(this.downloads, { recursive: true });
        const dest = path.join(this.downloads, this.fileName());
        fs.rmSync(dest, { force: true });
        await this.exec('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', this.appPath, dest], { timeout: 300000 });
        const size = fs.statSync(dest).size;
        try { this.reveal(dest); } catch { /* showing it in Finder is a courtesy */ }
        return { path: dest, size_bytes: size, file_name: path.basename(dest) };
      } finally { this.busy = null; }
    })();
    return this.busy;
  }
}
