import { htmlEscape } from "../env";

export type NavKey = "home" | "settings" | "systems" | "users" | "chats" | "notices";

const NAV: { key: NavKey; href: string; label: string }[] = [
  { key: "home", href: "/admin", label: "概览" },
  { key: "settings", href: "/admin/settings", label: "平台设置" },
  { key: "systems", href: "/admin/systems", label: "客服机器人" },
  { key: "users", href: "/admin/users", label: "用户" },
  { key: "chats", href: "/admin/chats", label: "历史会话" },
  { key: "notices", href: "/admin/notices", label: "系统通知" },
];

export function esc(value: unknown): string {
  return htmlEscape(value === null || value === undefined ? "" : String(value));
}

export function layout(options: {
  title: string;
  active: NavKey;
  body: string;
  notice?: string;
  error?: string;
}): string {
  const nav = NAV.map(
    (item) =>
      `<a class="${item.key === options.active ? "active" : ""}" href="${item.href}">${item.label}</a>`,
  ).join("");
  const notice = options.notice ? `<p class="notice">${esc(options.notice)}</p>` : "";
  const error = options.error ? `<p class="error">${esc(options.error)}</p>` : "";
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${esc(options.title)}</title>
  <style>
    :root { color-scheme: light; --ink: #1c1917; --muted: #57534e; --line: #e7e5e4; --paper: #f6f4f1; --card: #fff; --teal: #0f766e; --teal-ink: #134e4a; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 15px/1.5 "Segoe UI", "PingFang SC", sans-serif; color: var(--ink); background: var(--paper); }
    a { color: var(--teal-ink); }
    .shell { display: grid; grid-template-columns: 200px 1fr; min-height: 100vh; }
    aside { background: #292524; color: #f5f5f4; padding: 24px 16px; }
    aside strong { display: block; font-size: 14px; letter-spacing: .04em; margin-bottom: 20px; }
    aside a { display: block; color: #e7e5e4; text-decoration: none; padding: 8px 10px; border-radius: 8px; margin-bottom: 4px; }
    aside a.active, aside a:hover { background: #44403c; color: white; }
    main { padding: 28px 32px 48px; max-width: 1100px; }
    h1 { font-size: 24px; margin: 0 0 16px; }
    h2 { font-size: 18px; margin: 28px 0 12px; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
    .card, .panel { background: var(--card); border: 1px solid var(--line); border-radius: 12px; }
    .card { padding: 14px 16px; }
    .card b { display: block; font-size: 26px; font-variant-numeric: tabular-nums; }
    .card span { color: var(--muted); font-size: 13px; }
    table { width: 100%; border-collapse: collapse; background: var(--card); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
    th { font-size: 12px; color: var(--muted); font-weight: 600; background: #fafaf9; }
    tr:last-child td { border-bottom: 0; }
    .notice, .error { padding: 10px 12px; border-radius: 8px; }
    .notice { background: #ecfdf5; color: #065f46; }
    .error { background: #fef2f2; color: #991b1b; }
    form.stack { display: grid; gap: 14px; max-width: 720px; }
    label { display: grid; gap: 6px; font-size: 13px; color: var(--muted); }
    input[type="text"], input[type="password"], input[type="number"], textarea, select {
      width: 100%; font: inherit; color: var(--ink); border: 1px solid #d6d3d1; border-radius: 8px; padding: 8px 10px; background: white;
    }
    textarea { min-height: 88px; resize: vertical; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    button, .button { border: 0; background: var(--teal); color: white; border-radius: 8px; padding: 8px 14px; font: inherit; cursor: pointer; text-decoration: none; display: inline-block; }
    button.secondary, .button.secondary { background: #44403c; }
    button.danger { background: #b91c1c; }
    .bars { display: grid; grid-template-columns: repeat(7, 1fr); gap: 8px; align-items: end; height: 140px; }
    .bars div { background: #ccfbf1; border-radius: 8px 8px 0 0; min-height: 4px; position: relative; }
    .bars span { position: absolute; top: -22px; left: 0; right: 0; text-align: center; font-size: 12px; color: var(--muted); }
    .meta { color: var(--muted); font-size: 13px; }
    .pager { display: flex; gap: 12px; margin-top: 12px; }
    .chat { display: grid; gap: 8px; }
    .bubble { max-width: 680px; padding: 10px 12px; border-radius: 12px; background: white; border: 1px solid var(--line); }
    .bubble.staff { margin-left: 48px; background: #f0fdfa; }
    .login { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
    .login form { width: min(420px, 100%); background: white; border: 1px solid var(--line); border-radius: 16px; padding: 24px; display: grid; gap: 14px; }
    @media (max-width: 800px) { .shell { grid-template-columns: 1fr; } aside { padding: 12px; } aside nav { display: flex; gap: 6px; overflow: auto; } main { padding: 18px; } }
  </style>
</head>
<body>
  <div class="shell">
    <aside>
      <strong>客服平台后台</strong>
      <nav>${nav}</nav>
      <form method="post" action="/admin/logout" style="margin-top:24px"><button class="secondary" type="submit">退出</button></form>
    </aside>
    <main>
      <h1>${esc(options.title)}</h1>
      ${notice}${error}
      ${options.body}
    </main>
  </div>
</body>
</html>`;
}

export function loginPage(error?: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>登录后台</title>
  <style>
    body { margin: 0; font: 15px/1.5 "Segoe UI", "PingFang SC", sans-serif; background: #f6f4f1; color: #1c1917; }
    .login { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
    form { width: min(420px, 100%); background: white; border: 1px solid #e7e5e4; border-radius: 16px; padding: 24px; display: grid; gap: 14px; }
    h1 { margin: 0; font-size: 22px; }
    label { display: grid; gap: 6px; font-size: 13px; color: #57534e; }
    input { font: inherit; padding: 8px 10px; border: 1px solid #d6d3d1; border-radius: 8px; }
    button { border: 0; background: #0f766e; color: white; border-radius: 8px; padding: 10px 14px; font: inherit; cursor: pointer; }
    .error { color: #991b1b; margin: 0; }
    p { color: #57534e; margin: 0; }
  </style>
</head>
<body>
  <div class="login">
    <form method="post" action="/admin/login">
      <h1>客服平台后台</h1>
      <p>使用后台密码登录。首次部署时，密码来自 Worker Secret <code>ADMIN_PASSWORD</code>。</p>
      ${error ? `<p class="error">${esc(error)}</p>` : ""}
      <label>密码<input type="password" name="password" autocomplete="current-password" required></label>
      <button type="submit">登录</button>
    </form>
  </div>
</body>
</html>`;
}

export function pager(base: string, page: number, total: number, size: number): string {
  const pages = Math.max(1, Math.ceil(total / size));
  const prev = page > 0 ? `<a href="${base}${base.includes("?") ? "&" : "?"}page=${page - 1}">上一页</a>` : "";
  const next = page + 1 < pages ? `<a href="${base}${base.includes("?") ? "&" : "?"}page=${page + 1}">下一页</a>` : "";
  return `<div class="pager"><span class="meta">第 ${page + 1} / ${pages} 页，共 ${total} 条</span>${prev}${next}</div>`;
}

export function bars(days: { day: string; count: number }[]): string {
  const max = Math.max(1, ...days.map((day) => day.count));
  return `<div class="bars">${days
    .map((day) => {
      const height = Math.round((day.count / max) * 100);
      return `<div style="height:${height}%"><span>${day.count}</span></div>`;
    })
    .join("")}</div><p class="meta">${days.map((day) => day.day.slice(5)).join(" · ")}</p>`;
}
