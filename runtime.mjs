import { tr } from './i18n.mjs';
// Shared by the npm CLI and the standalone setup script.
export function supportsNode(version) {
  const [major, minor] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 13);
}

if (!supportsNode(process.versions.node)) {
  console.error(tr("AGY Sync 需要 Node.js 22.13.0 或更新版本（当前 ","AGY Sync requires Node.js 22.13.0 or newer (found ") + process.version + ').');
  process.exit(1);
}
