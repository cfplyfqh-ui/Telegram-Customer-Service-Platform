import crypto from "node:crypto";
import fs from "node:fs";

const D1_NAME = "telegram-interactive-bot";
const file = process.argv[2] || "scripts/import.sql";
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? "";
const token = process.env.CLOUDFLARE_API_TOKEN?.trim() ?? "";

if (!token || !accountId) {
  console.error("缺少 CLOUDFLARE_API_TOKEN 或 CLOUDFLARE_ACCOUNT_ID。");
  process.exit(1);
}
if (!fs.existsSync(file)) {
  console.error(`找不到 ${file}，先运行 python3 scripts/import_sqlite.py`);
  process.exit(1);
}

function errorText(data, raw) {
  const messages = [...(data?.errors ?? []), ...(data?.messages ?? [])]
    .map((item) => item?.message)
    .filter(Boolean);
  return messages.join("; ") || raw.trim() || "Cloudflare API 请求失败";
}

async function cf(method, path, body) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = {};
  }
  if (!response.ok || data.success === false) {
    throw new Error(`${method} ${path} 失败：${errorText(data, raw)}`);
  }
  return data.result;
}

async function findDatabase() {
  const listed = await cf("GET", `/accounts/${accountId}/d1/database?name=${encodeURIComponent(D1_NAME)}&per_page=100`);
  const found = (listed ?? []).find((db) => db.name === D1_NAME && db.uuid);
  if (!found) throw new Error(`账号里没有名为 ${D1_NAME} 的 D1 数据库`);
  return found.uuid;
}

async function scalar(databaseId, sql) {
  const result = await cf("POST", `/accounts/${accountId}/d1/database/${databaseId}/query`, { sql });
  const row = result?.[0]?.results?.[0] ?? {};
  return Number(row.n ?? 0);
}

async function importFile(databaseId) {
  const bytes = fs.readFileSync(file);
  const etag = crypto.createHash("md5").update(bytes).digest("hex");
  const init = await cf("POST", `/accounts/${accountId}/d1/database/${databaseId}/import`, {
    action: "init",
    etag,
  });
  let current = init;
  if (init.upload_url) {
    const uploaded = await fetch(init.upload_url, {
      method: "PUT",
      headers: { "Content-Length": String(bytes.length) },
      body: bytes,
    });
    if (!uploaded.ok) {
      throw new Error(`上传 SQL 失败：HTTP ${uploaded.status}`);
    }
    current = await cf("POST", `/accounts/${accountId}/d1/database/${databaseId}/import`, {
      action: "ingest",
      filename: init.filename,
      etag,
    });
  }
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (current.status === "complete") return current;
    if (current.status === "error") {
      throw new Error((current.errors ?? current.error ?? ["导入失败"]).join?.("\n") || "导入失败");
    }
    for (const line of current.messages ?? []) console.log(line);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    current = await cf("POST", `/accounts/${accountId}/d1/database/${databaseId}/import`, {
      action: "poll",
      current_bookmark: current.at_bookmark,
    });
  }
  throw new Error("导入超时，数据库会回到导入前的状态，可以重试");
}

const databaseId = await findDatabase();
const existingBots = await scalar(databaseId, "SELECT COUNT(*) AS n FROM service_system");
const existingChats = await scalar(databaseId, "SELECT COUNT(*) AS n FROM forum_chat_log");
if (existingBots > 0 || existingChats > 0) {
  console.error(`远程库已有 ${existingBots} 个机器人和 ${existingChats} 条聊天记录，已停止，避免覆盖。`);
  process.exit(1);
}

console.log(`开始导入 ${file}（${fs.statSync(file).size} 字节）`);
const done = await importFile(databaseId);
const bots = await scalar(databaseId, "SELECT COUNT(*) AS n FROM service_system");
const customers = await scalar(databaseId, "SELECT COUNT(*) AS n FROM service_customer");
const threads = await scalar(
  databaseId,
  "SELECT COUNT(*) AS n FROM (SELECT 1 FROM forum_chat_log GROUP BY system_id, message_thread_id)",
);
const messages = await scalar(databaseId, "SELECT COUNT(*) AS n FROM forum_chat_log");
console.log(
  `导入完成：机器人 ${bots}，客户 ${customers}，会话 ${threads}，消息 ${messages}。耗时 ${done?.result?.meta?.duration ?? done?.meta?.duration ?? ""}`,
);
