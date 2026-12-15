import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, existsSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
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
async function endpoint(t,answer) {
  const calls=[];
  const server=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    calls.push({raw,url:req.url,auth:req.headers.authorization});
    answer(req,res,raw);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  return {calls,url:'http://127.0.0.1:'+server.address().port};
}
const run=(args)=>new Promise((r,j)=>{
  const child=spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']});
  let out='',err='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);
  child.on('error',j);child.on('exit',code=>r({out,err,code}));
});
test('CLI dry run and upload: privacy, stable hash, token arithmetic, and incremental reread',async t=>{
  const f=fixture(t);
  const ep=await endpoint(t,(req,res)=>res.end(JSON.stringify(reply(1))));
  const cfg=join(f.root,'config.json');writeFileSync(cfg,JSON.stringify(env(ep.url,f.dir)),{mode:0o600});
  const args=[resolve('sync.mjs'),'--config',cfg,'--state',f.statePath];
  const dry=await run([...args,'--dry-run']);
  assert.equal(dry.code,0,dry.err);assert.match(dry.out,/"pending":1/);
  assert.equal(ep.calls.length,0);assert.equal(existsSync(f.statePath),false);
  assert.equal((await run(args)).code,0);
  const [call]=ep.calls, event=JSON.parse(call.raw);
  assert.equal(call.url,'/v0/management/usage/import');assert.equal(call.auth,'Bearer mock-admin-secret');
  assert.equal(event.event_hash,hash('antigravity|'+hash('mock-client-secret')+'|test-session|1|response-secret-metadata'));
  assert.equal(event.api_key_hash,hash('mock-client-secret'));
  assert.deepEqual([event.model,event.reasoning_effort,event.input_tokens,event.output_tokens,event.reasoning_tokens,event.total_tokens,event.ttft_ms,event.latency_ms],
    ['gemini-fixture','high',50,12,3,62,120,1120]);
  assert.doesNotMatch(call.raw,/PRIVATE BODY|body sentinel|mock-client-secret|test-session|response-secret-metadata|mock-admin-secret/);
  assert.match((await run(args)).out,/"unchanged":1/);
  const db=new DatabaseSync(f.path);db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(2,proto);db.close();
  const result=await scan(config(env(ep.url,f.dir)),{statePath:f.statePath,grace:-100000});
  assert.equal(result.added,1);assert.equal(ep.calls.length,2);assert.notEqual(JSON.parse(ep.calls[1].raw).event_hash,event.event_hash);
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
  assert.equal((await scan(c,f)).unchanged,1);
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
