# AGY → CPAMP Sync

**Quick start (English):** Run `npx --yes agy-cpamp-sync setup`. Manual mode saves configuration only; run `npx --yes agy-cpamp-sync sync` to upload once. Automatic mode (Linux/macOS) starts syncing immediately, checks for new usage periodically, and resumes at login. Run `npx --yes agy-cpamp-sync uninstall` to stop automatic sync and remove its startup entry without deleting your config or dedup state. Set `AGY_LANG=en` to force English.

把 Google Antigravity CLI 本机记录中的**模型用量统计**增量写到自己的 [CPAMP](https://github.com/cpamp-hq/cpamp)。不调用模型、不改 AGY 数据库、不上传对话正文。独立项目，不需要 Fork 或修改 CPAMP。

For CPAMP v2, enter the dashboard URL including its prefix (for example, `https://example.com/admin`). Run `npx --yes agy-cpamp-sync@latest check` to verify access without scanning or uploading. Existing v1 users with a same-origin root redirect can keep their saved URL and run `update` in automatic mode.

## 运行

需要 Node.js 22.13.0 或更高版本。实际扫描时部分 Node 版本会提示内置 SQLite 仍处于实验阶段。安装和查看状态时不会加载 SQLite。在平时运行 AGY 的电脑上，用普通账户执行：

```bash
npx --yes agy-cpamp-sync setup
```

安装向导会逐项检查输入，最后显示配置摘要。用 ↑ / ↓ 和回车选择操作，也可以按数字直接选择。选「修改配置」可单独修改一项。默认选「保存配置 · 手动上报」；选择「配置并启动 · 自动上报」后，还需确认检查间隔并输入 `yes` 才会启动服务。确认前按 Ctrl+C 或在摘要页取消，已有配置和服务保持原样。

- **首次上报**：手动模式执行 `sync` 时扫描；自动模式在服务启动时扫描。默认从当天 UTC 零点开始，选 `all` 会回填全部历史。确认前请检查账号、目标地址和回填日期，避免重复统计。
- **自动模式**默认每轮结束后等 120 秒再检查，安装时可改为 30–3600 秒。没有新增用量时不会发送导入请求。网络出错会延长重试间隔。
- **本机文件**位于 `~/.config/agy-cpamp-sync/`。POSIX 上配置文件 `config.json` 的权限为 `0600`，管理 Key 以明文保存在其中，客户端 Key 只保存 SHA-256。增量状态保存在 `state.sqlite`，自动模式的后台程序位于 `app/`。

不需要克隆项目或安装 Git。自动模式启动后是本机服务在运行，不依赖 npx 缓存。也可以下载源码后运行：

```bash
node sync.mjs --preview     # 可选：按模型和思考等级预览待发量，不联网、不写状态
bash setup.sh               # 配置向导，默认手动；可选自动上报
bash setup.sh status
```

- **手动上报（默认）**：只保存配置，不扫描、不上传、不开后台。需要上报时运行 `npx --yes agy-cpamp-sync sync`，执行一轮后退出。运行 `npx --yes agy-cpamp-sync preview` 按模型和思考等级汇总本轮待发送条数：只读本机去重状态，不上传、不写入，也不检查 CPAMP 端是否已有记录。
- **自动上报（Linux/macOS）**：确认后立即扫描并上报增量，关闭终端后也可继续运行；默认每 120 秒检查一次，下次登录时会自动启动。不等于关机或休眠后仍可运行。Linux 使用 systemd 用户服务，macOS 使用 LaunchAgent。
- **切回手动**：已有配置无需重填，运行 `npx --yes agy-cpamp-sync uninstall` 停止后台并移除登录启动项。配置和去重状态保留，此后按需运行 `sync`。
- Windows 可运行 `setup` 配置手动模式；不提供后台启动项安装。为避免文件时间戳未及时更新导致漏扫，Windows 会重新检查已停止写入的库，只发本地尚未确认的事件。中文和英文按系统语言显示，也可设置 `AGY_LANG=zh` 或 `AGY_LANG=en` 覆盖（PowerShell 例：`$env:AGY_LANG = 'en'`）。

## 连接 CPAMP

- 新安装时，v1 填管理面板的基础地址，v2 填包含管理前缀的地址，如 `https://example.com/admin`。无需填写 API 路径。安装向导的摘要页可以选择「测试连接 · 只读」。
- 已安装时，用 `npx --yes agy-cpamp-sync@latest check` 验证当前配置。也可以加 `--config FILE` 指定配置文件。它只读取管理接口，验证版本与管理 Key，不扫描对话库、不写去重状态，也不测试实际写入。
- 从 v1 升到 v2 时，**保留原来的 CPAMP_HOST、客户端 Key、邮箱和回填起始日**，以复用本地去重状态。若原域名根路径会跳转到同源的单段管理前缀，脚本会自动识别。没有跳转时，保留旧地址并在原配置中加 `"CPAMP_ADMIN_PREFIX": "/admin"`，将 `/admin` 换成实际前缀。直接改动 `CPAMP_HOST` 路径会使用独立的去重范围。
- 反代需允许管理接口的 `GET …/v0/management/usage/import-sessions?limit=1` 和 `POST …/v0/management/usage/import`。v2 在管理前缀后增加 `/api/v2/cpamp`。仅在有新增记录时探测一次接口，认证失败、返回格式异常或导入失败时不会换地址重发。带密钥和用量的请求不跟随重定向。

| 配置 | 用途 |
| --- | --- |
| `CPAMP_HOST` | 自己的 CPAMP **管理面板**地址，不是 CPA 模型接口。要求 HTTPS，本机回环地址可 HTTP。 |
| `CPAMP_ADMIN_PREFIX` | 可选。原站点升级到 v2 且无法自动发现时使用，如 `/admin`。如果面板地址已包含前缀，请留空。 |
| `CPAMP_ADMIN_KEY` | CPAMP 导入接口接受的管理 Bearer Key。仅存在本机权限 600 的配置文件和对指定 CPAMP 的请求头。 |
| `CPAMP_CLIENT_API_KEY` | 平常调用 CPA/Codex 使用的真实 Key。只用于计算 SHA-256，不保存原值、不发给 CPAMP。也可直接填 `CPAMP_CLIENT_API_KEY_HASH`。 |
| `AGY_ACCOUNT_EMAIL` | 此批本地 AGY 记录所属账号。邮箱作为账号归属字段发给自己的 CPAMP，不是登录凭据。 |
| `AGY_DB_DIRS` | 可选。自动探测 `~/.gemini/antigravity-cli/conversations` 和 `~/.gemini/antigravity/conversations`；只支持其中具有所需 SQLite 表的 `.db` 文件。也可指定一个或多个绝对路径（Linux/macOS 用冒号分隔，Windows 用分号）。 |
| `AGY_SINCE` | UTC 起始日期 `YYYY-MM-DD`。安装默认从当天 UTC 零点回填；明确输入 `all` 才回填全部。 |
| `SYNC_INTERVAL_SECONDS` | 默认 120 秒，支持 30–3600。 |

配置保存在 `~/.config/agy-cpamp-sync/config.json`。非交互运行可通过 `--config` 指定 JSON 对象（键见上表；POSIX 权限设为 `600`），也可用同名环境变量覆盖。Windows 请使用仅当前账户可读的目录。需要每台设备分别安装；不要给多个 AGY 账号混用同一个数据目录和邮箱。

## 查看同步状态

```bash
npx --yes agy-cpamp-sync@latest status
```

面板只查询本机服务和配置，不触发扫描或上报。运行中表示操作系统确认进程存活。要确认 CPAMP 收到数据，请看「最近上报」的回执时间和数量。

- 最近扫描显示上一轮结束的本地时间。上轮数量按 CPAMP 已确认的新增和重复记录分别统计，部分批次失败时保留已确认的数量。没有新数据的轮次不会覆盖最近上报。
- 下次同步是当前进程的计划时间，包含失败后的重试退避。休眠或进程暂停可能导致实际执行延后。后台停止时不显示旧计划。
- 常驻进程在 `~/.config/agy-cpamp-sync/state.sqlite.status.json` 写入权限为 `0600` 的状态文件。文件不包含密钥、邮箱或原始异常。配置摘要只显示面板来源和脱敏账号，不显示密钥。
## 更新已安装的后台

```bash
npx --yes agy-cpamp-sync@latest update
```

首次安装或修改配置用 `setup`。手动模式无需更新后台；自动模式日常升级用 `update`，无需重新填写管理 Key、账号、回填日期或同步间隔。它仅替换有变化的后台脚本，保留配置、增量状态与服务注册。版本内容相同时不会重启。后台正在运行时会重启并立即做一次增量扫描，已停用的服务保持停用。旧版没有记录的时间与失败原因无法补回。只想查看信息时用 `status`。

## 统计口径与隐私

- 一条记录对应一个带有效用量和时间戳的 AGY 模型生成，不是一个对话，也不是实际经 CPA 转发的一次请求。发送模型、请求时间、输入/输出/缓存/推理 token、可读到的耗时和分组字段；**不包括正文、工具参数、文件路径、Google OAuth 令牌或 CPA 客户端 Key 原文**。
- 基础模型和推理等级分开上报。Gemini 4 Neon（含 `-h`、`-b` 等变体）统一为 `gemini-4-neon`，Hydrogen 和 Carbon 各自归类。Claude Opus / Sonnet 5.5 统一使用 `5.5` 版本号。实际模型名缺失时，尝试已知显示名、数字模型 ID 和请求模型名。
- `reasoning_effort` 优先采用显示名称括号中的等级，再查请求和实际模型 ID 的完整等级后缀。单字母后缀不代表等级，无法判断时省略该字段。输出 token 取报告总输出与正文加推理之和的较大值。
- 升级保留原事件哈希和增量同步状态。已导入的记录不会自动改名或重新上报。CPAMP 看板可能按推理等级拆分展示同一个基础模型。
- CPAMP 可以按它自己的价格表显示估算，不是 Google 账单。已经经 CPA 并被 CPAMP 采集的同一流量，**不要再次导入**；网关原生事件与本地事件不保证互相去重。
- 读只读 SQLite 及其 WAL；跳过最近还在写入的库和已知进行中的步骤。无有效用量/时间戳的记录不凑数。字段映射依据提供的 SQLite/Protobuf 原型，AGY 升级改变格式可能需要更新解析；不支持只有加密文件、JSONL 或没有这些表的历史目录。
- 批量调用 [CPAMP 用量导入](https://github.com/cpamp-hq/cpamp/blob/main/apps/manager-server/internal/http/controller/usage/handler.go)；同一来源的稳定事件哈希和本地 SQLite 状态用于断点恢复。只有完整导入或 CPAMP 识别为已有记录后才记账。HTTP 出错会退避重试；已扫过且主库/WAL 都没变的文件不会重新打开。请勿为同一批历史轮换归属 Key 后再次回填（哈希会变）。
- 日常用 Linux 可看 `journalctl --user -u agy-cpamp-sync -f`。如需单次手动同步，先停常驻，然后用 `node sync.mjs`；排查时先用 `preview`（源码用 `--preview`）。旧的 `dry-run`（源码用 `--dry-run`）仍是兼容别名。若出现持续 `unreadable`，检查权限、数据库格式和 AGY 版本。

## 开发

```bash
npm test
python3 test/setup-pty.py  # Linux / macOS 普通用户，隔离的终端交互测试
```

不依赖外部 npm 包。测试用合成数据，不访问真实账号或 CPAMP 实例。

MIT
