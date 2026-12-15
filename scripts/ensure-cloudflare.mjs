import fs from "node:fs";

const D1_NAME = "telegram-interactive-bot";
const PLACEHOLDER_ID = "00000000-0000-0000-0000-000000000001";
const QUEUES = ["telegram-bot-delay", "telegram-bot-broadcast"];
const BUCKET = "telegram-bot-training";

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? "";
const token = process.env.CLOUDFLARE_API_TOKEN?.trim() ?? "";

function fail(message) {
  console.error(`::error::${message}`);
  throw new Error(message);
}

if (!token || !accountId) {
  fail("缺少 GitHub Secrets：CLOUDFLARE_API_TOKEN 和 CLOUDFLARE_ACCOUNT_ID。请在仓库 Settings → Secrets and variables → Actions 里添加后再重新运行。");
}

function alreadyExists(status, text) {
  return status === 409 || /already exists/i.test(text);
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
  return { status: response.status, data, raw };
}

async function ensureQueue(name) {
  const created = await cf("POST", `/accounts/${accountId}/queues`, { queue_name: name });
  if (created.data.success || alreadyExists(created.status, created.raw)) {
    console.log(`queue ${name} ok`);
    return;
  }
  fail(`创建队列 ${name} 失败：${errorText(created.data, created.raw)}`);
}

async function ensureBucket() {
  const created = await cf("PUT", `/accounts/${accountId}/r2/buckets/${BUCKET}`, { name: BUCKET });
  if (created.data.success || alreadyExists(created.status, created.raw)) {
    console.log(`r2 ${BUCKET} ok`);
    return;
  }
  fail(`创建 R2 桶 ${BUCKET} 失败：${errorText(created.data, created.raw)}`);
}

async function findD1() {
  const listed = await cf(
    "GET",
    `/accounts/${accountId}/d1/database?name=${encodeURIComponent(D1_NAME)}&per_page=100`,
  );
  if (!listed.data.success) fail(`查询 D1 失败：${errorText(listed.data, listed.raw)}`);
  const found = (listed.data.result ?? []).find((db) => db.name === D1_NAME && db.uuid && db.uuid !== PLACEHOLDER_ID);
  return found?.uuid ?? "";
}

async function ensureD1() {
  let id = await findD1();
  if (!id) {
    const created = await cf("POST", `/accounts/${accountId}/d1/database`, { name: D1_NAME });
    if (created.data.success) {
      id = created.data.result?.uuid ?? "";
    } else if (alreadyExists(created.status, created.raw)) {
      id = await findD1();
    } else {
      fail(`创建 D1 失败：${errorText(created.data, created.raw)}`);
    }
  }
  if (!id || id === PLACEHOLDER_ID) fail("没有拿到 D1 database_id");

  const path = "wrangler.toml";
  const text = fs.readFileSync(path, "utf8");
  const next = text.replace(/database_id = "[^"]*"/, `database_id = "${id}"`);
  if (!next.includes(`database_id = "${id}"`)) fail("wrangler.toml 里没有 database_id 可以替换");
  if (next !== text) fs.writeFileSync(path, next);
  console.log(`D1 ${D1_NAME} -> ${id}`);
}

for (const queue of QUEUES) await ensureQueue(queue);
await ensureBucket();
await ensureD1();
