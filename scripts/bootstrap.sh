#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

echo "创建 D1、队列和 R2。若资源已存在，对应命令会失败，可以忽略后继续。"
npx wrangler d1 create telegram-interactive-bot || true
npx wrangler queues create telegram-bot-delay || true
npx wrangler queues create telegram-bot-broadcast || true
npx wrangler r2 bucket create telegram-bot-training || true

cat <<'EOF'

把上面 d1 create 输出的 database_id 写入 wrangler.toml 的 database_id。
然后在 Cloudflare 控制台或用 wrangler secret put 设置：

  PLATFORM_BOT_TOKEN
  WEBHOOK_SECRET_TOKEN
  WEBHOOK_BASE_URL

WEBHOOK_BASE_URL 等域名绑定完成后再填，格式为 https://你的域名
EOF
