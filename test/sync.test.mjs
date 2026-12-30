import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, existsSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { supportsNode } from '../runtime.mjs';
import { config, scan } from '../sync.mjs';

const now = 1_789_000_000;
const v = (n) => {let x=BigInt(n), a=[];while (x>127n){a.push(Number(x&127n)|128);x>>=7n;}a.push(Number(x));return Buffer.from(a);};
const f=(i,n)=>Buffer.concat([v(i*8),v(n)]);
const b=(i,...p)=>{const data=Buffer.concat(p.map(x=>Buffer.from(x)));return Buffer.concat([v(i*8+2),v(data.length),data]);};
const usage=b(4,f(2,25),f(3,12),f(4,5),f(5,20),f(9,3),b(11,'response-secret-metadata'));
const generation=b(1,usage,b(9,b(4,f(1,now))),b(11,f(2,120000000)),b(12,f(1,1)),b(19,'gemini-fixture-high'),b(21,'Gemini (High)'));
const proto=b(1,generation.subarray(2),b(7,'body sentinel must not be exported'));
const hash=s=>createHash('sha256').update(s).digest('hex');
const env=(url,dir)=>({CPAMP_HOST:url,CPAMP_ADMIN_KEY:'mock-admin-secret',CPAMP_CLIENT_API_KEY:'mock-client-secret',AGY_ACCOUNT_EMAIL:'fixture@example.test',AGY_DB_DIRS:dir});
const reply=(total,added=total,failed=0)=>({format:'usage_service_jsonl',total,added,skipped:total-added,failed,unsupported:0});
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'agy-test-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'input');mkdirSync(dir);const path=join(dir,'fixture.db');
  const db=new DatabaseSync(path);
  db.exec("CREATE TABLE trajectory_meta(trajectory_id TEXT,cascade_id TEXT); INSERT INTO trajectory_meta VALUES('test-session',NULL); CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY,status INTEGER,metadata BLOB,body TEXT);");
  db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(1,proto);
  db.prepare('INSERT INTO steps VALUES (?,?,?,?)').run(1,3,b(20,f(3,1)),'PRIVATE BODY');
  db.close();
  utimesSync(path,new Date(0),new Date(0));
  return {root,dir,path,statePath:join(root,'state.sqlite')};
}
const legacyImport='/v0/management/usage/import';
const sessions=legacyImport+'-sessions?limit=1';
const listSessions=res=>res.writeHead(200,{'content-type':'application/json'}).end('{"total":0,"sessions":[]}');
async function endpoint(t,answer,probe=(req,res)=>req.url===sessions ? listSessions(res) : res.writeHead(404).end()) {
  const calls=[], reads=[];
  const server=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    if (req.method==='GET') {
      reads.push({url:req.url,auth:req.headers.authorization});
      return probe(req,res);
    }
    calls.push({raw,url:req.url,auth:req.headers.authorization});
    answer(req,res,raw);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  return {calls,reads,url:'http://127.0.0.1:'+server.address().port};
}
const run=(args)=>new Promise((r,j)=>{
  const child=spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']});
  let out='',err='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);
  child.on('error',j);child.on('close',code=>r({out,err,code}));
});
test('CLI dry run and upload: privacy, stable hash, token arithmetic, and incremental reread',async t=>{
  const f=fixture(t);
  const ep=await endpoint(t,(req,res)=>res.end(JSON.stringify(reply(1))));
  const cfg=join(f.root,'config.json');writeFileSync(cfg,JSON.stringify(env(ep.url,f.dir)),{mode:0o600});
  const args=[resolve('sync.mjs'),'--config',cfg,'--state',f.statePath];
  const dry=await run([resolve('cli.mjs'),'dry-run',...args.slice(1)]);
  assert.equal(dry.code,0,dry.err);assert.match(dry.out,/"pending":1/);
  assert.equal(ep.calls.length+ep.reads.length,0);assert.equal(existsSync(f.statePath),false);
  const first=await run(args); assert.equal(first.code,0,first.err || first.out);
  const [call]=ep.calls, event=JSON.parse(call.raw);
  assert.equal(call.url,'/v0/management/usage/import');assert.equal(call.auth,'Bearer mock-admin-secret');
  assert.equal(event.event_hash,hash('antigravity|'+hash('mock-client-secret')+'|test-session|1|response-secret-metadata'));
  assert.equal(event.api_key_hash,hash('mock-client-secret'));
  assert.deepEqual([event.model,event.reasoning_effort,event.input_tokens,event.output_tokens,event.reasoning_tokens,event.total_tokens,event.ttft_ms,event.latency_ms],
    ['gemini-fixture','high',50,12,3,62,120,1120]);
  assert.doesNotMatch(call.raw,/PRIVATE BODY|body sentinel|mock-client-secret|test-session|response-secret-metadata|mock-admin-secret/);
  assert.match((await run(args)).out,process.platform==='win32' ? /"scanned":1/ : /"unchanged":1/);
  assert.equal(ep.calls.length,1);
  const stateBefore=readFileSync(f.statePath);
  const previewAfter=await run([resolve('cli.mjs'),'dry-run',...args.slice(1)]);
  assert.equal(previewAfter.code,0,previewAfter.err);
  assert.match(previewAfter.out,/"pending":0/);
  assert.deepEqual(readFileSync(f.statePath),stateBefore);
  assert.equal(ep.calls.length,1);
  const db=new DatabaseSync(f.path);db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(2,proto);db.close();
  const result=await scan(config(env(ep.url,f.dir)),{statePath:f.statePath,grace:-100000});
  assert.equal(result.added,1);assert.equal(ep.calls.length,2);assert.notEqual(JSON.parse(ep.calls[1].raw).event_hash,event.event_hash);
});
test('preview groups multiple models and reasoning levels; dry-run remains an alias',async t=>{
  const data=fixture(t);
  const ep=await endpoint(t,(_req,res)=>res.end(JSON.stringify(reply(5))));
  const source=new DatabaseSync(data.path);
  source.exec('DELETE FROM gen_metadata');
  const insert=source.prepare('INSERT INTO gen_metadata VALUES (?,?)');
  const requests=[
    ['gemini-4-neon','Gemini 4 Neon (High)'],
    ['gemini-4-neon','Gemini 4 Neon (High)'],
    ['gemini-4-neon','Gemini 4 Neon (Medium)'],
    ['gemini-4-hydrogen','Gemini 4 Hydrogen'],
    ['gemini-4-hydrogen','Gemini 4 Hydrogen (High)'],
  ];
  requests.forEach(([model,label],i)=>insert.run(i+1,b(1,usage,b(9,b(4,f(1,now))),b(19,model),b(21,label))));
  source.close();
  utimesSync(data.path,new Date(0),new Date(0));
  const cfg=join(data.root,'config.json');
  writeFileSync(cfg,JSON.stringify(env(ep.url,data.dir)),{mode:0o600});
  const runCli=async command=>{
    const result=await run([resolve('cli.mjs'),command,'--config',cfg,'--state',data.statePath]);
    assert.equal(result.code,0,result.err);
    return JSON.parse(result.out.slice(result.out.indexOf('{')));
  };
  const preview=await runCli('preview');
  assert.equal(preview.pending,5);
  assert.deepEqual(preview.groups,[
    {model:'gemini-4-neon',reasoning_effort:'high',count:2},
    {model:'gemini-4-hydrogen',reasoning_effort:null,count:1},
    {model:'gemini-4-hydrogen',reasoning_effort:'high',count:1},
    {model:'gemini-4-neon',reasoning_effort:'medium',count:1},
  ]);
  assert.deepEqual(await runCli('dry-run'),preview);
  assert.equal(ep.calls.length,0);
  assert.equal(existsSync(data.statePath),false);
  assert.equal((await runCli('sync')).added,5);
  assert.deepEqual((await runCli('preview')).groups,[]);
  assert.equal(ep.calls.length,1);
});
function seedStamp(f,c,prefix) {
  const s=statSync(f.path);
  const stamp=prefix+JSON.stringify([[s.ino,s.size,s.mtimeMs,s.ctimeMs],null]);
  const state=new DatabaseSync(f.statePath);
  state.exec("CREATE TABLE sent (scope TEXT, hash TEXT, PRIMARY KEY(scope,hash)) WITHOUT ROWID; CREATE TABLE files (scope TEXT, path TEXT, stamp TEXT, PRIMARY KEY(scope,path)) WITHOUT ROWID;");
  state.prepare('INSERT INTO files VALUES (?,?,?)').run(c.scope,f.path,stamp);
  state.close();
  if(process.platform!=='win32') chmodSync(f.statePath,0o600);
}
test('legacy file stamp cannot hide unconfirmed usage; recovery does not resubmit',async t=>{
  const f=fixture(t);
  const ep=await endpoint(t,(_req,res)=>res.end(JSON.stringify(reply(1))));
  const c=config(env(ep.url,f.dir));
  seedStamp(f,c,'');
  const opts={statePath:f.statePath,grace:0};
  assert.equal((await scan(c,{...opts,dry:true})).pending,1);
  assert.equal(ep.calls.length,0);
  assert.equal((await scan(c,opts)).added,1);
  assert.equal((await scan(c,opts)).pending,0);
  assert.equal(ep.calls.length,1);
});
test('Windows scan policy ignores even a current matching file stamp',async t=>{
  const f=fixture(t);
  const ep=await endpoint(t,(_req,res)=>res.end(JSON.stringify(reply(1))));
  const c=config(env(ep.url,f.dir));
  seedStamp(f,c,'scan-v2:');
  const opts={statePath:f.statePath,grace:0,useFileCache:false};
  assert.equal((await scan(c,{...opts,dry:true})).pending,1);
  assert.equal(ep.calls.length,0);
  assert.equal((await scan(c,opts)).added,1);
  const out=await scan(c,opts);
  assert.equal(out.scanned,1);
  assert.equal(out.pending,0);
  assert.equal(ep.calls.length,1);
});
test('database scans across SQLite page boundaries without skipping records',async t=>{
  const f=fixture(t);
  const db=new DatabaseSync(f.path);
  db.exec('BEGIN');
  const insert=db.prepare('INSERT INTO gen_metadata VALUES (?,?)');
  for(let i=2;i<=257;i++) insert.run(i,proto);
  db.exec('COMMIT');
  db.close();
  // Filesystem timestamps can be more precise than Date.now().
  utimesSync(f.path,new Date(0),new Date(0));
  const c=config(env('http://127.0.0.1:1',f.dir));
  const result=await scan(c,{dry:true,grace:0});
  assert.equal(result.pending,257);
  assert.equal(result.unreadable,0);
});
test('partial success and network-like HTTP errors do not acknowledge; duplicate retry succeeds',async t=>{
  const f=fixture(t);let n=0;
  const ep=await endpoint(t,(req,res)=>{
    n++;
    if(n===1)return res.end(JSON.stringify(reply(1,0,1)));
    if(n===2){res.statusCode=503;return res.end('no');}
    res.end(JSON.stringify(reply(1,0)));
  });
  const c=config(env(ep.url,f.dir));
  await assert.rejects(scan(c,f),/full batch/);
  await assert.rejects(scan(c,f),/HTTP 503/);
  assert.equal((await scan(c,f)).duplicates,1);
  assert.equal((await scan(c,f)).unchanged,process.platform==='win32' ? 0 : 1);
  assert.equal(ep.calls[0].raw,ep.calls[2].raw);
});
test('redirect does not forward credentials; unsafe origins are rejected',async t=>{
  const f=fixture(t);
  const other=await endpoint(t,(req,res)=>res.end());
  const ep=await endpoint(t,(req,res)=>{res.writeHead(307,{Location:other.url});res.end();});
  assert.throws(()=>config(env('http://not-loopback.example',f.dir)),/HTTPS/);
  assert.throws(()=>config(env('https://a:b@example.org',f.dir)),/HTTPS/);
  await assert.rejects(scan(config(env(ep.url,f.dir)),f),/redirect/);
  assert.equal(other.calls.length,0);
});
test('active step and UTC cutoff do not get exported',async t=>{
  const f=fixture(t);
  const ep=await endpoint(t,(req,res)=>res.end(JSON.stringify(reply(1))));
  const db=new DatabaseSync(f.path);db.exec('UPDATE steps SET status=2');db.close();
  const c=config(env(ep.url,f.dir));
  assert.equal((await scan(c,{statePath:f.statePath,grace:-100000})).pending,0);
  const d=new DatabaseSync(f.path);d.exec('UPDATE steps SET status=3');d.close();
  assert.equal((await scan({...c,sinceMs:(now+1)*1000},{dry:true,grace:-100000})).pending,0);
  assert.equal(ep.calls.length,0);
});
test('http 200 with HTML is not accepted as an import receipt',async t=>{
  const f=fixture(t);
  const ep=await endpoint(t,(req,res)=>res.end('<html>sign in</html>'));
  await assert.rejects(scan(config(env(ep.url,f.dir)),f),/invalid import receipt/);
});

