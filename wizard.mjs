import { tr } from './i18n.mjs';
import { createHash } from 'node:crypto';
import { statSync, existsSync } from 'node:fs';
import { createInterface, emitKeypressEvents } from 'node:readline';
import { Writable } from 'node:stream';
import { stdin, stdout } from 'node:process';
import { checkPanel } from './cpamp.mjs';
import { config, displayError } from './sync.mjs';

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

const fields = [tr("CPAMP 地址","CPAMP URL"),tr("管理 Key","Admin key"),tr("客户端 Key","Client key"),tr("AGY 账号邮箱","AGY account email"),tr("数据库目录","Database directory"),tr("回填起始日","History start date"),tr("同步间隔","Sync interval")];
const directories = c => c.dirs.filter(path=>statSync(path,{throwIfNoEntry:false})?.isDirectory());
const today = () => new Date().toISOString().slice(0,10);

async function edit(i, data) {
  console.log('\n'+title('◆ '+(i+1)+' / '+fields.length+'  '+fields[i]));
  for (;;) {
    const next = {...data};
    try {
      if (i === 0) {
        const host = await ask(tr("  管理面板地址（v2 包含前缀，如 https://example.com/admin） › ","  Management dashboard URL (include the v2 prefix, e.g. https://example.com/admin) › "));
        if (!host) throw Error(tr("请填写地址","Enter a URL"));
        next.CPAMP_HOST = host;
      } else if (i === 1) {
        const key = await ask(tr("  CPAMP 管理 Key（不回显） › ","  CPAMP admin key (hidden) › "), true);
        if (!key) throw Error(tr("管理 Key 不能为空","Admin key cannot be empty"));
        next.CPAMP_ADMIN_KEY = key;
      } else if (i === 2) {
        console.log(hint(tr("  仅保存 SHA-256。已有哈希可直接回车。","  Only the SHA-256 hash is saved. Press Enter to enter an existing hash.")));
        const key = await ask(tr("  CPA 客户端 Key（不回显） › ","  CPA client key (hidden) › "), true);
        const hash = key ? createHash('sha256').update(key).digest('hex') :
          (await ask(tr("  SHA-256（64 位，不回显） › ","  SHA-256 hash (64 hex digits, hidden) › "),true)).toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(hash)) throw Error(tr("需要 64 位十六进制 SHA-256","Enter a 64-digit hexadecimal SHA-256 hash"));
        next.CPAMP_CLIENT_API_KEY_HASH = hash;
      } else if (i === 3) {
        next.AGY_ACCOUNT_EMAIL = await ask(tr("  用量归属邮箱 › ","  Email to attribute usage to › "));
        if (!next.AGY_ACCOUNT_EMAIL) throw Error(tr("请填写邮箱","Enter an email address"));
      } else if (i === 4) {
        const dirs = await ask(tr("  绝对路径（回车自动探测） › ","  Absolute paths (Enter to use standard AGY locations) › "));
        if (dirs) next.AGY_DB_DIRS = dirs;
        else delete next.AGY_DB_DIRS;
      } else if (i === 5) {
        const date = today();
        console.log(hint(tr("  按 UTC 零点起算。输入 all 将回填所有历史记录。","  Starts at midnight UTC. Enter all to include all history.")));
        const since = await ask('  YYYY-MM-DD ['+date+'] › ');
        if (since === 'all') delete next.AGY_SINCE;
        else next.AGY_SINCE = since || date;
      } else {
        const seconds = await ask(tr("  秒数 30–3600 [120] › ","  Seconds, 30–3600 [120] › "));
        if (seconds && !/^\d+$/.test(seconds)) throw Error(tr("请填写整数秒数","Enter a whole number of seconds"));
        next.SYNC_INTERVAL_SECONDS = Number(seconds || 120);
      }
      if (Object.values(next).some(s=>/[\x00-\x1f\x7f-\x9f]/.test(s))) throw Error(tr("请勿输入控制字符","Control characters are not allowed"));
      const c = config(next,true);
      if (i === 4 && !directories(c).length) throw Error(tr("未找到数据库目录，请填写有效路径","No database directory found. Enter a valid path."));
      return next;
    } catch (err) {
      if (err === cancelled) throw err;
      const feedback = [tr("请填写 HTTPS 管理面板地址，勿包含密码、查询参数或片段","Enter an HTTPS dashboard URL without credentials, a query, or fragment."),null,null,
        tr("请填写有效邮箱","Enter a valid email address."),tr("请填写存在的绝对目录路径","Enter an absolute path to an existing directory."),tr("请输入有效日期 YYYY-MM-DD 或 all","Enter a valid YYYY-MM-DD date or all."),tr("请输入 30–3600 之间的整数秒数","Enter a whole number between 30 and 3600.")];
      console.log(warn('  ! '+(feedback[i] || err.message)));
    }
  }
}


