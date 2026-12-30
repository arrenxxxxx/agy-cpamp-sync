#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { unlinkSync, readFileSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, platform, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tr } from './i18n.mjs';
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
const hasManager=['linux','darwin'].includes(system);
const installedStartup=()=>hasManager && existsSync(system==='linux' ? unit : plist);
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
function probe() {
    if (!hasManager) return {code:'absent', running:false};
    const opts = {encoding:'utf8',timeout:5000};
    const serviceState = system==='linux'
      ? spawnSync('systemctl',['--user','show',service+'.service','--property=LoadState,ActiveState,MainPID'],opts)
      : spawnSync('launchctl',['print','gui/'+uid+'/'+label],opts);
    return serviceInfo(system,serviceState);
}

function removeStartup() {
  if (!hasManager) return;
  const entry=system==='linux' ? unit : plist;
  const present=existsSync(entry);
  const current=probe();
  if (!present && (current.code==='absent' || current.code==='unknown' && !existsSync(join(app,'sync.mjs')))) return;
  if (current.code==='unknown') throw Error(tr('无法确认后台服务状态，未移除启动项','Cannot verify background service state; the startup entry was not removed'));
  if (system==='linux') {
    if (present || current.code!=='absent') run('systemctl',['--user','disable','--now',service+'.service']);
    if (present) unlinkSync(entry);
    run('systemctl',['--user','daemon-reload']);
  } else {
    if (current.code!=='absent') run('launchctl',['bootout','gui/'+uid+'/'+label]);
    if (present) unlinkSync(entry);
  }
}

const scripts=['i18n.mjs','status.mjs','metadata.mjs','cpamp.mjs','sync.mjs'];
function update() {
  for (const path of [root,app]) {
    if (!existsSync(path) || !lstatSync(path).isDirectory()) throw Error(tr("未找到本机安装，请先运行 setup","Local background installation not found. Run setup first."));
  }
  if (!existsSync(cfg) || !existsSync(join(app,'sync.mjs'))) throw Error(tr("安装或配置缺失，请先运行 setup","Installation or configuration missing. Run setup first."));
  const file=lstatSync(cfg);
  if (!file.isFile() || (file.mode & 0o077)) throw Error(tr("请检查配置文件类型及权限（0600）","Check the config file type and permissions (0600)."));
  try { config(JSON.parse(readFileSync(cfg,'utf8'))); }
  catch { throw Error(tr("现有配置无效，未修改文件。请运行 setup 修复配置","Existing config is invalid. Nothing changed. Run setup to fix it.")); }

  // Read all inputs before changing anything. Replace the entry point last.
  const changes=[];
  for (const name of scripts) {
    const path=join(app,name);
    const next=readFileSync(join(here,name));
    const old=existsSync(path) ? readFileSync(path) : null;
    if (!old || !next.equals(old)) changes.push({path,next,old});
  }
  if (!changes.length) return console.log(tr("  ✓ 后台程序已是当前版本，无需重启。","  ✓ The background program is up to date. No restart needed."));
  const serviceState=probe();
  if (serviceState.code==='unknown') throw Error(tr("无法确认服务状态，未修改文件","Could not verify service state. No files changed."));
  const updated=[];
  try {
    for (const item of changes) {
      atomic(item.path,item.next);
      updated.push(item);
    }
    if (serviceState.running) {
      if (system==='linux') run('systemctl',['--user','try-restart',service+'.service']);
      else run('launchctl',['kickstart','-k','gui/'+uid+'/'+label]);
    }
  } catch (err) {
    for (const {path,old} of updated.reverse()) {
      if (old===null) unlinkSync(path);
      else atomic(path,old);
    }
    throw Error(tr("更新失败，已恢复原程序文件。请用 status 检查服务状态","Update failed. Original program files restored. Check the service with status."));
  }
  console.log(tr("  ✓ 已更新后台程序，配置和增量状态保留。","  ✓ Background program updated. Config and dedup state retained. ")+
    (serviceState.running ? tr("已请求重启，启动后立即扫描。","Restart requested; it scans on startup.") : tr("未启动服务。","Service not started.")));
}

