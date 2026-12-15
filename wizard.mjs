import { createHash } from 'node:crypto';
import { statSync, existsSync } from 'node:fs';
import { createInterface, emitKeypressEvents } from 'node:readline';
import { Writable } from 'node:stream';
import { stdin, stdout } from 'node:process';
import { config } from './sync.mjs';

const color = (code, text) => process.env.NO_COLOR !== undefined || process.env.TERM === 'dumb'
  ? text : '\x1b[' + code + 'm' + text + '\x1b[0m';
const title = text => color('1;36', text);
const hint = text => color('2', text);
const warn = text => color('33', text);
const cancelled = new Error('cancelled');

// A separate interface for each field keeps secrets out of readline history.
function ask(label, hidden = false) {
  return new Promise((resolve, reject) => {
    const output = hidden ? new Writable({write(_chunk, _encoding, done) { done(); }}) : stdout;
    const rl = createInterface({input:stdin, output, terminal:true, historySize:0});
    rl.once('SIGINT', () => rl.close());
    rl.once('close', () => reject(cancelled));
    if (hidden) stdout.write(label);
    rl.question(hidden ? '' : label, answer => {
      if (hidden) stdout.write('\n');
      resolve(answer.trim());
      rl.close();
    });
  });
}

function choose(items) {
  return new Promise((resolve, reject) => {
    let index = 0;
    const render = () => stdout.write(items.map((item,i) =>
      (i === index ? title('  ❯ ' + item) : '    ' + item)).join('\n')+'\n');
    function finish(value) {
      stdin.removeListener('keypress', onKey);
      stdin.removeListener('end', abort);
      stdin.setRawMode(false);
      stdin.pause();
      if (value === undefined) reject(cancelled);
      else resolve(value);
    }
    const abort = () => finish();
    function onKey(ch, key) {
      if (!key) return;
      if ((key.ctrl && ['c','d'].includes(key.name)) || key.name === 'escape' || ch === 'q') return abort();
      if (key.name === 'return' || key.name === 'enter') return finish(index);
      if (/^[1-9]$/.test(ch) && Number(ch) <= items.length) return finish(Number(ch)-1);
      if (key.name !== 'up' && key.name !== 'down') return;
      index = (index + (key.name === 'up' ? -1 : 1) + items.length) % items.length;
      stdout.write('\x1b[' + items.length + 'A\x1b[J');
      render();
    }
    emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.on('keypress', onKey);
    stdin.once('end', abort);
    stdin.resume();
    render();
  });
}

const fields = ['CPAMP 地址','管理 Key','客户端 Key','AGY 账号邮箱','数据库目录','回填起始日','同步间隔'];
const directories = c => c.dirs.filter(path=>statSync(path,{throwIfNoEntry:false})?.isDirectory());
const today = () => new Date().toISOString().slice(0,10);

async function edit(i, data) {
  console.log('\n'+title('◆ '+(i+1)+' / '+fields.length+'  '+fields[i]));
  for (;;) {
    const next = {...data};
    try {
      if (i === 0) {
        const host = await ask('  管理面板地址（https://…） › ');
        if (!host) throw Error('请填写地址');
        next.CPAMP_HOST = host;
      } else if (i === 1) {
        const key = await ask('  CPAMP 管理 Key（不回显） › ', true);
        if (!key) throw Error('管理 Key 不能为空');
        next.CPAMP_ADMIN_KEY = key;
      } else if (i === 2) {
        console.log(hint('  仅保存 SHA-256。已有哈希可直接回车。'));
        const key = await ask('  CPA 客户端 Key（不回显） › ', true);
        const hash = key ? createHash('sha256').update(key).digest('hex') :
          (await ask('  SHA-256（64 位，不回显） › ',true)).toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('需要 64 位十六进制 SHA-256');
        next.CPAMP_CLIENT_API_KEY_HASH = hash;
      } else if (i === 3) {
        next.AGY_ACCOUNT_EMAIL = await ask('  用量归属邮箱 › ');
        if (!next.AGY_ACCOUNT_EMAIL) throw Error('请填写邮箱');
      } else if (i === 4) {
        const dirs = await ask('  绝对路径（回车自动探测） › ');
        if (dirs) next.AGY_DB_DIRS = dirs;
        else delete next.AGY_DB_DIRS;
      } else if (i === 5) {
        const date = today();
        console.log(hint('  按 UTC 零点起算。输入 all 将回填所有历史记录。'));
        const since = await ask('  YYYY-MM-DD ['+date+'] › ');
        if (since === 'all') delete next.AGY_SINCE;
        else next.AGY_SINCE = since || date;
      } else {
        const seconds = await ask('  秒数 30–3600 [120] › ');
        if (seconds && !/^\d+$/.test(seconds)) throw Error('请填写整数秒数');
        next.SYNC_INTERVAL_SECONDS = Number(seconds || 120);
      }
      if (Object.values(next).some(s=>/[\x00-\x1f\x7f-\x9f]/.test(s))) throw Error('请勿输入控制字符');
      const c = config(next,true);
      if (i === 4 && !directories(c).length) throw Error('未找到数据库目录，请填写有效路径');
      return next;
    } catch (err) {
      if (err === cancelled) throw err;
      const feedback = ['请填写 HTTPS 管理面板地址，勿包含密码、查询参数或片段',null,null,
        '请填写有效邮箱','请填写存在的绝对目录路径','请输入有效日期 YYYY-MM-DD 或 all','请输入 30–3600 之间的整数秒数'];
      console.log(warn('  ! '+(feedback[i] || err.message)));
    }
  }
}

export async function wizard(cfg, state) {
  if (!stdin.isTTY || !stdout.isTTY) throw Error('请在交互式终端运行安装向导');
  console.log(title('\n  AGY → CPAMP   /   用量同步')+'\n'+hint('  Ctrl+C 退出。确认前不会保存配置或启动同步。'));
  let data = {};
  try {
    for (let i=0;i<fields.length;i++) data = await edit(i,data);
    for (;;) {
      const c = config(data);
      console.log(title('\n  ── 配置摘要 ───────────────────'));
      const values = [data.CPAMP_HOST,'已填写 · 本机明文保存','仅保存 SHA-256',c.email,
        directories(c).join('\n                  '),c.since ? c.since+' 00:00 UTC' : warn('全部历史记录'),
        '立即扫描，之后每 '+c.interval+' 秒检查增量'];
      fields.forEach((field,i)=>console.log('  '+(i+1)+'  '+field+' '.repeat(14-field.replace(/[^ -~]/g,'xx').length)+'  '+values[i]));
      console.log(hint('  配置文件（600）  '+cfg+'\n  同步状态         '+state));
      if (existsSync(cfg)) console.log(warn('  已有配置将被替换，同步状态保留。'));
      console.log(warn('  启动后会发送用量和归属邮箱。已由网关采集的用量请勿重复导入。'));
      console.log(hint('  ↑↓ 选择，回车确认，或直接按数字。按 q 退出。'));
      const action = await choose(['1  安装并启动','2  修改配置','3  取消']);
      if (action === 2) throw cancelled;
      if (action === 1) {
        console.log(title('\n  选择要修改的项目'));
        const i = await choose([...fields.map((f,i)=>(i+1)+'  '+f),'8  返回摘要']);
        if (i < fields.length) data = await edit(i,data);
        continue;
      }
      if (await ask('  输入 yes 启动同步，回车返回摘要 › ') === 'yes') return data;
    }
  } catch (err) {
    if (err !== cancelled) throw err;
    console.log('\n  已取消，未保存配置，未启动同步。');
    return null;
  }
}
