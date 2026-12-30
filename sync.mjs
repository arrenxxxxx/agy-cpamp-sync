#!/usr/bin/env node
import { tr, language } from './i18n.mjs';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checkPanel, importPath, resolvePanel } from './cpamp.mjs';
import { reporter } from './status.mjs';
import { parseStepMeta, parseGenMeta, hasTokens, extractReasoningEffort } from './metadata.mjs';

const sha = (s) => createHash('sha256').update(s).digest('hex');
function uuid(s) {
  const h = sha(s);
  return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'a'+h.slice(17,20),h.slice(20,32)].join('-');
}
const userRoot = join(homedir(), '.config', 'agy-cpamp-sync');
const defaults = [join(homedir(), '.gemini', 'antigravity-cli', 'conversations'), join(homedir(), '.gemini', 'antigravity', 'conversations')];
const log = (line) => console.log(new Date().toISOString(), line);
const localHTTP = new Set(['localhost','127.0.0.1','[::1]']);
function positiveInt(v, fallback, min, max) {
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw Error('interval must be 30–3600 seconds');
  return n;
}
function privateMode(path) {
  const st = lstatSync(path);
  if (!st.isFile() || st.isSymbolicLink()) throw Error('config must be a regular file');
  if (platform() !== 'win32' && (st.mode & 0o077)) throw Error('config must have mode 600');
}
export function config(env, dry = false) {
  const data = {};
  let host;
  if (!dry || env.CPAMP_HOST) {
    try { host = new URL(env.CPAMP_HOST); } catch { throw Error('CPAMP_HOST must be an explicit HTTPS URL'); }
    if ((host.protocol !== 'https:' && !(host.protocol === 'http:' && localHTTP.has(host.hostname))) ||
        host.username || host.password || host.href.includes('?') || host.href.includes('#')) throw Error('use HTTPS, or HTTP on loopback only; no URL credentials, query, or fragment');
    // Keep the original URL as the dedup identity across a server-side upgrade.
    host.pathname = host.pathname.replace(/\/+$/, '') + importPath;
    if (env.CPAMP_ADMIN_PREFIX) {
      if (!/^\/[\w-]+$/.test(env.CPAMP_ADMIN_PREFIX)) throw Error('invalid CPAMP_ADMIN_PREFIX');
      data.adminPrefix = env.CPAMP_ADMIN_PREFIX;
    }
  }
  data.url = host?.href || '';
  data.key = env.CPAMP_ADMIN_KEY || '';
  data.apiHash = (env.CPAMP_CLIENT_API_KEY_HASH || (env.CPAMP_CLIENT_API_KEY ? sha(env.CPAMP_CLIENT_API_KEY) : '')).toLowerCase();
  data.email = (env.AGY_ACCOUNT_EMAIL || '').trim();
  if (!dry && !data.key) throw Error('missing CPAMP_ADMIN_KEY');
  if ((!dry || data.apiHash) && !/^[a-f0-9]{64}$/.test(data.apiHash)) throw Error('set CPAMP_CLIENT_API_KEY or its 64-hex SHA-256');
  if ((!dry || data.email) && !/^[^\s@/\\]+@[^\s@/\\]+\.[^\s@/\\]+$/.test(data.email)) throw Error('set a valid AGY_ACCOUNT_EMAIL');
  if (data.email.length > 160 || /[\u0000-\u001f\u007f]/.test(data.email)) throw Error('invalid AGY account label');
  data.dirs = env.AGY_DB_DIRS ? env.AGY_DB_DIRS.split(platform()==='win32'?';':':').filter(Boolean).map(p=>p.startsWith('~/')?join(homedir(),p.slice(2)):p) : defaults;
  if (!data.dirs.length || data.dirs.some(p=>!isAbsolute(p))) throw Error('AGY_DB_DIRS must contain absolute paths');
  data.since = env.AGY_SINCE || '';
  if (data.since) {
    const ms = Date.parse(data.since + 'T00:00:00.000Z');
    if (!/^\d{4}-\d\d-\d\d$/.test(data.since) || !Number.isFinite(ms) || new Date(ms).toISOString().slice(0,10)!==data.since) throw Error('AGY_SINCE must be YYYY-MM-DD (UTC)');
    data.sinceMs = ms;
  } else data.sinceMs = 0;
  data.interval = positiveInt(env.SYNC_INTERVAL_SECONDS, 120, 30, 3600);
  data.scope = sha(JSON.stringify([data.url,data.apiHash,data.email,data.since]));
  return data;
}

