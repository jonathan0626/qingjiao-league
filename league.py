"""SQLite repository and atomic league operations."""

import json
import sqlite3
import unicodedata
from contextlib import closing, contextmanager

from scoring import Invalid, standings, summarize


class Conflict(Exception):
    """Another tab has already recorded a change."""


SCHEMA = """
CREATE TABLE IF NOT EXISTS league (
    id INTEGER PRIMARY KEY CHECK(id=1),
    title TEXT NOT NULL,
    sample INTEGER NOT NULL CHECK(sample IN (0,1)),
    revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS teams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    normalized TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stage TEXT NOT NULL CHECK(stage IN ('league','semi1','semi2','final')),
    home INTEGER NOT NULL REFERENCES teams(id),
    away INTEGER NOT NULL REFERENCES teams(id),
    court INTEGER NOT NULL CHECK(court BETWEEN 1 AND 32),
    first INTEGER NOT NULL CHECK(first IN (0,1)),
    games TEXT NOT NULL DEFAULT '[]',
    CHECK(home<>away)
);
CREATE UNIQUE INDEX IF NOT EXISTS round_slot ON matches(stage) WHERE stage <> 'league';
CREATE TABLE IF NOT EXISTS points (
    id INTEGER PRIMARY KEY,
    match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    previous TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS point_order ON points(match_id, id);
"""


