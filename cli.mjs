#!/usr/bin/env node
import './runtime.mjs';
import { tr } from './i18n.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [command, ...args] = process.argv.slice(2);
function exec(bin, entry, argv) {
  const result = spawnSync(bin, [fileURLToPath(new URL(entry, import.meta.url)), ...argv], { stdio: 'inherit' });
  if (result.error) console.error('AGY Sync: ' + result.error.message);
  process.exitCode = result.status ?? (result.signal === 'SIGINT' ? 130 : 1);
}

if (!command || ['-h', '--help', 'help'].includes(command)) {
  console.log('agy-cpamp-sync setup | update | status | uninstall | check | preview | sync');
  console.log(tr('  setup      保存配置，默认手动；也可选择后台自动上报。','  setup      Save config for manual sync (default), or opt in to background sync.'));
  console.log(tr('  check      验证管理地址和管理 Key，不扫描、不上报。','  check      Verify the dashboard URL and admin key without scanning or uploading.'));
  console.log(tr('  preview    按模型和思考等级预览待发记录，不上报。','  preview    Show pending records by model and reasoning effort, without uploading.'));
  console.log(tr('  sync       上报一次后退出。','  sync       Upload once and exit.'));
  console.log(tr('  uninstall  移除后台启动项，保留配置和去重状态。','  uninstall  Remove background startup; keep config and dedup state.'));
} else if (['setup', 'update', 'status', 'uninstall'].includes(command) && args.length === 0) {
  exec(process.execPath, './setup.mjs', [command === 'setup' ? 'install' : command]);
} else if (command === 'check' && (!args.length || (args.length === 2 && args[0] === '--config'))) {
  exec(process.execPath, './sync.mjs', ['--check', ...args]);
} else if (['preview', 'dry-run', 'sync'].includes(command)) {
  // Only documented sync options are accepted; preview cannot become a background watcher.
  const allowed = new Set(['--config', '--state']);
  if (args.length % 2 || args.some((arg, i) => i % 2 === 0 && !allowed.has(arg))) {
    console.error('Usage: agy-cpamp-sync ' + command + ' [--config FILE] [--state FILE]');
    process.exitCode = 2;
  } else {
    exec(process.execPath, './sync.mjs', command === 'sync' ? args : ['--preview', ...args]);
  }
} else {
  console.error('Usage: agy-cpamp-sync setup | update | status | uninstall | check | preview | sync');
  process.exitCode = 2;
}
