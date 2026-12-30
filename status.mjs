import { tr } from './i18n.mjs';
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

// Persist only counters, times and bounded diagnostics. Exceptions can contain
// file paths, URLs and response bodies, so never serialize their raw messages.
export function failureReason(error) {
  const message = error?.message || '';
  const http = /^CPAMP (?:import|probe) HTTP (\d{3})$/.exec(message);
  if (http) {
    const hint = {401:'检查管理 Key',403:'检查导入权限',404:'检查管理面板地址',429:'请求受限'}[http[1]];
    return 'HTTP '+http[1]+(hint ? ' · '+hint : '');
  }
  if (message==='CPAMP probe invalid') return '检查面板地址和 v2 管理前缀';
  if (message.startsWith('CPAMP connection')) return '连接失败或超时，请检查网络与地址';
  if (message.startsWith('CPAMP returned')) return '导入回执格式无效';
  if (message.startsWith('CPAMP did not')) return '部分记录未获确认，将重试';
  if (message.startsWith('no AGY conversation')) return '未找到 AGY 数据库目录';
  if (['EACCES','EPERM'].includes(error?.code)) return '本地文件访问受限';
  return '同步失败，请检查本地数据库与配置';
}

export function readReport(path, scope) {
  try {
    const data = JSON.parse(readFileSync(path,'utf8'));
    if (data?.version === 1 && data.scope === scope) return data;
  } catch { /* Missing or interrupted status writes must not block sync. */ }
  return null;
}

export function reporter(path, scope) {
  const previous = readReport(path,scope);
  const data = {version:1, scope, pid:process.pid, last:previous?.last,
    upload:previous?.upload, failure:previous?.failure};
  function save() {
    try {
      const tmp = path+'.'+randomUUID()+'.tmp';
      writeFileSync(tmp,JSON.stringify(data)+'\n',{mode:0o600,flag:'wx'});
      renameSync(tmp,path);
    } catch {
      console.error('AGY Sync: cannot update local status file');
    }
  }
  return {
    start() {
      data.started = Date.now();
      data.next = null;
      save();
    },
    finish(stats, error, delay) {
      const at = Date.now();
      const {added,duplicates,unreadable,scanned,active} = stats;
      const reason = error ? failureReason(error) : unreadable ? '部分数据库无法读取，请检查权限或格式' : null;
      data.last = {at,added,duplicates,unreadable,scanned,active,reason};
      if (added || duplicates) data.upload = {at:stats.ackAt || at,added,duplicates};
      if (reason) data.failure = {at,reason};
      data.started = null;
      data.next = delay ? at + delay*1000 : null;
      save();
    },
  };
}

export function serviceInfo(system, result) {
  const text = result.stdout || '';
  const mac = system === 'darwin';
  const state = (mac ? /^\s*state = ([^\r\n]+)/m : /^ActiveState=(\S+)/m).exec(text)?.[1].trim();
  const pid = Number((mac ? /^\s*pid = (\d+)/m : /^MainPID=(\d+)/m).exec(text)?.[1]) || 0;
  if (/^LoadState=not-found$/m.test(text) || (mac && /Could not find service/i.test(result.stderr || ''))) {
    return {code:'absent',label:tr('未加载','Not loaded'),running:false};
  }
  if (result.status !== 0 || !state) return {code:'unknown',label:tr('无法查询服务管理器','Service manager unavailable'),running:false};
  const running = state === (mac ? 'running' : 'active') && pid > 0;
  const code=running ? 'running' : state==='failed' ? 'failed' :
    ['waiting','activating','spawn scheduled'].includes(state) ? 'starting' : 'inactive';
  const label=({running:tr('运行中','Running'),failed:tr('启动失败','Failed'),
    starting:tr('等待启动','Starting'),inactive:tr('未运行','Stopped')})[code];
  return {code,label,running,pid};
}