const argv=[process.execPath,join(app,'sync.mjs'),'--watch','--config',cfg,'--state',state];
try {
  const mode=process.argv[2];
  if (uid===0) throw Error(tr("请以正常 AGY 用户运行，不要使用 root","run setup as the normal AGY user, not root"));
  if (mode==='status') {
    let c;
    try {
      const file=lstatSync(cfg);
      if (file.isFile() && (system==='win32' || !(file.mode & 0o077))) c=config(JSON.parse(readFileSync(cfg,'utf8')));
    } catch { /* Missing and invalid configurations are shown without exposing file contents. */ }
    const legacy = existsSync(join(app,'sync.mjs')) && !existsSync(join(app,'status.mjs'));
    const report = c && !legacy ? readReport(state+'.status.json',c.scope) : null;
    console.log(panel(probe(),c,report,legacy,process.stdout.isTTY && !('NO_COLOR' in process.env)));
  } else if (mode==='update') {
    if (existsSync(cfg) && (!hasManager || !existsSync(join(app,'sync.mjs')))) {
      console.log(tr('  手动模式无需更新后台。使用 npx --yes agy-cpamp-sync@latest sync 即可。','  Manual sync needs no background update. Use npx --yes agy-cpamp-sync@latest sync.'));
    } else update();
  } else if (mode==='uninstall') {
    removeStartup();
    console.log(tr('  已移除后台启动项（如有）。配置和去重状态已保留。','  Background startup entry removed (if present). Config and dedup state retained.'));
  } else if (mode==='install') {
    const selection=await wizard(cfg,state,{automatic:hasManager,hasStartup:installedStartup()});
    if (!selection) process.exit(0);
    const {data, mode: selectedMode}=selection;
    const c=config(data);
    if (!c.dirs.some(existsSync)) throw Error(tr("未找到 AGY 目录；请填写对话目录的绝对路径","no AGY directory found; supply the absolute conversation directory"));
    setupSecret(root);
    if (selectedMode==='manual') {
      removeStartup();
      atomic(cfg,JSON.stringify(data,null,2)+'\n');
      console.log(tr('\n  ✓ 配置已保存，未上报，也不会在后台运行。','\n  ✓ Config saved. Nothing uploaded and no background service runs.'));
      console.log(tr('  上报一次：','  Upload once: ')+ 'npx --yes agy-cpamp-sync sync');
      console.log(tr('  只预览，不上报：','  Preview only: ')+ 'npx --yes agy-cpamp-sync preview');
    } else {
      setupSecret(app);
      for(const name of scripts) {
        const from=resolve(here,name),to=resolve(app,name);
        if(from!==to) copyFileSync(from,to);
      }
      atomic(cfg,JSON.stringify(data,null,2)+'\n');
      if(system==='linux') {
        atomic(unit,'[Unit]\nDescription=AGY CPAMP usage sync\nAfter=network-online.target\n\n[Service]\nType=simple\nExecStart='+argv.map(sys).join(' ')+'\nRestart=on-failure\nRestartSec=30\nUMask=0077\n\n[Install]\nWantedBy=default.target\n');
        run('systemctl',['--user','daemon-reload']);
        run('systemctl',['--user','enable',service+'.service']);
        run('systemctl',['--user','restart',service+'.service']);
      } else {
        const before=probe();
        if (before.code==='unknown') throw Error(tr('无法确认后台服务状态','Cannot verify background service state'));
        if (before.code!=='absent') run('launchctl',['bootout','gui/'+uid+'/'+label]);
        atomic(plist,'<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>'+
          '<key>Label</key><string>'+label+'</string><key>ProgramArguments</key><array>'+
          argv.map(x=>'<string>'+xml(x)+'</string>').join('')+'</array>'+
          '<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer>'+
          '</dict></plist>\n');
        run('launchctl',['enable','gui/'+uid+'/'+label]);
        run('launchctl',['bootstrap','gui/'+uid,plist]);
      }
      console.log(tr('\n  ✓ 已启动自动上报，立即扫描并每 '+c.interval+' 秒检查增量。\n  查看状态  ','\n  ✓ Automatic sync started. It scans now and checks every '+c.interval+' seconds.\n  View status: ')+'npx --yes agy-cpamp-sync status');
    }
  } else throw Error('usage: bash setup.sh [update|status|uninstall]');
} catch(e) { console.error('Setup: '+e.message);process.exitCode=1; }
