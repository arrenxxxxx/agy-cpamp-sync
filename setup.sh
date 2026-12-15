#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
command -v node >/dev/null || { echo '需要 Node.js 24+' >&2; exit 1; }
node -e 'if (+process.versions.node.split(".")[0]<24)process.exit(1)' || { echo '需要 Node.js 24+' >&2; exit 1; }
if (( $# > 0 )); then
  [[ $# = 1 && ( $1 = status || $1 = uninstall ) ]] || { echo '用法：bash setup.sh [status|uninstall]' >&2; exit 2; }
  exec node setup.mjs "$1"
fi
[[ -t 0 ]] || { echo '请在交互式终端运行安装脚本。' >&2; exit 2; }
read -r -p 'CPAMP 地址（https://...）: ' host
read -rs -p 'CPAMP 管理 Key（输入不回显）: ' admin; printf '\n'
read -rs -p 'CPA 客户端真实 API Key（只转成哈希，不保存原值；也可留空填哈希）: ' client; printf '\n'
hash=''
if [[ -z "$client" ]]; then read -rs -p 'CPA 客户端 Key 的 SHA-256: ' hash; printf '\n'; fi
read -r -p 'AGY 账号邮箱（用于 CPAMP 归属，会随统计发送到你的 CPAMP）: ' email
read -r -p 'AGY 数据库目录（回车自动探测）: ' dirs
default_since="$(date -u +'%Y-%m-%d')"
read -r -p "回填起始日 UTC [默认 $default_since；输入 all 回填全部]: " since
since="${since:-$default_since}"
[[ "$since" != all ]] || since=''
read -r -p '确认这是你的 CPAMP，且这些 AGY 记录未由同一网关统计（输入 yes 开始）: ' ok
[[ "$ok" == yes ]] || { echo '已取消，未保存配置。'; exit 1; }
printf '%s\n' "$host" "$admin" "$client" "$email" "$dirs" "$since" "$hash" | node setup.mjs install