export async function wizard(cfg, state, { automatic, hasStartup }) {
  if (!stdin.isTTY || !stdout.isTTY) throw Error(tr('请在交互式终端运行安装向导','Run setup in an interactive terminal.'));
  console.log(title(tr('\n  AGY → CPAMP   /   用量同步','\n  AGY → CPAMP   /   Usage sync'))+'\n'+
    hint(tr('  Ctrl+C 退出。确认前不会改动配置或后台任务。','  Ctrl+C to quit. No configuration or background jobs change before confirmation.')));
  let data = {};
  try {
    for (let i=0;i<fields.length-1;i++) data = await edit(i,data);
    for (;;) {
      const c = config(data);
      console.log(title(tr('\n  ── 配置摘要 ───────────────────','\n  ── Configuration ───────────────────')));
      const values = [data.CPAMP_HOST,tr('已填写 · 本机明文保存','Entered · stored locally in plaintext'),tr('仅保存 SHA-256','Only the SHA-256 hash is stored'),c.email,
        directories(c).join('\n                  '),c.since ? c.since+' 00:00 UTC' : warn(tr('全部历史记录','All history'))];
      values.forEach((value,i)=>console.log('  '+(i+1)+'  '+fields[i]+': '+value));
      console.log(hint(tr('  配置文件  ','  Config file  ')+cfg+'\n'+tr('  去重状态  ','  Dedup state  ')+state));
      if (existsSync(cfg)) console.log(warn(tr('  已有配置将被替换，去重状态保留。','  Existing config will be replaced. Dedup state is retained.')));
      console.log(tr('  手动上报（默认）：只保存配置。执行 sync 时上报一次，不在后台运行。','  Manual (default): save config only. Run sync to upload once; nothing runs in the background.'));
      if (automatic) console.log(tr('  自动上报：立即扫描并上报新增用量，之后后台定时检查；下次登录时自动启动。','  Automatic: scan and upload new usage immediately, then check periodically in the background and resume at login.'));
      else console.log(tr('  此系统支持手动上报，不支持安装后台任务。','  Manual sync is available. Background setup is not supported on this system.'));
      if (hasStartup) console.log(warn(tr('  切换到手动会停止后台服务并移除登录启动项。','  Switching to manual stops the background service and removes its login startup entry.')));
      console.log(warn(tr('  上报会发送用量和归属邮箱。网关已采集的用量请勿重复导入。','  Sync sends usage and the attribution email. Do not re-import usage already collected by your gateway.')));
      console.log(hint(tr('  ↑↓ 选择，回车确认，或直接按数字。按 q 退出。','  Use ↑↓ and Enter, or press a number. Press q to exit.')));
      const actions = [
        ['manual',tr('保存配置 · 手动上报','Save config · Manual sync')],
        ...(automatic ? [['automatic',tr('配置并启动 · 自动上报','Configure and start · Automatic sync')]] : []),
        ['edit',tr('修改配置','Edit config')], ['cancel',tr('取消','Cancel')],
        ['check',tr('测试连接 · 只读','Test connection · Read only')],
      ];
      const [action] = actions[await choose(actions.map((a,i)=>(i+1)+'  '+a[1]))];
      if (action==='cancel') throw cancelled;
      if (action==='check') {
        try { console.log(await checkPanel(c)); }
        catch (error) { console.log(warn(displayError(error))); }
        continue;
      }
      if (action==='edit') {
        const i=await choose([...fields.slice(0,-1).map((f,i)=>(i+1)+'  '+f),tr('7  返回摘要','7  Back to summary')]);
        if (i<values.length) data=await edit(i,data);
      } else if (action==='manual') {
        if (!hasStartup || await ask(tr('  输入 yes 停止并移除后台启动项，回车返回 › ','  Type yes to stop and remove the startup entry, or Enter to go back › '))==='yes') return { data, mode:action };
      } else {
        data=await edit(fields.length-1,data);
        const seconds=config(data).interval;
        if (await ask(tr('  输入 yes 立即启动并每 '+seconds+' 秒检查，回车返回 › ','  Type yes to start now and check every '+seconds+' seconds, or Enter to go back › '))==='yes') return { data, mode:action };
      }
    }
  } catch (err) {
    if (err !== cancelled) throw err;
    console.log(tr('\n  已取消，配置和后台任务未改动。','\n  Canceled. Configuration and background jobs were not changed.'));
    return null;
  }
}
