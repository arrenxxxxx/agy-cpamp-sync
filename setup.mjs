#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, platform, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serviceInfo, panel, readReport } from './status.mjs';
import { wizard } from './wizard.mjs';
import { config } from './sync.mjs';
const system=platform(), home=homedir();
const root=join(home,'.config','agy-cpamp-sync');
const app=join(root,'app'), service='agy-cpamp-sync', label='io.github.agy-cpamp-sync';
const cfg=join(root,'config.json'), state=join(root,'state.sqlite');
const plist=join(home,'Library','LaunchAgents',label+'.plist');
const unit=join(home,'.config','systemd','user',service+'.service');
const uid=userInfo().uid;
const here=dirname(fileURLToPath(import.meta.url));
function run(bin,args) {
  const result=spawnSync(bin,args,{stdio:'inherit'});
  if (result.error || result.status!==0) throw Error('service command failed: '+bin+' '+args[0]);
}
const xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
function sys(s) {
  if (/[\u0000-\u001f\u007f]/.test(s)) throw Error('unsupported character in installation path');
  return '"'+s.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%').replaceAll('$','$$')+'"';
}
function atomic(path,text) {
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  const tmp=path+'.'+process.pid+'.tmp';
  writeFileSync(tmp,text,{encoding:'utf8',mode:0o600,flag:'wx'});
  renameSync(tmp,path);
}
function setupSecret(rootPath) {
  if (!existsSync(rootPath)) mkdirSync(rootPath,{recursive:true,mode:0o700});
  if (!lstatSync(rootPath).isDirectory() || lstatSync(rootPath).isSymbolicLink()) throw Error('expected a regular install directory');
  chmodSync(rootPath,0o700);
}
const argv=[process.execPath,join(app,'sync.mjs'),'--watch','--config',cfg,'--state',state];
try {
  const mode=process.argv[2];
  if (system!=='linux' && system!=='darwin') throw Error('autostart supports Linux (systemd --user) and macOS (LaunchAgent)');
  if (uid===0) throw Error('run setup as the normal AGY user, not root');
  if (mode==='status') {
    const opts = {encoding:'utf8',timeout:5000};
    const serviceState = system==='linux'
      ? spawnSync('systemctl',['--user','show',service+'.service','--property=LoadState,ActiveState,MainPID'],opts)
      : spawnSync('launchctl',['print','gui/'+uid+'/'+label],opts);
    let c;
    try {
      const file=lstatSync(cfg);
      if (file.isFile() && !(file.mode & 0o077)) c=config(JSON.parse(readFileSync(cfg,'utf8')));
    } catch { /* Missing and invalid configurations are shown without exposing file contents. */ }
    const legacy = existsSync(join(app,'sync.mjs')) && !existsSync(join(app,'status.mjs'));
    const report = c && !legacy ? readReport(state+'.status.json',c.scope) : null;
    console.log(panel(serviceInfo(system,serviceState),c,report,legacy,process.stdout.isTTY && !('NO_COLOR' in process.env)));
  } else if (mode==='uninstall') {
    if(system==='linux') run('systemctl',['--user','disable','--now',service+'.service']);
    else run('launchctl',['bootout','gui/'+uid+'/'+label]);
    console.log('Service stopped. Config and sync state retained.');
  } else if (mode==='install') {
    const data = await wizard(cfg,state);
    if (!data) process.exit(0);
    const c=config(data);
    if (!c.dirs.some(existsSync)) throw Error('no AGY directory found; supply the absolute conversation directory');
    setupSecret(root);
    setupSecret(app);
    for(const name of ['status.mjs','metadata.mjs','sync.mjs']) {
      const from=resolve(here,name),to=resolve(app,name);
      if(from!==to) copyFileSync(from,to);
    }
    atomic(cfg,JSON.stringify(data,null,2)+'\n');
    if(system==='linux') {
      atomic(unit,'[Unit]\nDescription=AGY CPAMP usage sync\nAfter=network-online.target\n\n[Service]\nType=simple\nExecStart='+argv.map(sys).join(' ')+'\nRestart=on-failure\nRestartSec=30\nUMask=0077\n\n[Install]\nWantedBy=default.target\n');
      run('systemctl',['--user','daemon-reload']);
      run('systemctl',['--user','enable','--now',service+'.service']);
      run('systemctl',['--user','restart',service+'.service']);
    } else {
      if(existsSync(plist)) spawnSync('launchctl',['bootout','gui/'+uid+'/'+label],{stdio:'ignore'});
      atomic(plist,'<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>'+
        '<key>Label</key><string>'+label+'</string><key>ProgramArguments</key><array>'+
        argv.map(x=>'<string>'+xml(x)+'</string>').join('')+'</array>'+
        '<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer>'+
        '</dict></plist>\n');
      run('launchctl',['bootstrap','gui/'+uid,plist]);
    }
    console.log('\n  ✓ 已安装并启动同步服务，每 '+c.interval+' 秒检查增量。\n  查看状态  npx agy-cpamp-sync status');
  } else throw Error('usage: bash setup.sh [status|uninstall]');
} catch(e) { console.error('Setup: '+e.message);process.exitCode=1; }
