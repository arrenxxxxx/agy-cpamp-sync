#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [command, ...args] = process.argv.slice(2);
function exec(bin, entry, argv) {
  const result = spawnSync(bin, [fileURLToPath(new URL(entry, import.meta.url)), ...argv], { stdio: 'inherit' });
  if (result.error) console.error('AGY Sync: ' + result.error.message);
  process.exitCode = result.status ?? (result.signal === 'SIGINT' ? 130 : 1);
}

if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error('AGY Sync requires Node.js 24+.');
  process.exitCode = 1;
} else if (!command || ['-h', '--help', 'help'].includes(command)) {
  console.log('agy-cpamp-sync setup | status | uninstall | dry-run | sync');
} else if (['setup', 'status', 'uninstall'].includes(command) && args.length === 0) {
  if (!['linux', 'darwin'].includes(process.platform)) {
    console.error('Automatic service setup supports Linux and macOS.');
    process.exitCode = 1;
  } else {
    exec('bash', './setup.sh', command === 'setup' ? [] : [command]);
  }
} else if (['dry-run', 'sync'].includes(command)) {
  // Only documented sync options are accepted; dry-run cannot become a background watcher.
  const allowed = new Set(['--config', '--state']);
  if (args.length % 2 || args.some((arg, i) => i % 2 === 0 && !allowed.has(arg))) {
    console.error('Usage: agy-cpamp-sync ' + command + ' [--config FILE] [--state FILE]');
    process.exitCode = 2;
  } else {
    exec(process.execPath, './sync.mjs', command === 'dry-run' ? ['--dry-run', ...args] : args);
  }
} else {
  console.error('Usage: agy-cpamp-sync setup | status | uninstall | dry-run | sync');
  process.exitCode = 2;
}