test('normalize model variants independently of effort and keep event identity',async t=>{
  const fixtureData=fixture(t);
  const cases=[
    ['gemini-4-neon-h','Gemini 4 Neon (Medium)','gemini-4-neon-high',1533,'gemini-4-neon','medium'],
    ['gemini-4-neon-b','Gemini 4 Neon (High)','',1532,'gemini-4-neon','high'],
    ['gemini-4-neon-h','','',1533,'gemini-4-neon',undefined],
    ['gemini-4-neon','','gemini-4-neon-low',1534,'gemini-4-neon','low'],
    ['gemini-4-neon-tiered-extra','','',0,'gemini-4-neon','xhigh'],
    ['gemini-4-hydrogen-high','','',0,'gemini-4-hydrogen','high'],
    ['Gemini_4_Carbon-trial','','',0,'gemini-4-carbon',undefined],
    ['claude-opus-5-5-high','','',1402,'claude-opus-5.5','high'],
    ['','Claude Sonnet 5.5 (Max)','',0,'claude-sonnet-5.5','max'],
    ['','','',1533,'gemini-4-neon',undefined],
    ['','','gemini-4-neon-medium',0,'gemini-4-neon','medium'],
    ['model_placeholder_m532','','',0,'gemini-4-neon',undefined],
    ['custom-h','private display sentinel','',0,'custom-h',undefined],
    ['','private display sentinel','',0,'unknown',undefined],
  ];
  const db=new DatabaseSync(fixtureData.path);
  const put=db.prepare('INSERT OR REPLACE INTO gen_metadata VALUES (?,?)');
  cases.forEach(([served,display,asked,id],i)=>{
    const tokens=b(4,f(1,id),f(2,10),f(3,5),f(9,3),f(10,5),b(11,'response-secret-metadata'));
    put.run(i+1,Buffer.concat([b(1,tokens,b(9,b(4,f(1,now))),b(19,served),b(21,display)),b(3,b(28,asked))]));
  });
  db.close();
  const ep=await endpoint(t,(req,res)=>res.end(JSON.stringify(reply(cases.length))));
  const stats=await scan(config(env(ep.url,fixtureData.dir)),{...fixtureData,grace:-100000});
  assert.equal(stats.added,cases.length);
  assert.doesNotMatch(ep.calls[0].raw,/private display sentinel/);
  const events=ep.calls[0].raw.trim().split('\n').map(line=>JSON.parse(line));
  cases.forEach((row,i)=>{
    const [served, , , , model, effort]=row;
    const e=events[i];
    for (const key of ['model','analytics_model','requested_model','resolved_model','response_model']) {
      assert.equal(e[key],model,served+' '+key);
    }
    assert.equal(e.reasoning_effort,effort);
    assert.equal(e.path,'/v1beta/models/'+model+':streamGenerateContent');
    assert.equal(e.output_tokens,8);
    assert.equal(e.total_tokens,18);
    assert.equal(e.event_hash,hash('antigravity|'+hash('mock-client-secret')+'|test-session|'+(i+1)+'|response-secret-metadata'));
  });
});

