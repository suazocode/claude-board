// electron-builder afterSign hook. The app is signed ad hoc (no Apple developer account). An ad-hoc signature's requirement is the
// hash of that one build, so every rebuild looked like a different app to macOS and it asked for Files and Folders, other apps' data
// and the rest all over again. Re-signing the app with a requirement that names the app instead keeps Chris's approvals across rebuilds.
// Only the app bundle itself is re-signed (never --deep): the helpers inside keep their own ad-hoc signatures, which stay valid.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

function requirementFor(identifier) {
  if (!/^[A-Za-z0-9.-]+$/.test(String(identifier))) throw new Error(`not a usable app identifier: ${identifier}`);
  return `designated => identifier "${identifier}"`;
}

const codesignArgs = (appPath, identifier) => ['--force', '--sign', '-', `-r=${requirementFor(identifier)}`, appPath];

exports.requirementFor = requirementFor;
exports.codesignArgs = codesignArgs;
exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', codesignArgs(appPath, context.packager.appInfo.id), { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
};
