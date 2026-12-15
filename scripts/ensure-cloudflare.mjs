import { spawnSync } from "node:child_process";
import fs from "node:fs";

const D1_NAME = "telegram-interactive-bot";
const PLACEHOLDER_ID = "00000000-0000-0000-0000-000000000001";
const QUEUES = ["telegram-bot-delay", "telegram-bot-broadcast"];
const BUCKET = "telegram-bot-training";

function wrangler(args) {
  const result = spawnSync("npx", ["wrangler", ...args], { encoding: "utf8" });
  return {
    ok: result.status === 0,
    out: `${result.stdout ?? ""}\n${result.stderr ?? ""}`,
  };
}

function ensureNamedResource(args) {
  const result = wrangler(args);
  if (result.ok || /already exists/i.test(result.out)) return;
  throw new Error(result.out.trim() || `${args.join(" ")} 失败`);
}

function readUuid(output) {
  const ids = [...output.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)]
    .map((match) => match[0])
    .filter((id) => id !== PLACEHOLDER_ID);
  return ids.at(-1) ?? "";
}

function ensureD1() {
  const info = wrangler(["d1", "info", D1_NAME, "--json"]);
  let id = "";
  if (info.ok) {
    const start = info.out.indexOf("{");
    const parsed = JSON.parse(info.out.slice(start));
    id = parsed.uuid || "";
  } else if (/Couldn't find a D1 DB/i.test(info.out)) {
    const created = wrangler(["d1", "create", D1_NAME]);
    if (!created.ok) throw new Error(created.out.trim() || "创建 D1 失败");
    id = readUuid(created.out);
  } else {
    throw new Error(info.out.trim() || "无法查询 D1 数据库");
  }
  if (!id) throw new Error("没有拿到 D1 database_id");
  const path = "wrangler.toml";
  const text = fs.readFileSync(path, "utf8");
  const next = text.replace(/database_id = "[^"]*"/, `database_id = "${id}"`);
  if (next === text) throw new Error("wrangler.toml 里没有 database_id 可以替换");
  fs.writeFileSync(path, next);
  console.log(`D1 ${D1_NAME} -> ${id}`);
}

for (const queue of QUEUES) ensureNamedResource(["queues", "create", queue]);
ensureNamedResource(["r2", "bucket", "create", BUCKET]);
ensureD1();
