"""Entry point for a single scorekeeper on localhost."""

import csv
from io import StringIO
from pathlib import Path
import sqlite3

from flask import Flask, Response, jsonify, render_template, request
from werkzeug.exceptions import HTTPException

from league import Conflict, apply, backup, initialize, snapshot, transaction
from scoring import Invalid


def csv_text(value):
    # Keep user-supplied names as text in spreadsheet applications.
    return "'" + value if value.startswith(("=", "+", "-", "@")) else value


def export(state, kind):
    data = StringIO()
    out = csv.writer(data)
    teams = {t["id"]: csv_text(t["name"]) for t in state["teams"]}
    if kind == "standings":
        out.writerow(["排名", "隊伍", "場次", "勝", "敗", "得局", "失局", "局差"])
        for i, row in enumerate(state["standings"], 1):
            out.writerow([i, teams[row["id"]], row["played"], row["wins"], row["losses"],
                          row["won"], row["lost"], row["diff"]])
    else:
        stages = {"league": "例行賽", "semi1": "準決賽 A", "semi2": "準決賽 B", "final": "決賽"}
        statuses = {"live": "進行中", "next": "未開賽", "done": "已完賽"}
        out.writerow(["場次", "賽制", "桌次", "狀態", "甲隊", "乙隊", "甲得局", "乙得局", "勝隊"] +
                     [f"第{i}局{side}" for i in range(1, 6) for side in ("甲", "乙")])
        for i, row in enumerate(state["matches"], 1):
            sides = [teams[t] for t in row["teams"]]
            winner = sides[row["winner"]] if row["winner"] is not None else ""
            points = [p for game in row["games"] for p in game]
            out.writerow([i, stages[row["stage"]], row["court"], statuses[row["status"]],
                          *sides, *row["score"], winner, *points, *([""] * (10 - len(points)))])
    return Response("\ufeff" + data.getvalue(), mimetype="text/csv", headers={
        "Content-Disposition": f'attachment; filename="qingjiao-{kind}.csv"'
    })


def create_app(config=None):
    app = Flask(__name__)
    app.config.from_mapping(
        DATABASE=Path(app.instance_path) / "league.sqlite3", MAX_CONTENT_LENGTH=8192,
        TRUSTED_HOSTS=["127.0.0.1", "localhost", "[::1]"],
    )
    if config:
        app.config.update(config)
    path = Path(app.config["DATABASE"])
    path.parent.mkdir(parents=True, exist_ok=True)
    initialize(path)

    @app.before_request
    def local_only():
        if request.remote_addr not in ("127.0.0.1", "::1"):
            return jsonify(error="僅供本機使用。"), 403
        if request.method == "POST":
            if (request.headers.get("Origin", request.host_url.rstrip("/")) != request.host_url.rstrip("/")
                    or request.headers.get("Sec-Fetch-Site") == "cross-site"):
                return jsonify(error="不接受跨網站寫入。"), 403

    @app.after_request
    def headers(response):
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        if not request.path.startswith("/static/"):
            response.cache_control.no_store = True
        return response

    @app.errorhandler(HTTPException)
    def http_error(error):
        return jsonify(error="無效的請求。"), error.code

    @app.errorhandler(Invalid)
    def invalid(error):
        return jsonify(error=str(error)), 400

    @app.errorhandler(Conflict)
    def stale(error):
        return jsonify(error=str(error)), 409

    @app.errorhandler(sqlite3.OperationalError)
    def unavailable(error):
        app.logger.error("Database error: %s", error)
        return jsonify(error="暫時無法更新，請稍後重試。"), 503

    @app.get("/")
    def index():
        return render_template("index.html")

    @app.get("/api/state")
    def current():
        with transaction(path) as db:
            return jsonify(snapshot(db))

    @app.post("/api/<action>")
    def update(action):
        if action == "restore":
            request.max_content_length = 2 * 1024 * 1024 + 1024  # Backup plus revision and confirmation
        try:
            data = request.get_json(silent=True)
        except RecursionError:
            raise Invalid("檔案結構過於複雜。") from None
        if not isinstance(data, dict):
            raise Invalid("請提供 JSON 物件。")
        with transaction(path, write=True) as db:
            return jsonify(apply(db, action, data))

    @app.get("/export/league.json")
    def download_backup():
        with transaction(path) as db:
            response = jsonify(backup(db))
        response.headers["Content-Disposition"] = 'attachment; filename="qingjiao-league.json"'
        return response

    @app.get("/export/<kind>.csv")
    def download(kind):
        if kind not in ("standings", "matches"):
            raise Invalid("請選擇賽程或戰績。")
        with transaction(path) as db:
            return export(snapshot(db), kind)

    return app


if __name__ == "__main__":
    create_app().run(host="127.0.0.1", port=5000, debug=False)
