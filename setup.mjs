#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, platform, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    if(system==='linux') run('systemctl',['--user','status',service+'.service','--no-pager']);
    else run('launchctl',['print','gui/'+uid+'/'+label]);
  } else if (mode==='uninstall') {
    if(system==='linux') run('systemctl',['--user','disable','--now',service+'.service']);
    else run('launchctl',['bootout','gui/'+uid+'/'+label]);
    console.log('Service stopped. Config and sync state retained.');
  } else if (mode==='install') {
    const parts=[];
    for await(const chunk of process.stdin) parts.push(chunk);
    const lines=Buffer.concat(parts).toString('utf8').split('\n');
    if(lines.length!==8 || lines.at(-1)!=='') throw Error('expected setup input from setup.sh');
    const keys=['CPAMP_HOST','CPAMP_ADMIN_KEY','CPAMP_CLIENT_API_KEY','AGY_ACCOUNT_EMAIL','AGY_DB_DIRS','AGY_SINCE','CPAMP_CLIENT_API_KEY_HASH'];
    const data=Object.fromEntries(keys.map((k,i)=>[k,lines[i]]).filter(([,v])=>v!==''));
    const c=config(data);
    if (!c.dirs.some(existsSync)) throw Error('no AGY directory found; supply the absolute conversation directory');
    // Persist the attribution hash, never the real CPA client key.
    delete data.CPAMP_CLIENT_API_KEY;
    data.CPAMP_CLIENT_API_KEY_HASH=c.apiHash;
    setupSecret(root);
    setupSecret(app);
    for(const name of ['sync.mjs','metadata.mjs']) {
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
    console.log('Installed and started. To check it, run: bash setup.sh status');
  } else throw Error('usage: bash setup.sh [status|uninstall]');
} catch(e) { console.error('Setup: '+e.message);process.exitCode=1; }
