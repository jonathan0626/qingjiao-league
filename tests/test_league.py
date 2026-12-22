import csv
import io
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from app import create_app
from scoring import Invalid, summarize


HOME = [[11, 7], [11, 8], [11, 9]]
AWAY = [[3, 11], [10, 12], [11, 13]]


class ScoringTests(unittest.TestCase):
    def test_service_and_deuce(self):
        for points, server in [([0, 0], 0), ([2, 0], 1), ([3, 1], 0), ([10, 10], 0),
                               ([11, 10], 1), ([14, 14], 0), ([14, 15], 1)]:
            self.assertEqual(summarize([points])["server"], server)
            self.assertEqual(summarize([points], 1)["server"], 1 - server)
        state = summarize([[16, 14]])
        self.assertEqual(state["games"], [[16, 14], [0, 0]])
        self.assertEqual(state["server"], 1)

    def test_incomplete_and_deciding_games(self):
        self.assertEqual(summarize([])["status"], "next")
        self.assertIsNone(summarize([[10, 9]])["winner"])
        result = summarize(HOME[:2] + AWAY)
        self.assertEqual(result["score"], [2, 3])
        self.assertEqual(result["winner"], 1)
        self.assertIsNone(result["server"])

    def test_impossible_sheets(self):
        for games in [None, {}, [1], [[True, 0]], [[1, 2, 3]], [[-1, 0]], [["2", 3]],
                      [[11.5, 4]], [[12, 9]], [[8, 8], [0, 0]], HOME + [[1, 1]], HOME + AWAY]:
            with self.subTest(games=games), self.assertRaises(Invalid):
                summarize(games)


class LeagueTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.config = {"DATABASE": Path(directory.name) / "league.sqlite3", "TESTING": True}
        self.app = create_app(self.config)
        self.client = self.app.test_client()
        self.state = self.read()

    def read(self):
        return self.client.get("/api/state").get_json()

    def save(self, action, status=200, **fields):
        response = self.client.post("/api/" + action, json={"revision": self.state["revision"], **fields})
        result = response.get_json()
        self.assertEqual(response.status_code, status, result)
        if status == 200:
            self.assertEqual(result["revision"], self.state["revision"] + 1)
            self.state = result
        else:
            self.assertTrue(result["error"])
            self.assertEqual(self.read(), self.state)

    def test_local_only_json_no_login(self):
        page = self.client.get("/")
        self.assertEqual(page.status_code, 200)
        self.assertNotIn("Set-Cookie", page.headers)
        self.assertEqual(self.client.get("/", headers={"Host": "elsewhere.example"}).status_code, 400)
        remote = self.client.get("/api/state", environ_overrides={"REMOTE_ADDR": "192.0.2.1"})
        self.assertEqual(remote.status_code, 403)
        cross_site = self.client.post("/api/empty", headers={"Origin": "https://example.org"},
                                      json={"confirm": True, "revision": 0})
        self.assertEqual(cross_site.status_code, 403)
        self.assertEqual(self.client.post("/api/empty", data="{}").status_code, 400)
        self.assertEqual(self.client.post("/api/title", json={"payload": "x"*9000}).status_code, 413)
        self.assertEqual(self.read(), self.state)

    def test_portable_backup_and_game_boundary_undo(self):
        match = self.state["matches"][9]
        self.save("fixture", id=match["id"], teams=match["teams"], first=1, court=4, games=[[10, 5]])
        self.save("point", id=match["id"], side=0)
        saved = self.client.get("/export/league.json").get_json()
        self.assertNotIn("revision", saved)
        self.assertNotIn("id", saved["matches"][9])
        self.save("empty", confirm=True)
        self.save("restore", 400, backup=saved)
        self.save("restore", 409, confirm=True, backup=saved, revision=1)
        self.save("restore", confirm=True, backup=saved)
        self.assertEqual(self.client.get("/export/league.json").get_json(), saved)
        restored = self.state["matches"][9]
        self.assertNotEqual(restored["id"], match["id"])
        self.assertEqual(restored["server"], 0)
        self.save("undo", id=restored["id"])
        self.assertEqual(self.state["matches"][9]["games"], [[10, 5]])

    def test_restore_rolls_back_roster_matches_and_history(self):
        before = self.client.get("/export/league.json").get_json()
        for change in [dict(games=[[3, 4]]), dict(first=True), dict(teams=[0, 0]),
                       dict(teams=[0, 100]), dict(stage="semi2"), dict(undo=[[]])]:
            with self.subTest(change=change):
                file = self.client.get("/export/league.json").get_json()
                file["matches"][-1].update(change)
                self.save("restore", 400, confirm=True, backup=file)
                self.assertEqual(self.client.get("/export/league.json").get_json(), before)
        self.save("restore", 413, confirm=True, backup="x" * (2 * 1024 * 1024 + 1024))

    def test_demo_and_persistence(self):
        fixtures = self.state["matches"]
        self.assertEqual(len(self.state["teams"]), 6)
        self.assertEqual(len(fixtures), 15)
        self.assertEqual(len({tuple(sorted(m["teams"])) for m in fixtures}), 15)
        self.assertEqual(sum(r["wins"] for r in self.state["standings"]), 9)
        self.save("point", id=10, side=1)
        self.assertEqual(self.state["matches"][9]["games"][-1], [8, 7])
        reopened = create_app(self.config).test_client()
        self.assertEqual(reopened.get("/api/state").get_json(), self.state)
        self.save("undo", id=10)
        self.assertEqual(self.state["matches"], fixtures)

    def test_duplicate_concurrent_clicks_record_once(self):
        def post(_):
            response = self.app.test_client().post("/api/point", json={"id": 10, "side": 0, "revision": 0})
            return response.status_code
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(post, [0, 1])), [200, 409])
        self.assertEqual(self.read()["matches"][9]["games"][-1], [9, 6])

    def test_team_and_fixture_identity(self):
        self.save("team", id=1, name="Team A")
        self.save("team", status=400, name=" team a ")
        self.save("team", status=400, name="  ")
        self.save("team", status=400, name="x"*13)
        self.save("drop-team", status=400, id=1)
        self.save("team", name="Team B")
        self.save("fixture", teams=[7, 2], court=4, games=AWAY)
        self.save("drop-match", id=1)
        self.assertEqual(self.state["matches"][-1]["id"], 16)
        self.save("drop-match", id=16)
        self.save("drop-team", id=7)
        self.assertEqual(self.state["teams"][0]["name"], "Team A")

    def test_invalid_commands_leave_state_intact(self):
        for teams in [[1, 1], [1, 22], [1, True], None, [1]]:
            self.save("fixture", status=400, teams=teams, court=1)
        for side in [-1, 2, True, "0", None]:
            self.save("point", status=400, id=10, side=side)
        self.save("fixture", status=400, teams=[1, 2], court=0)
        self.save("fixture", status=400, teams=[1, 2], court=3, games=[[3, 1]])
        self.save("start", status=400, id=11)
        self.save("point", status=400, id=11, side=0)
        self.save("undo", status=400, id=2)
        self.save("point", status=409, id=10, side=0, revision=33)
        self.save("knockout", status=400)

    def test_game_and_match_points_are_reversible(self):
        self.save("fixture", id=10, teams=[1, 2], court=1, games=HOME[:1]+[[10, 9]])
        self.save("point", id=10, side=0)
        self.assertEqual(self.state["matches"][9]["games"][-1], [0, 0])
        self.save("undo", id=10)
        self.assertEqual(self.state["matches"][9]["games"][-1], [10, 9])
        self.save("fixture", id=10, teams=[1, 2], court=1, games=HOME[:2]+[[10, 9]])
        self.save("undo", id=10, status=400)
        previous = self.state["standings"]
        self.save("point", id=10, side=0)
        self.assertEqual(self.state["standings"][0]["wins"], 4)
        self.save("undo", id=10)
        self.assertEqual(self.state["standings"], previous)

    def test_empty_and_sample_reset(self):
        self.save("empty", status=400)
        self.save("empty", confirm=True)
        self.assertEqual(self.state["teams"], [])
        self.assertEqual(self.state["matches"], [])
        with closing(sqlite3.connect(self.config["DATABASE"])) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM points").fetchone()[0], 0)
        self.save("demo", confirm=True)
        self.assertEqual(len(self.state["teams"]), 6)

    def test_playoffs_follow_winners_and_protect_started_final(self):
        for m in self.state["matches"][9:]:
            self.save("fixture", id=m["id"], teams=m["teams"], court=m["court"], games=HOME)
        ranks = self.state["standings"]
        self.save("knockout")
        self.save("drop-match", status=400, id=1)
        self.save("team", name="New", status=400)
        a, b = self.state["matches"][-2:]
        self.assertEqual(a["teams"], [ranks[0]["id"], ranks[3]["id"]])
        self.assertEqual(b["teams"], [ranks[1]["id"], ranks[2]["id"]])

        def edit(match, games, status=200):
            self.save("fixture", status=status, teams=match["teams"], court=1, id=match["id"], games=games)

        edit(a, HOME)
        edit(b, AWAY)
        final = self.state["matches"][-1]
        self.assertEqual(final["teams"], [ranks[0]["id"], ranks[2]["id"]])
        self.save("fixture", id=final["id"], teams=final["teams"], court=7, first=1)
        scheduled = self.state["matches"][-1]
        edit(a, AWAY)
        final = self.state["matches"][-1]
        self.assertEqual(final, {**scheduled, "teams": [ranks[3]["id"], ranks[2]["id"]]})
        self.save("start", id=final["id"])
        self.assertEqual(self.state["matches"][-1]["server"], 1)
        edit(a, HOME, 400)
        edit(final, HOME)
        self.assertEqual(self.state["standings"], ranks)
        self.assertEqual(self.state["matches"][-1]["winner"], 0)
        self.save("reset-knockout", confirm=True)
        self.assertEqual(len(self.state["matches"]), 15)

    def test_csv_quotes_formula_prefixes_and_all_games(self):
        self.save("team", id=1, name="=1,2")
        for kind, count in (("matches", 16), ("standings", 7)):
            response = self.client.get("/export/" + kind + ".csv")
            self.assertIn("attachment", response.headers["Content-Disposition"])
            rows = list(csv.reader(io.StringIO(response.data.decode("utf-8-sig"))))
            self.assertEqual(len(rows), count)
            self.assertTrue(all(len(r) == len(rows[0]) for r in rows))
            self.assertIn("'=1,2", rows[1])