const clean = text => String(text).replace(/[\x00-\x1f\x7f-\x9f]/g,'');
const time = ms => ms ? new Date(ms).toLocaleString('sv-SE',{hour12:false}) : tr("暂无记录","No record yet");
// Existing status files contain legacy Chinese messages. Keep them readable in either language.
const diagnostics = new Map([
  ['检查管理 Key','check the admin key'], ['检查导入权限','check import permissions'],
  ['检查管理面板地址','check the dashboard URL'], ['请求受限','rate limited'],
  ['连接失败或超时，请检查网络与地址','Connection failed or timed out; check the network and URL'],
  ['导入回执格式无效','Invalid import receipt'], ['部分记录未获确认，将重试','Some records were not acknowledged; will retry'],
  ['未找到 AGY 数据库目录','AGY database directory not found'], ['本地文件访问受限','Local file access denied'],
  ['同步失败，请检查本地数据库与配置','Sync failed; check the local database and config'],
  ['部分数据库无法读取，请检查权限或格式','Some databases could not be read; check permissions and format'],
]);
function explain(reason) {
  if (!reason) return reason;
  const http=/^(HTTP \d{3}) · (.+)$/.exec(reason);
  return http ? http[1]+' · '+tr(http[2],diagnostics.get(http[2]) || http[2]) :
    tr(reason,diagnostics.get(reason) || 'Unknown local error');
}
const counts = row => tr("新增 ","Added ")+row.added+tr("  ·  重复 ","  ·  Duplicates ")+row.duplicates;
export function panel(service, c, report, legacy, color=false) {
  const paint = (code,s) => color ? '\x1b['+code+'m'+s+'\x1b[0m' : s;
  const last = report?.last;
  const current = service.running && report?.pid === service.pid;
  const active = current && report.started;
  const live = current && report.next;
  const next = !service.running ? tr("无运行计划","Not scheduled") : active ? tr("本轮结束后安排","Scheduled after this scan") :
    live ? time(live)+(live < Date.now() ? tr("  ·  已到计划时间","  ·  Due") : '') : tr("暂无记录","No record yet");
  const result = !last ? '' : last.reason ? tr("  ·  异常","  ·  Error") :
    last.added || last.duplicates ? tr("  ·  已确认","  ·  Acknowledged") : tr("  ·  无新增","  ·  No new usage");
  const lines = [
    '\n  '+paint('1;36','AGY → CPAMP')+'    '+paint(service.running?'32':'33','● '+(service.label || tr('未运行','Stopped')))+
      (service.running?'  PID '+service.pid:''),
    '\n  '+paint('1',tr("同步记录 · 本地时间","Sync history · Local time")),
    tr("  最近扫描    ","  Last scan       ")+time(last?.at)+result,
    tr("  上轮数量    ","  Last counts     ")+(last ? counts(last)+tr("  ·  无法读取 ","  ·  Unreadable databases: ")+last.unreadable+tr(" 个库","") : tr("暂无记录","No record yet")),
    tr("  最近上报    ","  Last upload     ")+(report?.upload ? time(report.upload.at)+'  ·  '+counts(report.upload) : tr("暂无记录","No record yet")),
    tr("  失败原因    ","  Last error      ")+(last?.reason ? paint('33',explain(last.reason)) : last ? tr("无","None") : tr("暂无记录","No record yet")),
    tr("  下次同步    ","  Next sync       ")+next,
  ];
  if (active) lines.push(tr("  正在扫描    ","  Scanning        ")+time(active)+tr(" 开始"," started"));
  if (report?.failure && !last?.reason) lines.push(tr("  上次异常    ","  Previous error  ")+time(report.failure.at)+'  ·  '+explain(report.failure.reason));
  if (legacy) lines.push(paint('33',tr("  旧版后台未记录同步状态。运行 npx agy-cpamp-sync@latest update 沿用原配置升级。运行中的服务会重启并立即扫描。","  Old background version does not record status. Run npx agy-cpamp-sync@latest update. A running service restarts and scans immediately.")));
  else if (service.running && !current) lines.push(tr("  暂无当前进程的状态记录。","  No status from the current process yet."));
  lines.push('\n  '+paint('1',tr("配置摘要","Configuration")));
  if (c) {
    lines.push(tr("  管理面板    ","  Dashboard       ")+new URL(c.url).origin,
      tr("  归属账号    ","  Account         ")+clean(c.email).replace(/^(.).*@/u,'$1***@'),
      tr("  回填范围    ","  History from    ")+(c.since ? c.since+tr(" 00:00 UTC 起"," 00:00 UTC") : tr("全部历史记录","All history")),
      tr("  同步间隔    ","  Sync interval   ")+c.interval+tr(" 秒"," seconds"),
      tr("  数据目录    ","  Data directories ")+c.dirs.map(clean).join('\n              '));
  } else lines.push(tr("  未找到有效配置，请检查配置文件和权限。","  No valid configuration. Check the file and its permissions."));
  lines.push(tr('  配置文件    ','  Config file     ')+'~/.config/agy-cpamp-sync/config.json\n');
  return lines.join('\n');
}