@contextmanager
def transaction(path, *, write=False):
    with closing(sqlite3.connect(path, timeout=4)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        with db:
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db


def initialize(path):
    with closing(sqlite3.connect(path)) as db:
        db.executescript(SCHEMA)
    with transaction(path, write=True) as db:
        if db.execute("SELECT 1 FROM league").fetchone() is None:
            db.execute("INSERT INTO league VALUES (1, '青椒小聯賽', 1, 0)")
            demo(db)


def demo(db):
    ids = []
    for name in ("交大機械", "清大動機", "交大土木", "交大電物", "清大資工", "清大工院"):
        ids.append(db.execute("INSERT INTO teams(name, normalized) VALUES (?,?)", (name, name)).lastrowid)
    # Each pair meets once. The tenth match is ready for the first tap.
    fixtures = [
        (0, 3, [[11, 6], [11, 8], [11, 4]]),
        (1, 4, [[11, 9], [9, 11], [11, 7], [11, 8]]),
        (2, 5, [[11, 8], [12, 10], [11, 6]]),
        (0, 4, [[11, 7], [8, 11], [11, 6], [11, 5]]),
        (3, 5, [[11, 9], [11, 6], [9, 11], [11, 5]]),
        (1, 2, [[7, 11], [11, 8], [9, 11], [11, 9], [12, 10]]),
        (0, 5, [[11, 9], [11, 6], [11, 8]]),
        (2, 4, [[11, 9], [9, 11], [12, 10], [11, 5]]),
        (1, 3, [[8, 11], [11, 9], [5, 11], [9, 11]]),
        (0, 1, [[11, 8], [9, 11], [11, 6], [8, 6]]),
        (2, 3, []), (4, 5, []), (0, 2, []), (1, 5, []), (3, 4, []),
    ]
    for i, (home, away, games) in enumerate(fixtures):
        match_id = insert_match(db, "league", [ids[home], ids[away]], 1 + i % 3, 0, games)
        if games and summarize(games)["status"] == "live":
            previous = games[:-1] + [[7, 6]]
            db.execute("INSERT INTO points(match_id, previous) VALUES (?, ?)", (match_id, json.dumps(previous)))


def snapshot(db):
    info = db.execute("SELECT title,sample,revision FROM league").fetchone()
    teams = [dict(t) for t in db.execute("SELECT id,name FROM teams ORDER BY id")]
    matches = []
    for row in db.execute("""
        SELECT m.*, EXISTS(SELECT 1 FROM points WHERE match_id=m.id) AS undoable
        FROM matches AS m ORDER BY id
    """):
        matches.append({
            "id": row["id"], "stage": row["stage"], "court": row["court"],
            "teams": [row["home"], row["away"]], "first": row["first"],
            "undoable": bool(row["undoable"]),
            **summarize(json.loads(row["games"]), row["first"]),
        })
    return {**dict(info), "teams": teams, "matches": matches, "standings": standings(teams, matches)}


def number(value, low=1, high=2**63 - 1):
    if type(value) is not int or not low <= value <= high:
        raise Invalid("編號或數值超出可用範圍。")
    return value


def label(value, limit):
    if not isinstance(value, str):
        raise Invalid("請填寫名稱。")
    name = unicodedata.normalize("NFKC", value).strip()
    if not 1 <= len(name) <= limit or any(unicodedata.category(c).startswith("C") for c in name):
        raise Invalid(f"名稱須為 1 至 {limit} 個可見字元。")
    return name


def find(items, index):
    number(index)
    for item in items:
        if item["id"] == index:
            return item
    raise Invalid("找不到指定的隊伍或場次。")


def insert_match(db, stage, teams, court, first=0, games=None):
    return db.execute(
        "INSERT INTO matches(stage, home, away, court, first, games) VALUES (?,?,?,?,?,?)",
        (stage, *teams, court, first, json.dumps(games or [])),
    ).lastrowid


def change_team(db, action, data, state):
    index = data.get("id")
    if index is not None:
        find(state["teams"], index)
    if action == "drop-team":
        number(index)
        if any(index in m["teams"] for m in state["matches"]):
            raise Invalid("已有關聯場次，請先調整賽程。")
        db.execute("DELETE FROM teams WHERE id=?", (index,))
        return
    name = label(data.get("name"), 12)
    normalized = name.casefold()
    if db.execute("SELECT 1 FROM teams WHERE normalized=? AND id<>?", (normalized, index or 0)).fetchone():
        raise Invalid("這個隊名已經使用。")
    if index is None:
        db.execute("INSERT INTO teams(name,normalized) VALUES (?,?)", (name, normalized))
    else:
        db.execute("UPDATE teams SET name=?,normalized=? WHERE id=?", (name, normalized, index))


def check_live(state, index, games):
    if summarize(games)["status"] != "live":
        return
    if any(m["status"] == "live" and m["id"] != index for m in state["matches"]):
        raise Invalid("已有一場比賽進行中，請先完成該場或編輯為未開賽。")


def fixture(db, data, state, current):
    index = current["id"] if current else None
    teams = data.get("teams")
    if not isinstance(teams, list) or len(teams) != 2 or teams[0] == teams[1]:
        raise Invalid("請選擇兩支不同的隊伍。")
    for team in teams:
        find(state["teams"], team)
    if current and current["stage"] != "league" and teams != current["teams"]:
        raise Invalid("淘汰賽對戰組合由晉級結果決定。")
    first = number(data.get("first", 0), 0, 1)
    court = number(data.get("court"), 1, 32)
    games = summarize(data.get("games", []))["games"]
    check_live(state, index, games)
    if not current:
        insert_match(db, "league", teams, court, first, games)
        return
    db.execute("UPDATE matches SET home=?,away=?,court=?,first=?,games=? WHERE id=?",
               (*teams, court, first, json.dumps(games), index))
    if games != current["games"] or teams != current["teams"]:
        db.execute("DELETE FROM points WHERE match_id=?", (index,))


def score(db, action, data, state, match):
    index, games = match["id"], match["games"]
    if action == "undo":
        last = db.execute("SELECT id,previous FROM points WHERE match_id=? ORDER BY id DESC LIMIT 1",
                          (index,)).fetchone()
        if last is None:
            raise Invalid("尚無可以撤銷的得分。")
        games = json.loads(last["previous"])
        db.execute("DELETE FROM points WHERE id=?", (last["id"],))
    elif action == "start":
        if match["status"] != "next":
            raise Invalid("此場比賽已開賽。")
        games = [[0, 0]]
    else:
        if match["status"] != "live":
            raise Invalid("請在進行中的比賽記分。")
        side = number(data.get("side"), 0, 1)
        db.execute("INSERT INTO points(match_id,previous) VALUES (?,?)", (index, json.dumps(games)))
        games[-1][side] += 1
        games = summarize(games)["games"]
    check_live(state, index, games)
    db.execute("UPDATE matches SET games=? WHERE id=?", (json.dumps(games), index))


def semifinal_pairs(state):
    if len(state["teams"]) < 4 or not all(r["played"] for r in state["standings"]):
        raise Invalid("至少需要四隊，且每隊都要有完賽紀錄。")
    if any(m["stage"] == "league" and m["status"] != "done" for m in state["matches"]):
        raise Invalid("請先完成所有例行賽。")
    a, b, c, d = (r["id"] for r in state["standings"][:4])
    return [a, d], [b, c]


def finalists(matches):
    return [m["teams"][m["winner"]] for m in matches
            if m["stage"] in ("semi1", "semi2") and m["status"] == "done"]


def reconcile_final(db):
    matches = snapshot(db)["matches"]
    final = next((m for m in matches if m["stage"] == "final"), None)
    winners = finalists(matches)
    if final:
        if final["teams"] == winners:
            return
        if final["games"]:
            raise Invalid("更改晉級隊伍前，請先將決賽改為未開賽。")
        if len(winners) == 2:
            db.execute("UPDATE matches SET home=?, away=? WHERE id=?", (*winners, final["id"]))
        else:
            db.execute("DELETE FROM matches WHERE id=?", (final["id"],))
    elif len(winners) == 2:
        insert_match(db, "final", winners, 1)


def backup(db):
    """Use registration order for team references, never local database keys."""
    state = snapshot(db)
    positions = {t["id"]: i for i, t in enumerate(state["teams"])}
    history = {}
    for p in db.execute("SELECT match_id,previous FROM points ORDER BY id"):
        history.setdefault(p["match_id"], []).append(json.loads(p["previous"]))
    return {
        "format": "qingjiao-league/1", "title": state["title"], "sample": state["sample"],
        "teams": [t["name"] for t in state["teams"]],
        "matches": [
            {"stage": m["stage"], "teams": [positions[i] for i in m["teams"]],
             "court": m["court"], "first": m["first"], "games": m["games"],
             "undo": history.get(m["id"], [])}
            for m in state["matches"]
        ],
    }


def validate_history(history, games):
    if not isinstance(history, list):
        raise Invalid("缺少撤銷紀錄。")
    for previous in reversed(history):
        # A game-winning tap can append a blank game as well as adding a point.
        before = summarize(previous)
        if len(games) == len(previous) + 1 and games[-1] == [0, 0]:
            games = games[:-1]
        if (before["status"] != "live" or before["games"] != previous or
                len(games) != len(previous) or games[:-1] != previous[:-1] or
                [a - b for a, b in zip(games[-1], previous[-1])] not in ([1, 0], [0, 1])):
            raise Invalid("撤銷紀錄與逐局比分不符。")
        games = previous


def validate_bracket(state):
    matches = state["matches"]
    if sum(m["status"] == "live" for m in matches) > 1:
        raise Invalid("同一時間只能有一場比賽進行中。")
    rounds = [m for m in matches if m["stage"] != "league"]
    if not rounds:
        return
    a, b = semifinal_pairs(state)
    expected = [("semi1", a), ("semi2", b)]
    winners = finalists(rounds)
    if len(winners) == 2:
        expected.append(("final", winners))
    if rounds != matches[-len(rounds):] or [(m["stage"], m["teams"]) for m in rounds] != expected:
        raise Invalid("淘汰賽組合與晉級結果不符。")


def restore_backup(db, data):
    """Runs in the same transaction as the reset. Rejecting any row rolls it all back."""
    if (not isinstance(data, dict) or data.get("format") != "qingjiao-league/1" or
            not isinstance(data.get("teams"), list) or not isinstance(data.get("matches"), list)):
        raise Invalid("請選擇青椒小聯賽的 JSON 備份。")
    db.execute("UPDATE league SET title=?,sample=?", (label(data.get("title"), 20),
                                                      number(data.get("sample"), 0, 1)))
    for name in data["teams"]:
        change_team(db, "team", {"name": name}, None)
    ids = [row["id"] for row in db.execute("SELECT id FROM teams ORDER BY id")]
    seen = set()
    for m in data["matches"]:
        if (not isinstance(m, dict) or m.get("stage") not in ("league", "semi1", "semi2", "final")
                or not isinstance(m.get("teams"), list) or len(m["teams"]) != 2):
            raise Invalid("備份中的場次格式有誤。")
        teams = [ids[number(i, 0, len(ids)-1)] for i in m["teams"]]
        if teams[0] == teams[1] or (m["stage"] != "league" and m["stage"] in seen):
            raise Invalid("備份中的隊伍或淘汰賽場次重複。")
        seen.add(m["stage"])
        games = summarize(m.get("games"))["games"]
        validate_history(m.get("undo"), games)
        index = insert_match(db, m["stage"], teams, number(m.get("court"), 1, 32),
                             number(m.get("first"), 0, 1), games)
        db.executemany("INSERT INTO points(match_id,previous) VALUES (?,?)",
                       ((index, json.dumps(sheet)) for sheet in m["undo"]))
    validate_bracket(snapshot(db))


def apply(db, action, data):
    state = snapshot(db)
    if number(data.get("revision"), 0) != state["revision"]:
        raise Conflict("資料已由其他分頁更新，請重新整理後再操作。")
    knockout = any(m["stage"] != "league" for m in state["matches"])
    if action in ("demo", "empty", "restore"):
        if data.get("confirm") is not True:
            raise Invalid("請先確認重設賽事。")
        db.execute("DELETE FROM matches")
        db.execute("DELETE FROM teams")
        if action == "restore":
            restore_backup(db, data.get("backup"))
        else:
            db.execute("UPDATE league SET sample=?", (int(action == "demo"),))
        if action == "demo":
            demo(db)
    elif action == "title":
        db.execute("UPDATE league SET title=?", (label(data.get("title"), 20),))
    elif action in ("team", "drop-team"):
        if knockout and (action == "drop-team" or data.get("id") is None):
            raise Invalid("進行淘汰賽時只能修改隊名。")
        change_team(db, action, data, state)
    elif action == "knockout":
        if knockout:
            raise Invalid("已建立淘汰賽。")
        for i, teams in enumerate(semifinal_pairs(state), 1):
            insert_match(db, f"semi{i}", teams, i)
    elif action == "reset-knockout":
        if data.get("confirm") is not True:
            raise Invalid("請先確認取消淘汰賽。")
        db.execute("DELETE FROM matches WHERE stage<>'league'")
    elif action in ("fixture", "drop-match", "start", "point", "undo"):
        current = None if action == "fixture" and "id" not in data else find(state["matches"], data.get("id"))
        if knockout and (not current or current["stage"] == "league" or action == "drop-match"):
            raise Invalid("如需調整賽程，請先取消淘汰賽。")
        if action == "drop-match":
            db.execute("DELETE FROM matches WHERE id=?", (current["id"],))
        elif action == "fixture":
            fixture(db, data, state, current)
        else:
            score(db, action, data, state, current)
        if current and current["stage"] in ("semi1", "semi2"):
            reconcile_final(db)
    else:
        raise Invalid("不支援的賽事操作。")
    db.execute("UPDATE league SET revision=revision+1")
    return snapshot(db)
