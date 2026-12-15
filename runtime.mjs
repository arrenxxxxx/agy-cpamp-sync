// Shared by the npm CLI and the standalone setup script.
export function supportsNode(version) {
  const [major, minor] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 13);
}

if (!supportsNode(process.versions.node)) {
  console.error('AGY Sync requires Node.js 22.13.0 or newer (found ' + process.version + ').');
  process.exit(1);
}
