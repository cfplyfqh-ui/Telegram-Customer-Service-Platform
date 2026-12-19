#!/usr/bin/env python3
"""把现有 SQLite 和 users/*.tsv 导出成 D1 可执行的 SQL。"""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]
DEFAULT_DB = REPO_ROOT / "assets" / "db.sqlite3"
DEFAULT_USERS = REPO_ROOT / "users"
DEFAULT_OUT = SCRIPT_DIR / "import.sql"


def normalize_time(value: object) -> object:
    if value is None:
        return None
    text = str(value).strip()
    if len(text) == 19 and text[4] == "-" and text[10] == " ":
        return f"{text[:10]}T{text[11:]}.000Z"
    if text.endswith("+00:00") and len(text) >= 25 and text[10] == "T":
        return f"{text[:19]}.000Z"
    return text


def sql_literal(value: object) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value.is_integer():
            return str(int(value))
        return str(value)
    text = str(value).replace("'", "''")
    return f"'{text}'"


def table_columns(conn: sqlite3.Connection, table: str) -> list[str]:
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    return [row[1] for row in rows]


def emit_inserts(
    conn: sqlite3.Connection,
    table: str,
    dest_columns: list[str],
    transform=None,
) -> list[str]:
    source_columns = table_columns(conn, table)
    if not source_columns:
        return []
    picked = [column for column in dest_columns if column in source_columns]
    if not picked:
        return []
    lines = []
    rows = conn.execute(
        f"SELECT {', '.join(picked)} FROM {table} ORDER BY rowid"
    ).fetchall()
    for row in rows:
        record = dict(zip(picked, row))
        if transform:
            record = transform(record)
        for column in ("created_at", "updated_at", "last_chat_at"):
            if column in record:
                record[column] = normalize_time(record[column])
        columns = list(record.keys())
        values = ", ".join(sql_literal(record[column]) for column in columns)
        lines.append(
            f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({values});"
        )
    return lines


def load_users(users_dir: Path) -> dict[str, dict[int, tuple[str, str, str]]]:
    grouped: dict[str, dict[int, tuple[str, str, str]]] = {}
    if not users_dir.exists():
        return grouped
    for path in users_dir.glob("*/users.tsv"):
        bot_username = path.parent.name
        people: dict[int, tuple[str, str, str]] = {}
        for raw in path.read_text(encoding="utf-8").splitlines():
            parts = raw.split("\t")
            if len(parts) < 4:
                continue
            try:
                user_id = int(parts[1])
            except ValueError:
                continue
            people[user_id] = (parts[0], parts[2], parts[3])
        if people:
            grouped[bot_username] = people
    return grouped


def main() -> int:
    db_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_DB
    users_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_USERS
    out_path = Path(sys.argv[3]) if len(sys.argv) > 3 else DEFAULT_OUT
    if not db_path.exists():
        print(f"找不到数据库：{db_path}", file=sys.stderr)
        return 1

    conn = sqlite3.connect(db_path)
    statements: list[str] = []
    statements += emit_inserts(
        conn,
        "platform_user",
        ["id", "tg_user_id", "tg_username", "created_at"],
    )
    statements += emit_inserts(
        conn,
        "service_system",
        [
            "id",
            "owner_tg_user_id",
            "bot_token",
            "bot_username",
            "group_id",
            "rate_limit_seconds",
            "verify_enabled",
            "webhook_url",
            "created_at",
        ],
    )
    statements += emit_inserts(
        conn,
        "service_customer",
        [
            "id",
            "system_id",
            "tg_user_id",
            "tg_username",
            "first_name",
            "last_name",
            "is_premium",
            "verified",
            "verify_answer",
            "last_message_time",
            "message_thread_id",
            "created_at",
            "updated_at",
        ],
    )
    statements += emit_inserts(
        conn,
        "forum_status",
        ["id", "system_id", "chat_id", "message_thread_id", "status"],
    )
    statements += emit_inserts(
        conn,
        "message_map",
        ["id", "system_id", "user_chat_message_id", "group_chat_message_id", "user_id"],
    )
    statements += emit_inserts(
        conn,
        "forum_chat_log",
        [
            "id",
            "system_id",
            "message_thread_id",
            "direction",
            "from_user_id",
            "from_username",
            "message_id",
            "message_text",
            "created_at",
        ],
    )

    systems = conn.execute("SELECT id, bot_username FROM service_system").fetchall()
    system_ids = {username: system_id for system_id, username in systems}
    for bot_username, people in load_users(users_dir).items():
        system_id = system_ids.get(bot_username)
        if system_id is None:
            continue
        for user_id, (nickname, last_broadcast, last_chat_at) in people.items():
            statements.append(
                "UPDATE service_customer SET "
                f"nickname = {sql_literal(nickname)}, "
                f"last_broadcast = {sql_literal(last_broadcast or '-')}, "
                f"last_chat_at = {sql_literal(normalize_time(last_chat_at))} "
                f"WHERE system_id = {int(system_id)} AND tg_user_id = {int(user_id)};"
            )
    out_path.write_text("\n".join(statements) + "\n", encoding="utf-8")
    print(f"已写入 {out_path} ，共 {len(statements)} 条数据语句。")
    print("下一步：node scripts/import-remote.mjs")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