function safeModel(value) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_.: -]{0,127}$/.test(value || '') ? value : '';
}
// Numeric IDs are a fallback for missing names, never a reasoning level.
const modelIds = new Map([
  [1525,'gemini-4-hydrogen'], [1532,'gemini-4-neon'],
  [1533,'gemini-4-neon'], [1534,'gemini-4-neon'],
  [1401,'claude-opus-5.5'], [1402,'claude-opus-5.5'],
]);
function knownModel(value) {
  const name = value.toLowerCase().replace(/[ _]+/g,'-');
  const gemini = /^(gemini-4-(?:neon|hydrogen|carbon))(?:-[a-z0-9]+)*$/.exec(name);
  if (gemini) return gemini[1];
  const claude = /^claude-(opus|sonnet)-5[.-]5(?:-[a-z0-9]+)*$/.exec(name);
  if (claude) return 'claude-'+claude[1]+'-5.5';
  const placeholder = /^model-placeholder-m(\d+)$/.exec(name);
  return placeholder ? modelIds.get(1000+Number(placeholder[1])) : undefined;
}
function modelName(value) {
  return knownModel(value) || value.replace(/-(?:tiered-)?(minimal|low|medium|high|extra|xhigh|max)$/i,'');
}
function toEvent(c, session, idx, g, linked) {
  if (linked.some(s=>s.status===2)) return null;
  const sorted = [...linked].sort((a,b)=>a.idx-b.idx);
  const step = sorted.find(s=>hasTokens(s.usage)) || sorted[0];
  const u = hasTokens(g.usage) ? g.usage : step?.usage;
  if (!hasTokens(u)) return null;
  const ts = sorted.find(s=>s.startMs>0)?.startMs || g.genTsMs;
  if (!ts || ts < c.sinceMs) return null;
  const ttft = g.ttftMs || (step?.startMs && step.firstMs>=step.startMs ? step.firstMs-step.startMs : 0);
  const latency = Math.max(ttft, g.ttftMs+g.streamMs || (step?.startMs && step.endMs>=step.startMs ? step.endMs-step.startMs : 0));
  const rawServed = safeModel(g.servedModel) || safeModel(g.fallbackModel);
  const rawAsked = safeModel(g.requestedModel);
  // Only allow known model families from free-form display labels.
  const model = modelName(rawServed) || knownModel(g.displayName.split('(')[0].trim())
    || modelIds.get(u.modelId || g.modelId) || modelName(rawAsked) || 'unknown';
  const input = u.input+u.cacheRead+u.cacheCreation;
  const output = Math.max(u.output, u.reasoning+u.text);
  if (!Number.isSafeInteger(input+output)) return null;
  const original = u.responseId || step?.usage?.responseId || g.genUuid || uuid('agy-req:'+session+':'+idx);
  // Keep prototype event hashes compatible; opaque IDs below do not disclose source conversation IDs.
  const eventHash = sha('antigravity|'+c.apiHash+'|'+session+'|'+idx+'|'+original);
  const path = '/v1beta/models/'+encodeURIComponent(model)+':streamGenerateContent';
  const effort = extractReasoningEffort(g.displayName,rawAsked,rawServed);
  return {
    request_id: uuid('agy-cpamp:'+eventHash), event_hash:eventHash,
    timestamp_ms:ts, timestamp:new Date(ts).toISOString(),
    provider:'antigravity', executor_type:'AntigravityExecutor', model, analytics_model:model,
    requested_model:modelName(rawAsked)||model, resolved_model:model, response_model:model,
    generate:true, stream:true, method:'POST', path, endpoint:'POST '+path,
    auth_type:'oauth', auth_index:sha('antigravity-auth:'+c.email).slice(0,16),
    source:'antigravity-local', source_hash:sha(c.email), api_key_hash:c.apiHash,
    account_snapshot:c.email, auth_label_snapshot:c.email,
    auth_provider_snapshot:'antigravity', auth_account_id_snapshot:uuid('antigravity-account:'+c.email),
    auth_snapshot_at_ms:ts+latency, ...(effort?{reasoning_effort:effort}:{}),
    input_tokens:input, output_tokens:output, reasoning_tokens:u.reasoning,
    cached_tokens:u.cacheRead, cache_read_tokens:u.cacheRead, cache_creation_tokens:u.cacheCreation,
    total_tokens:input+output, latency_ms:latency, ttft_ms:ttft,
    failed:false, fail_status_code:200, created_at_ms:ts+latency, derived_cache_input_mode:'included_in_input',
  };
}
function sig(path) {
  const files = [path, path+'-wal'].map((p,i)=>{
    try {
      const s = statSync(p);
      return [s.ino,s.size,s.mtimeMs,s.ctimeMs];
    } catch(e) {
      if (i===1 && e.code==='ENOENT') return null;
      throw e;
    }
  });
  return { stamp:JSON.stringify(files), mtime:Math.max(files[0][2],files[1]?.[2]||0) };
}
// Node 22.13 can finalize temporary SQLite statements while their iterators
// are still live. Page synchronously inside the read transaction instead.
function* generationRows(db) {
  const first = db.prepare('SELECT idx,data FROM gen_metadata ORDER BY idx LIMIT 256');
  const next = db.prepare('SELECT idx,data FROM gen_metadata WHERE idx>? ORDER BY idx LIMIT 256');
  let rows = first.all();
  while (rows.length) {
    yield* rows;
    if (rows.length < 256) break;
    rows = next.all(rows.at(-1).idx);
  }
}
function* readEvents(db, path, c, seen) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('gen_metadata','steps','trajectory_meta')").all().map(r=>r.name));
  if (!tables.has('gen_metadata')) throw Error('unsupported database schema');
  const meta = tables.has('trajectory_meta') ? db.prepare('SELECT trajectory_id, cascade_id FROM trajectory_meta LIMIT 1').get() : null;
  const session = meta?.trajectory_id || meta?.cascade_id || basename(path,'.db');
  const byIdx = new Map(), byGen = new Map();
  if (tables.has('steps')) {
    for (const r of db.prepare('SELECT idx,status,metadata FROM steps ORDER BY idx').all()) {
      const item = { idx:r.idx,status:r.status,...parseStepMeta(r.metadata) };
      byIdx.set(r.idx,item);
      if (item.genIdx!==null) {
        if (!byGen.has(item.genIdx)) byGen.set(item.genIdx,[]);
        byGen.get(item.genIdx).push(item);
      }
    }
  }
  for (const r of generationRows(db)) {
    if (!r.data) continue;
    const g = parseGenMeta(r.data);
    const linked = byGen.get(r.idx) || g.stepIndices.map(i=>byIdx.get(i)).filter(Boolean);
    if (!linked.length && g.lastStepIndex!==null) {
      const fallback = byIdx.get(g.lastStepIndex+1)||byIdx.get(g.lastStepIndex);
      if (fallback) linked.push(fallback);
    }
    const event=toEvent(c,session,r.idx,g,linked);
    if (event && !seen(event.event_hash)) yield event;
  }
}
async function upload(c, events) {
  let response;
  try {
    response = await fetch(c.url,{
      method:'POST', redirect:'error', signal:AbortSignal.timeout(20_000),
      headers:{Authorization:'Bearer '+c.key,'Content-Type':'application/x-ndjson','Accept':'application/json'},
      body:events.map(e=>JSON.stringify(e)).join('\n')+'\n',
    });
  } catch { throw Error('CPAMP connection failed or timed out (redirects disabled)'); }
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('CPAMP import HTTP '+response.status);
  }
  let ack;
  try { ack = await response.json(); } catch { throw Error('CPAMP returned an invalid import receipt'); }
  if (ack?.failed!==0 || ack?.unsupported!==0 || ack?.total!==events.length ||
      !Number.isSafeInteger(ack.added) || !Number.isSafeInteger(ack.skipped) ||
      ack.added<0 || ack.skipped<0 || ack.added+ack.skipped!==events.length) {
    throw Error('CPAMP did not acknowledge the full batch; local state not advanced');
  }
  return ack;
}
const emptyStats = () => ({scanned:0,unchanged:0,active:0,pending:0,added:0,duplicates:0,unreadable:0});
export async function scan(c,{
  dry=false,statePath,grace=15_000,stats=emptyStats(),useFileCache=platform()!=='win32',
}={}) {
  // Setup and service management only need config(), not the SQLite runtime.
  const { DatabaseSync } = await import('node:sqlite');
  let state, target;

  try {
    if (!dry) {
      mkdirSync(dirname(statePath),{recursive:true,mode:0o700});
      if (!existsSync(statePath)) writeFileSync(statePath,'',{mode:0o600,flag:'ax'});
      privateMode(statePath);
      state = new DatabaseSync(statePath);
      state.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS sent (scope TEXT, hash TEXT, PRIMARY KEY(scope,hash)) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS files (scope TEXT, path TEXT, stamp TEXT, PRIMARY KEY(scope,path)) WITHOUT ROWID;');
    } else if (statePath && existsSync(statePath)) {
      privateMode(statePath);
      state = new DatabaseSync(statePath,{readOnly:true});
      state.exec('PRAGMA busy_timeout=5000');
    }
    const hasTable = (name) => state?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
    const exists = hasTable('sent') ? state.prepare('SELECT 1 FROM sent WHERE scope=? AND hash=?') : null;
    const mark = !dry ? state.prepare('INSERT OR IGNORE INTO sent VALUES (?,?)') : null;
    // Windows file metadata can remain unchanged while SQLite still has write handles open.
    // On Windows always read the quiet databases and trust event acknowledgements, not a cached file stamp.
    // The format prefix invalidates stamps from older scanners without touching confirmed event IDs.
    const cachePrefix = 'scan-v2:';
    const getStamp = useFileCache && hasTable('files') ? state.prepare('SELECT stamp FROM files WHERE scope=? AND path=?') : null;
    const putStamp = !dry && useFileCache ? state.prepare('INSERT OR REPLACE INTO files VALUES (?,?,?)') : null;
    const previewSeen = dry ? new Set() : null;
    const groups = dry ? new Map() : null;
    const dirs = [...new Set(c.dirs)].filter(existsSync);
    if (!dirs.length) throw Error('no AGY conversation directory found; set AGY_DB_DIRS');
    for (const dir of dirs) for (const entry of readdirSync(dir,{withFileTypes:true})) {
      if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
      const path = join(dir,entry.name);
      let snapshot, db, uploadError;
      try {
        snapshot = sig(path);
        if (Date.now()-snapshot.mtime<grace) { stats.active++; continue; }
        if (getStamp?.get(c.scope,path)?.stamp===cachePrefix+snapshot.stamp) { stats.unchanged++; continue; }
        db = new DatabaseSync(path,{readOnly:true,allowExtension:false,enableDoubleQuotedStringLiterals:false});
        db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250; BEGIN');
        stats.scanned++;
        let batch=[];
        async function send() {
          if (!batch.length || dry) return;
          try {
            target ??= await resolvePanel(c);
            const ack = await upload({url:target.url,key:c.key},batch);
            stats.added+=ack.added;
            stats.duplicates+=ack.skipped;
            stats.ackAt=Date.now();
            state.exec('BEGIN IMMEDIATE');
            try {
              for (const e of batch) mark.run(c.scope,e.event_hash);
              state.exec('COMMIT');
            } catch(e) { state.exec('ROLLBACK'); throw e; }
            batch=[];
          } catch(e) { uploadError=e; throw e; }
        }
        for (const event of readEvents(db,path,c,h=>Boolean(previewSeen?.has(h) || exists?.get(c.scope,h)))) {
          stats.pending++;
          if (dry) {
            previewSeen.add(event.event_hash);
            const effort = event.reasoning_effort ?? null;
            const key = JSON.stringify([event.model,effort]);
            const group = groups.get(key);
            if (group) group.count++;
            else groups.set(key,{model:event.model,reasoning_effort:effort,count:1});
          } else batch.push(event);
          if (batch.length>=100) await send();
        }
        await send();
        if (putStamp && snapshot.stamp===sig(path).stamp) putStamp.run(c.scope,path,cachePrefix+snapshot.stamp);
      } catch(e) {
        if (uploadError) throw uploadError;
        stats.unreadable++;
      } finally { db?.close(); }
    }
    if (groups) stats.groups = [...groups.values()].sort((a,b)=>b.count-a.count || a.model.localeCompare(b.model,'en') || (a.reasoning_effort??'').localeCompare(b.reasoning_effort??'','en'));
    return stats;
  } finally { state?.close(); }
}
const zhErrors = {
  "interval must be 30–3600 seconds":"同步间隔须为 30–3600 秒",
  "config must be a regular file":"配置必须为普通文件",
  "config must have mode 600":"配置文件权限须为 600",
  "CPAMP_HOST must be an explicit HTTPS URL":"CPAMP_HOST 必须是完整的 HTTPS 网址",
  "use HTTPS, or HTTP on loopback only; no URL credentials, query, or fragment":"请使用 HTTPS（仅本机回环允许 HTTP），网址不能含登录信息、查询参数或片段",
  "missing CPAMP_ADMIN_KEY":"缺少 CPAMP_ADMIN_KEY",
  "set CPAMP_CLIENT_API_KEY or its 64-hex SHA-256":"请设置 CPAMP_CLIENT_API_KEY 或其 64 位十六进制 SHA-256",
  "set a valid AGY_ACCOUNT_EMAIL":"请填写有效的 AGY_ACCOUNT_EMAIL",
  "invalid AGY account label":"AGY 账号标识无效",
  "AGY_DB_DIRS must contain absolute paths":"AGY_DB_DIRS 必须使用绝对路径",
  "AGY_SINCE must be YYYY-MM-DD (UTC)":"AGY_SINCE 必须为 YYYY-MM-DD（UTC）",
  "no AGY conversation directory found; set AGY_DB_DIRS":"找不到 AGY 对话目录，请设置 AGY_DB_DIRS",
  "CPAMP connection failed or timed out (redirects disabled)":"连接 CPAMP 失败或超时（不跟随重定向）",
  "CPAMP returned an invalid import receipt":"CPAMP 返回的导入回执无效",
  "CPAMP did not acknowledge the full batch; local state not advanced":"CPAMP 未确认整批数据，未更新本地去重状态",
  "specified config file not found":"找不到指定的配置文件"
};
export function displayError(error) {
  if (error.message==='CPAMP probe invalid') return tr('未识别 CPAMP 管理接口，请检查面板地址和 v2 管理前缀。','CPAMP API not recognized. Check the dashboard URL and v2 admin prefix.');
  const probe=/^CPAMP probe HTTP (\d{3})$/.exec(error.message);
  if (probe) {
    const hint = ['401','403'].includes(probe[1]) ? tr('，请检查管理 Key 和权限。','. Check the admin key and permissions.') : '';
    return tr('CPAMP 连接测试失败，HTTP ','CPAMP check failed, HTTP ')+probe[1]+hint;
  }
  if (language()!=='zh') return error.message;
  const http=/^CPAMP import HTTP (\d{3})$/.exec(error.message);
  return http ? 'CPAMP 导入失败：HTTP '+http[1] : Object.hasOwn(zhErrors,error.message) ? zhErrors[error.message] : error.message;
}
async function main() {
  const { values:v } = parseArgs({ options:{
    config:{type:'string'}, state:{type:'string'}, preview:{type:'boolean'}, 'dry-run':{type:'boolean'},
    check:{type:'boolean'}, watch:{type:'boolean'}, help:{type:'boolean'},
  }});
  const preview = v.preview || v['dry-run'];
  if (v.help) return console.log(tr("用法：node sync.mjs [--check | --preview | --watch] [--config FILE] [--state FILE]\n不带参数时上报一次。预览不联网、不写状态。","Usage: node sync.mjs [--check | --preview | --watch] [--config FILE] [--state FILE]\nWith no flags: run one upload pass. Preview makes no requests and writes no state."));
  if (v.check && (v.watch || preview)) throw Error('use --check alone');
  if (v.watch && preview) throw Error('use --preview without --watch');
  const configPath=resolve(v.config||join(userRoot,'config.json'));
  let file={};
  if (existsSync(configPath)) { privateMode(configPath); file=JSON.parse(readFileSync(configPath,'utf8')); }
  else if (v.config) throw Error('specified config file not found');
  const c = config({...file,...process.env},preview);
  if (v.check) return console.log(await checkPanel(c));
  let stopped=false, timer, wake;
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>{stopped=true;clearTimeout(timer);wake?.();});
  const statePath = resolve(v.state||join(dirname(configPath),'state.sqlite'));
  const report = v.watch ? reporter(statePath+'.status.json',c.scope) : null;
  let wait=c.interval;
  do {
    const stats = emptyStats();
    let failure;
    report?.start();
    try {
      await scan(c,{dry:preview,statePath,stats});
      if (!v.watch && process.stdout.isTTY) {
        if (preview) {
          console.log(tr('预览：本轮待发送 '+stats.pending+' 条（按本地去重，未联网）。','Preview: '+stats.pending+' locally pending records. No requests sent.'));
          for (const group of stats.groups) {
            const effort = group.reasoning_effort ?? tr('未记录','not recorded');
            console.log('  '+group.model+' / '+effort+': '+group.count);
          }
        }
        else if (stats.added || stats.duplicates) console.log(tr('上报完成：新增 '+stats.added+' 条，重复 '+stats.duplicates+' 条。','Sync complete: '+stats.added+' added, '+stats.duplicates+' duplicates.'));
        else if (!stats.active && !stats.unreadable) console.log(tr('没有新增用量。','No new usage.'));
        if (stats.active) console.log(tr('本轮暂跳过 '+stats.active+' 个最近写入的数据库，稍后可重试。','Deferred '+stats.active+' recently written databases; retry later.'));
        if (stats.unreadable) console.error(tr('有 '+stats.unreadable+' 个数据库无法读取。',stats.unreadable+' databases could not be read.'));
      } else if (!v.watch || stats.pending || stats.unreadable) log(JSON.stringify(stats));
      if (!v.watch && stats.unreadable) process.exitCode=2;
      wait=c.interval;
    } catch(e) {
      if (!v.watch) throw e;
      failure=e;
      log(displayError(e));
      wait=Math.min(3600,wait*2);
    }
    report?.finish(stats,failure,stopped ? 0 : wait);
    if (v.watch && !stopped) await new Promise(r=>{wake=r;timer=setTimeout(r,wait*1000);});
  } while (v.watch && !stopped);
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  main().catch(e=>{console.error('AGY Sync: '+displayError(e));process.exitCode=1;});
}
