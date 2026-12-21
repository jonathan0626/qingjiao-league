"""Match rules independent of HTTP, storage and display."""

from collections import Counter


class Invalid(ValueError):
    """A scorer supplied an invalid operation or score."""


def game_winner(pair):
    high, low = max(pair), min(pair)
    if high < 11 or high - low < 2:
        return None
    if high > 11 and high - low != 2:
        raise Invalid("單局達 11 分且領先兩分即結束，請檢查局分。")
    return 0 if pair[0] > pair[1] else 1


def summarize(games, first=0):
    """A non-empty, unfinished score sheet always includes the current game."""
    if not isinstance(games, list) or len(games) > 5:
        raise Invalid("每場最多五局。")
    wins = [0, 0]
    for i, pair in enumerate(games):
        if not isinstance(pair, list) or len(pair) != 2 or any(
            type(p) is not int or not 0 <= p <= 999 for p in pair
        ):
            raise Invalid("請輸入 0 到 999 的整數比分。")
        winner = game_winner(pair)
        if winner is None and i != len(games) - 1:
            raise Invalid("上一局結束後才能記錄下一局。")
        if winner is not None:
            wins[winner] += 1
            if wins[winner] == 3 and i != len(games) - 1:
                raise Invalid("先贏三局即勝出，請移除多餘的局數。")

    finished = 3 in wins
    sheet = games
    if games and not finished and game_winner(games[-1]) is not None:
        sheet = games + [[0, 0]]
    server = None
    if sheet and not finished:
        points = sum(sheet[-1])
        changes = points // 2 if points < 20 else points - 10
        server = (first + len(sheet) - 1 + changes) % 2
    return {
        "games": sheet,
        "score": wins,
        "winner": wins.index(3) if finished else None,
        "status": "done" if finished else "live" if games else "next",
        "server": server,
    }


def standings(teams, matches):
    totals = {team["id"]: Counter() for team in teams}
    for match in matches:
        if match["stage"] != "league" or match["status"] != "done":
            continue
        for side, team in enumerate(match["teams"]):
            row = totals[team]
            row["played"] += 1
            row["wins"] += int(match["winner"] == side)
            row["for"] += match["score"][side]
            row["against"] += match["score"][1 - side]

    rows = []
    for team in teams:
        counts = totals[team["id"]]
        rows.append({
            "id": team["id"], "played": counts["played"], "wins": counts["wins"],
            "losses": counts["played"] - counts["wins"], "won": counts["for"],
            "lost": counts["against"], "diff": counts["for"] - counts["against"],
        })
    return sorted(rows, key=lambda r: (-r["wins"], -r["diff"], -r["won"], r["id"]))
