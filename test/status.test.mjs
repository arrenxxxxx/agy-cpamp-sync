import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { panel, readReport, reporter, serviceInfo } from '../status.mjs';

process.env.AGY_LANG='zh';
const c = {url:'https://panel.example/private/path', email:'fixture@example.invalid',
  interval:120, since:'2026-01-01', dirs:['/tmp/fake'], key:'example-secret'};
const running = {running:true, label:'运行中', pid:process.pid};
const idle = {added:0,duplicates:0,scanned:1,active:0,unreadable:0};

test('parse the primary service only and discard raw environment and logs',()=>{
  for (const [system,stdout] of [
    ['linux','MainPID=42\nLoadState=loaded\nActiveState=active'],
    ['darwin','domain = {\n  state = running\n  pid = 42\n  environment = {\nsecret\n}\n state = active\n}'],
  ]) {
    const svc=serviceInfo(system,{status:0,stdout});
    assert.deepEqual(svc,{code:'running',label:'运行中',running:true,pid:42});
    const text=panel(svc,c,null,true);
    assert.match(text,/旧版后台/);
    assert.match(text,/120 秒/);
    assert.doesNotMatch(text,/secret|environment|private|fixture|新增 0/);
  }
  assert.equal(serviceInfo('linux',{status:0,stdout:'LoadState=not-found'}).label,'未加载');
  assert.equal(serviceInfo('linux',{status:0,stdout:'ActiveState=failed'}).label,'启动失败');
  assert.equal(serviceInfo('darwin',{status:1,stderr:'Could not find service'}).running,false);
  assert.match(panel({running:false,label:'未运行'},null,null,false),/未找到有效配置/);
});

test('partial failure, backoff, idle cycles, restart and stop preserve accurate counts',t=>{
  const dir=mkdtempSync(join(tmpdir(),'agy-report-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'report.json');
  const r=reporter(path,'scope');
  const read=()=>readReport(path,'scope');
  r.start();
  assert.match(panel(running,c,read()),/正在扫描/);
  r.finish({...idle,added:3,duplicates:2},new Error('CPAMP import HTTP 401'),240);
  const data=read();
  assert.equal(data.next-data.last.at,240000);
  assert.match(panel(running,c,data),/HTTP 401/);
  assert.match(panel(running,c,data),/新增 3.*重复 2/);
  assert.equal(readReport(path,'other'),null);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777,0o600);
  const restart=reporter(path,'scope');
  restart.start();
  restart.finish(idle,null,120);
  const text=panel(running,c,read());
  assert.match(text,/最近上报.*新增 3/);
  assert.match(text,/上次异常.*401/);
  assert.match(text,/失败原因 +无/);
  assert.match(panel({...running,pid:0},c,read()),/下次同步 +暂无记录/);
  assert.match(panel({label:'未运行',running:false},c,read()),/下次同步 +无运行计划/);
  restart.finish({...idle,unreadable:2},null,120);
  assert.match(panel(running,c,read()),/无法读取 2 个库/);
  restart.finish(idle,new Error('secret URL or path'),240);
  assert.doesNotMatch(readFileSync(path,'utf8'),/secret|URL|path/);
});
