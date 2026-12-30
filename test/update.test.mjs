import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('update keeps configuration and state, preserves stopped services and rolls back failed restarts',
  {skip:!['linux','darwin'].includes(process.platform) || process.getuid?.()===0}, t=>{
  const home=mkdtempSync(join(tmpdir(),'agy-update-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const root=join(home,'.config','agy-cpamp-sync'), app=join(root,'app');
  mkdirSync(app,{recursive:true});
  const cfg=join(root,'config.json'), state=join(root,'state.sqlite'), entry=join(app,'sync.mjs');
  const data=JSON.stringify({CPAMP_HOST:'https://example.invalid',CPAMP_ADMIN_KEY:'fake-admin',
    CPAMP_CLIENT_API_KEY_HASH:'a'.repeat(64),AGY_ACCOUNT_EMAIL:'fixture@example.invalid',
    AGY_SINCE:'2026-01-01',SYNC_INTERVAL_SECONDS:90});
  const log=join(home,'calls');
  for (const cmd of ['systemctl','launchctl']) writeFileSync(join(home,cmd),`#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$*" in
  *show*|print*)
    if [ "$MODE" = stopped ]; then
      printf 'state = stopped\\nActiveState=inactive\\n'
    else
      printf 'state = running\\npid = 42\\nActiveState=active\\nMainPID=42\\n'
    fi ;;
  *) [ "$MODE" != fail ] ;;
esac
`,{mode:0o700});
  const update=mode=>spawnSync(process.execPath,['cli.mjs','update'],{encoding:'utf8',timeout:5000,
    env:{HOME:home,PATH:home+':'+process.env.PATH,MODE:mode},stdio:['ignore','pipe','pipe']});
  assert.equal(update('running').status,1);
  writeFileSync(cfg,data,{mode:0o600});
  writeFileSync(state,'dedup-state');
  writeFileSync(entry,'old');
  assert.equal(update('fail').status,1);
  assert.equal(readFileSync(entry,'utf8'),'old');
  assert.equal(existsSync(join(app,'status.mjs')),false);
  writeFileSync(log,'');
  assert.equal(update('stopped').status,0);
  assert.doesNotMatch(readFileSync(log,'utf8'),/kickstart|restart/);
  writeFileSync(entry,'old');
  const result=update('running');
  assert.equal(result.status,0,result.stderr);
  assert.doesNotMatch(result.stdout+result.stderr,/fake-admin|ExperimentalWarning/);
  const calls=readFileSync(log,'utf8');
  assert.match(calls,/kickstart|try-restart/);
  assert.equal(update('running').status,0);
  assert.equal(readFileSync(log,'utf8'),calls);
  for (const script of ['sync.mjs','metadata.mjs','status.mjs','cpamp.mjs']) {
    assert.deepEqual(readFileSync(join(app,script)),readFileSync(script));
  }
  assert.equal(readFileSync(cfg,'utf8'),data);
  assert.equal(readFileSync(state,'utf8'),'dedup-state');
});
