import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

// Persist only counters, times and bounded diagnostics. Exceptions can contain
// file paths, URLs and response bodies, so never serialize their raw messages.
export function failureReason(error) {
  const message = error?.message || '';
  const http = /^CPAMP import HTTP (\d{3})$/.exec(message);
  if (http) {
    const hint = {401:'检查管理 Key',403:'检查导入权限',404:'检查管理面板地址',429:'请求受限'}[http[1]];
    return 'HTTP '+http[1]+(hint ? ' · '+hint : '');
  }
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
    return {label:'未加载', running:false};
  }
  if (result.status !== 0 || !state) return {label:'无法查询服务管理器',running:false};
  const running = state === (mac ? 'running' : 'active') && pid > 0;
  const label = running ? '运行中' : state === 'failed' ? '启动失败' :
    ['waiting','activating','spawn scheduled'].includes(state) ? '等待启动' : '未运行';
  return {label, running, pid};
}

const clean = text => String(text).replace(/[\x00-\x1f\x7f-\x9f]/g,'');
const time = ms => ms ? new Date(ms).toLocaleString('sv-SE',{hour12:false}) : '暂无记录';
const counts = row => '新增 '+row.added+'  ·  重复 '+row.duplicates;
export function panel(service, c, report, legacy, color=false) {
  const paint = (code,s) => color ? '\x1b['+code+'m'+s+'\x1b[0m' : s;
  const last = report?.last;
  const current = service.running && report?.pid === service.pid;
  const active = current && report.started;
  const live = current && report.next;
  const next = !service.running ? '无运行计划' : active ? '本轮结束后安排' :
    live ? time(live)+(live < Date.now() ? '  ·  已到计划时间' : '') : '暂无记录';
  const result = !last ? '' : last.reason ? '  ·  异常' :
    last.added || last.duplicates ? '  ·  已确认' : '  ·  无新增';
  const lines = [
    '\n  '+paint('1;36','AGY → CPAMP')+'    '+paint(service.running?'32':'33','● '+service.label)+
      (service.running?'  PID '+service.pid:''),
    '\n  '+paint('1','同步记录 · 本地时间'),
    '  最近扫描    '+time(last?.at)+result,
    '  上轮数量    '+(last ? counts(last)+'  ·  无法读取 '+last.unreadable+' 个库' : '暂无记录'),
    '  最近上报    '+(report?.upload ? time(report.upload.at)+'  ·  '+counts(report.upload) : '暂无记录'),
    '  失败原因    '+(last?.reason ? paint('33',last.reason) : last ? '无' : '暂无记录'),
    '  下次同步    '+next,
  ];
  if (active) lines.push('  正在扫描    '+time(active)+' 开始');
  if (report?.failure && !last?.reason) lines.push('  上次异常    '+time(report.failure.at)+'  ·  '+report.failure.reason);
  if (legacy) lines.push(paint('33','  旧版后台未记录同步状态。运行 npx agy-cpamp-sync@latest update 沿用原配置升级。运行中的服务会重启并立即扫描。'));
  else if (service.running && !current) lines.push('  暂无当前进程的状态记录。');
  lines.push('\n  '+paint('1','配置摘要'));
  if (c) {
    lines.push('  管理面板    '+new URL(c.url).origin,
      '  归属账号    '+clean(c.email).replace(/^(.).*@/u,'$1***@'),
      '  回填范围    '+(c.since ? c.since+' 00:00 UTC 起' : '全部历史记录'),
      '  同步间隔    '+c.interval+' 秒',
      '  数据目录    '+c.dirs.map(clean).join('\n              '));
  } else lines.push('  未找到有效配置，请检查配置文件和权限。');
  lines.push('  配置文件    ~/.config/agy-cpamp-sync/config.json\n');
  return lines.join('\n');
}