test('Node compatibility starts at 22.13.0',()=>{
  for (const version of ['20.19.0','21.7.3','22.9.0','22.12.99']) assert.equal(supportsNode(version),false,version);
  for (const version of ['22.13.0','22.21.1','23.11.0','24.0.0']) assert.equal(supportsNode(version),true,version);
});

test('watch records a rejected mock batch with backoff and no secrets',async t=>{
  const data=fixture(t);
  const ep=await endpoint(t,(_req,res)=>{res.statusCode=503;res.end();});
  const file=join(data.root,'config.json');
  writeFileSync(file,JSON.stringify(env(ep.url,data.dir)),{mode:0o600});
  const child=spawn(process.execPath,['sync.mjs','--watch','--config',file],{
    env:{...process.env,HOME:data.root,USERPROFILE:data.root},stdio:'ignore',
  });
  t.after(()=>child.kill());
  const path=data.statePath+'.status.json';
  for(let i=0;i<100;i++){
    if(existsSync(path)){
      const raw=readFileSync(path,'utf8');
      const r=JSON.parse(raw);
      if(r.last){
        assert.equal(r.pid,child.pid);
        assert.equal(r.last.reason,'HTTP 503');
        assert.equal(r.next-r.last.at,240000);
        assert.doesNotMatch(raw,/mock-admin|mock-client|fixture@|127\.0\.0\.1/);
        assert.equal(ep.calls.length,1);
        return;
      }
    }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.fail('no completed watch cycle');
});

test('v1 to v2 with a same-origin redirect preserves the original scope and only sends new events',async t=>{
  const f=fixture(t);
  let migrated=false;
  const ep=await endpoint(t,(_req,res)=>res.end(JSON.stringify(reply(1))), (req,res)=>{
    if (!migrated && req.url===sessions) return listSessions(res);
    if (req.url==='/') return res.writeHead(302,{Location:'/admin'}).end();
    if (req.url==='/admin/api/v2/cpamp'+sessions) return listSessions(res);
    res.writeHead(404).end();
  });
  const settings=env(ep.url,f.dir);
  const c=config(settings);
  assert.equal(c.scope,hash(JSON.stringify([ep.url+legacyImport,c.apiHash,c.email,''])));
  assert.equal((await scan(c,f)).added,1);
  migrated=true;
  const db=new DatabaseSync(f.path);
  db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(2,proto);
  db.close();
  const opts={...f,grace:-100000};
  assert.equal((await scan(config(settings),{...opts,dry:true})).pending,1);
  assert.equal(ep.reads.length,1);
  assert.equal((await scan(config(settings),opts)).added,1);
  assert.deepEqual(ep.calls.map(r=>r.url),[legacyImport,'/admin/api/v2/cpamp'+legacyImport]);
  assert.notEqual(JSON.parse(ep.calls[0].raw).event_hash,JSON.parse(ep.calls[1].raw).event_hash);
  assert.equal(ep.reads.find(r=>r.url==='/').auth,undefined);
  const override=config({...settings,CPAMP_ADMIN_PREFIX:'/admin'});
  assert.equal(override.scope,c.scope);
  assert.equal((await scan(override,{...opts,useFileCache:false})).pending,0);
  assert.equal(ep.reads.length,4);
  assert.notEqual(config({...settings,CPAMP_HOST:ep.url+'/other'}).scope,c.scope);
  assert.throws(()=>config({...settings,CPAMP_ADMIN_PREFIX:'//evil.test'}),/PREFIX/);
});

test('check uses authenticated GET only, supports v1, explicit v2 paths and a prefix override',async t=>{
  const f=fixture(t);
  const ep=await endpoint(t,(_req,res)=>res.end(),(req,res)=>{
    if ([sessions,'/custom-42/api/v2/cpamp'+sessions,'/legacy'+sessions].includes(req.url)) return listSessions(res);
    res.writeHead(404).end();
  });
  const cfg=join(f.root,'config.json');
  for (const [path,prefix,version] of [['','',1],['/legacy','',1],['/custom-42/','',2],['','/custom-42',2]]) {
    writeFileSync(cfg,JSON.stringify({...env(ep.url+path,join(f.root,'missing')),CPAMP_ADMIN_PREFIX:prefix}),{mode:0o600});
    const r=await run(['cli.mjs','check','--config',cfg]);
    assert.equal(r.code,0,r.err);
    assert.match(r.out,new RegExp('CPAMP v'+version));
    assert.doesNotMatch(r.out+r.err,/mock-admin|mock-client|fixture@|custom-42/);
  }
  assert.equal(ep.reads.length,5);
  assert.ok(ep.reads.every(r=>r.auth==='Bearer mock-admin-secret'));
  assert.equal(ep.calls.length,0);
  assert.equal(existsSync(f.statePath),false);
});

test('custom v2 prefix resolves once per pass and never retries a rejected POST on another route',async t=>{
  const f=fixture(t);
  const db=new DatabaseSync(f.path);
  for(let i=2;i<=101;i++) db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(i,proto);
  db.close();
  const ep=await endpoint(t,(req,res,raw)=>{
    if (raw.trim().split('\n').length===100) res.end(JSON.stringify(reply(100)));
    else res.writeHead(404).end();
  },(_req,res)=>listSessions(res));
  const c=config(env(ep.url+'/private_42/',f.dir));
  const opts={...f,grace:-100000};
  await assert.rejects(scan(c,opts),/import HTTP 404/);
  assert.equal(ep.reads.length,1);
  assert.equal(ep.calls.length,2);
  assert.ok(ep.calls.every(r=>r.url==='/private_42/api/v2/cpamp'+legacyImport && r.auth==='Bearer mock-admin-secret'));
  assert.equal((await scan(c,{...opts,dry:true})).pending,1);
});

test('probe blocks authentication errors, HTML, malformed JSON and off-site redirects before upload',async t=>{
  const f=fixture(t);
  const other=await endpoint(t,(_req,res)=>res.end());
  for (const status of [401,403,503,307,200,404,0]) {
    const ep=await endpoint(t,(_req,res)=>res.end(),(req,res)=>{
      if (req.url==='/' || status===307) return res.writeHead(307,{Location:other.url+'/admin'}).end();
      if (!status) return res.writeHead(200,{'content-type':'application/json'}).end('{"ok":true}');
      res.writeHead(status,{'content-type':'text/html'}).end('<html>login</html>');
    });
    const c=config(env(ep.url,f.dir));
    await assert.rejects(scan(c,f),/CPAMP probe/);
    assert.equal(ep.calls.length,0);
    if ([401,403,503,307].includes(status)) assert.equal(ep.reads.length,1);
    assert.equal((await scan(c,{...f,dry:true})).pending,1);
  }
  assert.equal(other.calls.length+other.reads.length,0);
});
