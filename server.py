import argparse
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from getpass import getpass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time

from flask import Flask, abort, g, jsonify, render_template, request, send_from_directory
from waitress import serve
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash

ROOT = Path(__file__).resolve().parent
WEB_ROOT = ROOT / "dist"
DEFAULT_DB = ROOT / "data" / "nutrition.sqlite3"
SESSION_COOKIE = "nutrition_session"
SESSION_LIFETIME = 7 * 24 * 60 * 60
PASSWORD_METHOD = "scrypt:131072:8:1"
USERNAME_PATTERN = re.compile(r"[a-z0-9][a-z0-9_.-]{2,31}")
MEALS = ("breakfast", "lunch", "dinner", "snack")
THEMES = {"classic", "apple"}
ENTRY_COLUMNS = "id, day, meal, name, calories, protein, carb, fat"
NUTRIENTS = ("calories", "protein", "carb", "fat")
SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS login_attempts (
    bucket TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_expiry ON login_attempts(expires);
CREATE TABLE IF NOT EXISTS settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    profile TEXT,
    ratios TEXT NOT NULL DEFAULT '[30,40,30]',
    theme TEXT NOT NULL DEFAULT 'classic' CHECK(theme IN ('classic','apple'))
);
CREATE TABLE IF NOT EXISTS weights (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    tenths_kg INTEGER NOT NULL CHECK(tenths_kg BETWEEN 250 AND 5000),
    PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS day_targets (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    calories INTEGER NOT NULL CHECK(calories BETWEEN 1 AND 20000),
    protein INTEGER CHECK(protein BETWEEN 0 AND 50000),
    carb INTEGER CHECK(carb BETWEEN 0 AND 50000),
    fat INTEGER CHECK(fat BETWEEN 0 AND 50000),
    PRIMARY KEY (user_id, day)
);
"""
INTAKE_SCHEMA = """
CREATE TABLE IF NOT EXISTS intake (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id TEXT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    meal TEXT NOT NULL CHECK(meal IN ('breakfast','lunch','dinner','snack')),
    name TEXT NOT NULL DEFAULT '',
    calories INTEGER NOT NULL CHECK(calories BETWEEN 0 AND 200000),
    protein INTEGER NOT NULL CHECK(protein BETWEEN 0 AND 50000),
    carb INTEGER NOT NULL CHECK(carb BETWEEN 0 AND 50000),
    fat INTEGER NOT NULL CHECK(fat BETWEEN 0 AND 50000),
    UNIQUE (user_id, request_id)
);
"""


def connect(path):
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def initialize(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect(path)) as db:
        db.execute("PRAGMA journal_mode = WAL")
        db.executescript(SCHEMA)
        with db:
            db.execute("BEGIN IMMEDIATE")
            settings_columns = {column["name"] for column in db.execute("PRAGMA table_info(settings)")}
            if "theme" not in settings_columns:
                db.execute("""ALTER TABLE settings ADD COLUMN theme TEXT NOT NULL DEFAULT 'classic'
                              CHECK(theme IN ('classic','apple'))""")
            target_columns = {column["name"] for column in db.execute("PRAGMA table_info(day_targets)")}
            for name in ("protein", "carb", "fat"):
                if name not in target_columns:
                    db.execute(f"ALTER TABLE day_targets ADD COLUMN {name} INTEGER CHECK({name} BETWEEN 0 AND 50000)")
            intake_columns = {column["name"] for column in db.execute("PRAGMA table_info(intake)")}
            legacy_intake = bool(intake_columns) and "id" not in intake_columns
            if legacy_intake:
                db.execute("ALTER TABLE intake RENAME TO intake_legacy")
            db.execute(INTAKE_SCHEMA)
            if legacy_intake:
                db.execute("""INSERT INTO intake(user_id, day, meal, calories, protein, carb, fat)
                              SELECT user_id, day, meal, calories, protein, carb, fat FROM intake_legacy""")
                db.execute("DROP TABLE intake_legacy")
            elif intake_columns and "name" not in intake_columns:
                db.execute("ALTER TABLE intake ADD COLUMN name TEXT NOT NULL DEFAULT ''")
            db.execute("CREATE INDEX IF NOT EXISTS intake_user_day ON intake(user_id, day, meal, id)")


def digest(token):
    return sha256(token.encode()).hexdigest()


def json_fields():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        abort(400, description="请提交有效的 JSON 数据。")
    return body


def validate_date(value):
    try:
        day = date.fromisoformat(value)
    except (ValueError, TypeError):
        abort(400, description="日期格式不正确。")
    # Accept the next UTC date so users east of UTC can log their local today.
    tomorrow_utc = datetime.now(timezone.utc).date() + timedelta(days=1)
    if day.isoformat() != value or not date(1900, 1, 1) <= day <= tomorrow_utc:
        abort(400, description="日期超出可记录范围。")
    return day


def tenths(value, low, high):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        abort(400, description="请输入有效数字。")
    try:
        scaled = Decimal(str(value)) * 10
        if scaled.is_finite() and low * 10 <= scaled <= high * 10 and scaled == int(scaled):
            return int(scaled)
    except InvalidOperation:
        pass
    abort(400, description="数字超出范围，最多填写一位小数。")


def profile_fields(body):
    if body.get("profile", False) is None:
        return None
    fields = {
        "activity": (1.2, 1.375, 1.55, 1.725, 1.9),
        "deficit": range(10, 21),
        "protein": (1.2, 1.6, 1.8, 2, 2.2),
        "fat": range(20, 36),
    }
    if body.get("sex") not in ("male", "female") or type(body.get("age")) is not int:
        abort(400, description="请核对性别和年龄。")
    age = body["age"]
    if not 18 <= age <= 120:
        abort(400, description="年龄须在 18 至 120 岁之间。")
    profile = {"sex": body["sex"], "age": age,
               "height": tenths(body.get("height"), 100, 250) / 10,
               "weight": tenths(body.get("weight"), 25, 500) / 10}
    for key, choices in fields.items():
        value = body.get(key)
        if type(value) not in (int, float) or value not in choices:
            abort(400, description="减脂参数超出允许范围。")
        profile[key] = value
    return profile


def meal_entry(row):
    return {"id": row["id"], "day": row["day"], "meal": row["meal"], "name": row["name"],
            **{key: row[key] / 10 for key in NUTRIENTS}}


def entry_name(body):
    name = body.get("name", "")
    if not isinstance(name, str) or len(name) > 100 or re.search(r"[\x00-\x1f\ud800-\udfff]", name):
        abort(400, description="名称请填写不超过 100 个字符的单行文本。")
    return name.strip()


def intake_values(body):
    return [tenths(body.get(key), 0, 20000 if key == "calories" else 5000) for key in NUTRIENTS]


def valid_day_target(value):
    if type(value) is not int or not 1 <= value <= 20000:
        abort(400, description="热量目标须为 1 至 20,000 kcal 的整数。")
    return value


def macro_target(value):
    return None if value is None else tenths(value, 0, 5000)


def day_target_values(body):
    values = body.get("targets")
    if not isinstance(values, dict):
        abort(400, description="请填写当日的热量和三大营养素目标。")
    return {
        "calories": valid_day_target(values.get("calories")),
        "protein": macro_target(values.get("protein")),
        "carb": macro_target(values.get("carb")),
        "fat": macro_target(values.get("fat")),
    }


def optional_day_targets(body):
    return None if body.get("targets") is None else day_target_values(body)


def target_payload(values):
    return {
        key: values[key] if key == "calories" or values[key] is None else values[key] / 10
        for key in NUTRIENTS
    }


def day_target_rows(db, user_id, start, end):
    rows = db.execute(
        "SELECT day, calories, protein, carb, fat FROM day_targets WHERE user_id = ? AND day BETWEEN ? AND ?",
        (user_id, start, end),
    )
    return {row["day"]: target_payload(row) for row in rows}


def upsert_day_target(db, user_id, day, targets):
    db.execute(
        """INSERT INTO day_targets(user_id, day, calories, protein, carb, fat)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, day) DO UPDATE SET
            calories = excluded.calories, protein = excluded.protein,
            carb = excluded.carb, fat = excluded.fat""",
        (user_id, day, targets["calories"], targets["protein"], targets["carb"], targets["fat"]),
    )


def prune_day_targets(db, user_id, days):
    placeholders = ",".join("?" for _ in days)
    db.execute(
        f"""DELETE FROM day_targets WHERE user_id = ? AND day IN ({placeholders})
        AND NOT EXISTS (SELECT 1 FROM intake
                        WHERE intake.user_id = day_targets.user_id AND intake.day = day_targets.day)""",
        (user_id, *days),
    )


def current_session(db):
    token = request.cookies.get(SESSION_COOKIE, "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return None
    return db.execute(
        """SELECT users.id, users.username, sessions.token_hash FROM sessions
        JOIN users ON users.id = sessions.user_id
        WHERE sessions.token_hash = ? AND sessions.expires > ?""",
        (digest(token), int(time.time())),
    ).fetchone()


def reserve_login(db, name, address, now):
    expires = now + 300
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM login_attempts WHERE expires <= ?", (now,))
        keys = (("ip:" + address, 40), ("user:" + name, 8))
        for key, limit in keys:
            row = db.execute("SELECT count FROM login_attempts WHERE bucket = ?", (key,)).fetchone()
            if row and row["count"] >= limit:
                return None
        for key, _ in keys:
            db.execute(
                """INSERT INTO login_attempts VALUES (?, 1, ?)
                ON CONFLICT(bucket) DO UPDATE SET count = login_attempts.count + 1""",
                (key, expires),
            )
    return [key for key, _ in keys]


def create_app(path, secure_cookie=False):
    initialize(path)
    app = Flask(__name__, static_folder=None, template_folder=str(WEB_ROOT))
    app.config["MAX_CONTENT_LENGTH"] = 512 * 1024
    dummy_hash = generate_password_hash(secrets.token_hex(32), method=PASSWORD_METHOD)

    @app.before_request
    def open_request():
        if request.path != "/" and not request.path.startswith("/api/"):
            return
        g.db = connect(path)
        g.user = current_session(g.db)
        if not request.path.startswith("/api/"):
            return
        if request.method in {"POST", "PUT", "DELETE"}:
            if request.headers.get("X-Nutrition-Request") != "1" or not request.is_json:
                abort(403, description="请求来源或格式无效。")
            if request.headers.get("Sec-Fetch-Site") not in (None, "same-origin"):
                abort(403, description="请从应用所在页面提交。")
        if request.path != "/api/login" and g.user is None:
            abort(401, description="请先登录。")

    @app.teardown_appcontext
    def close_request(_error):
        db = g.pop("db", None)
        if db is not None:
            db.close()

    @app.after_request
    def response_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "same-origin"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data:; object-src 'none'; "
            "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        )
        if not request.path.startswith("/assets/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.errorhandler(HTTPException)
    def http_error(error):
        if request.path.startswith("/api/"):
            return jsonify(error=error.description), error.code
        return error

    @app.get("/")
    def index():
        if g.user is None:
            return send_from_directory(WEB_ROOT, "login.html")
        row = g.db.execute("SELECT theme FROM settings WHERE user_id = ?", (g.user["id"],)).fetchone()
        return render_template("index.html", theme=row["theme"] if row else "classic")

    @app.get("/assets/<name>")
    def assets(name):
        if name not in {"style.css", "apple.css", "app.js", "model.js", "api.js", "intake.js", "calendar.js",
                        "theme.js", "login.js"}:
            abort(404)
        return send_from_directory(WEB_ROOT, name)

    @app.post("/api/login")
    def login():
        body = json_fields()
        name = body.get("username")
        password = body.get("password")
        if not isinstance(name, str) or not isinstance(password, str) or not 1 <= len(password) <= 128:
            abort(400, description="请填写用户名和密码。")
        name = name.strip().lower()
        if not USERNAME_PATTERN.fullmatch(name):
            abort(401, description="用户名或密码错误。")
        now = int(time.time())
        limits = reserve_login(g.db, name, request.remote_addr or "unknown", now)
        if limits is None:
            return jsonify(error="尝试次数过多，请稍后再试。"), 429, {"Retry-After": "300"}
        user = g.db.execute("SELECT id, password_hash FROM users WHERE username = ?", (name,)).fetchone()
        valid = check_password_hash(user["password_hash"] if user else dummy_hash, password)
        if not valid or user is None:
            abort(401, description="用户名或密码错误。")

        token = secrets.token_urlsafe(32)
        with g.db:
            g.db.execute("BEGIN IMMEDIATE")
            current = g.db.execute("SELECT password_hash FROM users WHERE id = ?", (user["id"],)).fetchone()
            if current is None or current["password_hash"] != user["password_hash"]:
                abort(401, description="用户名或密码错误。")
            g.db.execute("DELETE FROM sessions WHERE expires <= ?", (now,))
            if g.user:
                g.db.execute("DELETE FROM sessions WHERE token_hash = ?", (g.user["token_hash"],))
            g.db.execute("INSERT INTO sessions VALUES (?, ?, ?)",
                         (digest(token), user["id"], now + SESSION_LIFETIME))
            g.db.execute("DELETE FROM login_attempts WHERE bucket = ?", (limits[1],))
            g.db.execute("UPDATE login_attempts SET count = MAX(count - 1, 0) WHERE bucket = ?", (limits[0],))
        response = jsonify(ok=True)
        response.set_cookie(SESSION_COOKIE, token, max_age=SESSION_LIFETIME, httponly=True,
                            secure=secure_cookie, samesite="Strict", path="/")
        return response

    @app.post("/api/logout")
    def logout():
        with g.db:
            g.db.execute("DELETE FROM sessions WHERE token_hash = ?", (g.user["token_hash"],))
        response = jsonify(ok=True)
        response.delete_cookie(SESSION_COOKIE, path="/", secure=secure_cookie, httponly=True, samesite="Strict")
        return response

    @app.get("/api/bootstrap")
    def bootstrap():
        user_id = g.user["id"]
        settings = g.db.execute("SELECT profile, ratios, theme FROM settings WHERE user_id = ?", (user_id,)).fetchone()
        weights = g.db.execute("SELECT day, tenths_kg FROM weights WHERE user_id = ? ORDER BY day", (user_id,))
        return jsonify(
            username=g.user["username"],
            theme=settings["theme"] if settings else "classic",
            profile=json.loads(settings["profile"]) if settings and settings["profile"] else None,
            ratios=json.loads(settings["ratios"]) if settings else [30, 40, 30],
            weights={row["day"]: row["tenths_kg"] / 10 for row in weights},
        )

    def intake_period(start, end):
        records = g.db.execute(
            f"""SELECT {ENTRY_COLUMNS} FROM intake
            WHERE user_id = ? AND day BETWEEN ? AND ? ORDER BY day, meal, id""",
            (g.user["id"], start.isoformat(), end.isoformat()),
        )
        return jsonify(
            entries=[meal_entry(row) for row in records],
            targets=day_target_rows(g.db, g.user["id"], start.isoformat(), end.isoformat()),
        )

    @app.get("/api/calendar")
    def calendar_entries():
        if "start" in request.args or "end" in request.args:
            start = validate_date(request.args.get("start"))
            end = validate_date(request.args.get("end"))
            if start > end:
                abort(400, description="开始日期不能晚于结束日期。")
            return intake_period(start, end)
        month = request.args.get("month", "")
        match = re.fullmatch(r"(\d{4})-(0[1-9]|1[0-2])", month)
        if not match or not 1900 <= int(match.group(1)) <= 2100:
            abort(400, description="月份格式不正确。")
        year, month_number = int(match.group(1)), int(match.group(2))
        start = date(year, month_number, 1)
        end = date(year + month_number // 12, month_number % 12 + 1, 1) - timedelta(days=1)
        return intake_period(start, end)

    @app.put("/api/targets/<day>")
    def save_day_target(day):
        validate_date(day)
        targets = day_target_values(json_fields())
        with g.db:
            upsert_day_target(g.db, g.user["id"], day, targets)
        return jsonify(targets=target_payload(targets))

    @app.put("/api/theme")
    def save_theme():
        theme = json_fields().get("theme")
        if not isinstance(theme, str) or theme not in THEMES:
            abort(400, description="请选择有效的主题。")
        with g.db:
            g.db.execute(
                """INSERT INTO settings(user_id, theme) VALUES (?, ?)
                ON CONFLICT(user_id) DO UPDATE SET theme = excluded.theme""",
                (g.user["id"], theme),
            )
        return jsonify(theme=theme)

    @app.put("/api/profile")
    def profile():
        value = profile_fields(json_fields())
        with g.db:
            g.db.execute(
                """INSERT INTO settings(user_id, profile) VALUES (?, ?)
                ON CONFLICT(user_id) DO UPDATE SET profile = excluded.profile""",
                (g.user["id"], json.dumps(value) if value is not None else None),
            )
        return jsonify(ok=True)

    @app.put("/api/ratios")
    def save_ratios():
        values = json_fields().get("ratios")
        if (not isinstance(values, list) or len(values) != 3 or
                any(type(value) is not int or not 0 <= value <= 100 for value in values) or sum(values) != 100):
            abort(400, description="请输入三餐比例，合计须等于 100%。")
        with g.db:
            g.db.execute(
                """INSERT INTO settings(user_id, ratios) VALUES (?, ?)
                ON CONFLICT(user_id) DO UPDATE SET ratios = excluded.ratios""",
                (g.user["id"], json.dumps(values)),
            )
        return jsonify(ok=True)

    @app.route("/api/weights/<day>", methods=["PUT", "DELETE"])
    def weight(day):
        validate_date(day)
        with g.db:
            if request.method == "DELETE":
                g.db.execute("DELETE FROM weights WHERE user_id = ? AND day = ?", (g.user["id"], day))
            else:
                value = tenths(json_fields().get("weight"), 25, 500)
                g.db.execute(
                    """INSERT INTO weights VALUES (?, ?, ?)
                    ON CONFLICT(user_id, day) DO UPDATE SET tenths_kg = excluded.tenths_kg""",
                    (g.user["id"], day, value),
                )
        return jsonify(ok=True)

    @app.post("/api/weights/import")
    def import_weights():
        entries = json_fields().get("weights")
        if not isinstance(entries, dict) or not 1 <= len(entries) <= 10000:
            abort(400, description="导入文件须包含 1 至 10,000 条记录。")
        values = []
        for day, value in entries.items():
            validate_date(day)
            values.append((g.user["id"], day, tenths(value, 25, 500)))
        with g.db:
            cursor = g.db.executemany(
                "INSERT INTO weights VALUES (?, ?, ?) ON CONFLICT(user_id, day) DO NOTHING", values)
        return jsonify(inserted=cursor.rowcount)

    @app.get("/api/intake")
    def intake_history():
        end = validate_date(request.args.get("date"))
        days = request.args.get("days", "7")
        if days not in {"7", "14", "30"}:
            abort(400, description="请选择 7、14 或 30 天。")
        start = end - timedelta(days=int(days) - 1)
        return intake_period(start, end)

    @app.delete("/api/intake")
    def delete_intake_days():
        dates = json_fields().get("dates")
        if (not isinstance(dates, list) or not 1 <= len(dates) <= 366
                or any(not isinstance(value, str) for value in dates)):
            abort(400, description="请选择要删除的日期。")
        unique = list(dict.fromkeys(dates))
        for value in unique:
            validate_date(value)
        placeholders = ",".join("?" for _ in unique)
        with g.db:
            cursor = g.db.execute(
                f"DELETE FROM intake WHERE user_id = ? AND day IN ({placeholders})",
                (g.user["id"], *unique),
            )
            prune_day_targets(g.db, g.user["id"], unique)
        return jsonify(deleted=cursor.rowcount)

    @app.post("/api/intake/<day>/<meal>")
    def add_intake(day, meal):
        validate_date(day)
        if meal not in MEALS:
            abort(400, description="请选择有效餐次。")
        body = json_fields()
        token = body.get("request_id")
        if not isinstance(token, str) or not re.fullmatch(r"[a-f0-9]{32}", token):
            abort(400, description="追加请求无效，请刷新页面后重试。")
        values = intake_values(body)
        targets = optional_day_targets(body)
        user_id = g.user["id"]
        with g.db:
            cursor = g.db.execute(
                """INSERT INTO intake(user_id, day, meal, request_id, name, calories, protein, carb, fat)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, request_id) DO NOTHING""",
                (user_id, day, meal, token, entry_name(body), *values),
            )
            row = g.db.execute(f"SELECT {ENTRY_COLUMNS} FROM intake WHERE user_id = ? AND request_id = ?",
                               (user_id, token)).fetchone()
            if row["day"] != day or row["meal"] != meal:
                abort(409, description="此追加请求已用于另一餐次。")
            if targets is not None:
                upsert_day_target(g.db, user_id, day, targets)
        return jsonify(entry=meal_entry(row)), 201 if cursor.rowcount else 200

    @app.route("/api/intake/entries/<int:entry_id>", methods=["PUT", "DELETE"])
    def change_intake(entry_id):
        if entry_id > 2**63 - 1:
            abort(404, description="这笔记录已不存在。")
        lookup = (g.user["id"], entry_id)
        with g.db:
            if request.method == "DELETE":
                row = g.db.execute("SELECT day FROM intake WHERE user_id = ? AND id = ?", lookup).fetchone()
                g.db.execute("DELETE FROM intake WHERE user_id = ? AND id = ?", lookup)
                if row is not None:
                    prune_day_targets(g.db, g.user["id"], [row["day"]])
                return jsonify(ok=True)
            body = json_fields()
            values = intake_values(body)
            targets = optional_day_targets(body)
            cursor = g.db.execute(
                """UPDATE intake SET name = COALESCE(?, name), calories = ?, protein = ?, carb = ?, fat = ?
                WHERE user_id = ? AND id = ?""",
                (entry_name(body) if "name" in body else None, *values, *lookup),
            )
            if not cursor.rowcount:
                abort(404, description="这笔记录已不存在。")
            row = g.db.execute(f"SELECT {ENTRY_COLUMNS} FROM intake WHERE user_id = ? AND id = ?", lookup).fetchone()
            if targets is not None:
                upsert_day_target(g.db, g.user["id"], row["day"], targets)
        return jsonify(entry=meal_entry(row))

    return app


def manage_user(path, action, username):
    username = username.strip().lower()
    if not USERNAME_PATTERN.fullmatch(username):
        raise SystemExit("用户名须为 3–32 位英文字母、数字或 . _ -，并以字母或数字开头。")
    password = getpass("密码（至少 12 个字符）: ")
    if not 12 <= len(password) <= 128:
        raise SystemExit("密码长度须在 12 至 128 个字符之间。")
    if password != getpass("再次输入密码: "):
        raise SystemExit("两次密码输入不同。")
    password_hash = generate_password_hash(password, method=PASSWORD_METHOD)
    initialize(path)
    with closing(connect(path)) as db, db:
        if action == "create-user":
            try:
                db.execute("INSERT INTO users(username, password_hash) VALUES (?, ?)", (username, password_hash))
            except sqlite3.IntegrityError:
                raise SystemExit("用户名已存在。") from None
        else:
            user = db.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
            if user is None:
                raise SystemExit("找不到该用户。")
            db.execute("UPDATE users SET password_hash = ? WHERE id = ?", (password_hash, user["id"]))
            db.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
            db.execute("DELETE FROM login_attempts WHERE bucket = ?", ("user:" + username,))
    print("账号已创建。" if action == "create-user" else "密码已更改，旧会话已注销。")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description="个人减脂饮食计算器")
    parser.add_argument("--db", type=Path, default=Path(os.environ.get("NUTRITION_DB", DEFAULT_DB)))
    commands = parser.add_subparsers(dest="action", required=True)
    run = commands.add_parser("serve")
    run.add_argument("--host", default="127.0.0.1")
    run.add_argument("--port", type=int, default=8080)
    run.add_argument("--secure-cookie", action="store_true", default=os.environ.get("NUTRITION_SECURE_COOKIE") == "1")
    for command in ("create-user", "reset-password"):
        commands.add_parser(command).add_argument("username")
    args = parser.parse_args()
    if args.action == "serve":
        app = create_app(args.db, secure_cookie=args.secure_cookie)
        print(f"Listening on {args.host}:{args.port}", flush=True)
        serve(app, host=args.host, port=args.port, threads=4,
              max_request_body_size=512 * 1024, max_request_header_size=16384)
    else:
        manage_user(args.db, args.action, args.username)


if __name__ == "__main__":
    main()
