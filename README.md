<picture>
  <source media="(max-width: 640px)" srcset="./docs/images/cover-mobile.webp">
  <img src="./docs/images/cover.webp" width="100%" alt="青椒小聯賽 · Qingjiao League">
</picture>

<p align="center">
  <a href="https://jonathan0626.github.io/qingjiao-league/"><img src="./docs/images/demo.svg" width="232" alt="Open the Qingjiao League scoreboard"></a>
  <br>
  <sub>No login needed. Download a JSON backup before closing the demo to resume later.</sub>
</p>

I built this scoreboard for 青椒小聯賽, a table tennis league I founded and organized. Tap either side to award a point. The board tracks service, game scores and standings.

<p align="center">
  <a href="#run-locally">Quick start</a> &nbsp;·&nbsp;
  <a href="./docs/desktop.webp">Desktop</a> &nbsp;·&nbsp;
  <a href="./docs/mobile.webp">Mobile</a> &nbsp;·&nbsp;
  <a href="https://github.com/jonathan0626/qingjiao-league/archive/refs/heads/main.zip">Download ZIP</a>
</p>

<picture>
  <source media="(max-width: 640px)" srcset="./docs/mobile.webp">
  <img src="./docs/desktop.webp" width="100%" alt="Game four between 交大機械 and 清大動機 on a table-shaped scoreboard with the standings and upcoming fixtures">
</picture>

## Run locally

Use Python 3.11 or later. From the repository root, create a virtual environment with `python -m venv .venv`. Activate it using `source .venv/bin/activate` on macOS or Linux, or `.\.venv\Scripts\Activate.ps1` in PowerShell.

```sh
python -m pip install -r requirements.txt
python app.py
```

Open [127.0.0.1:5000](http://127.0.0.1:5000/). There is no login, account setup or front-end build. The server accepts local connections only. Keep the app on loopback.

The **示範** board opens in game four of **交大機械 vs 清大動機**. The six team names come from the original league. Fixtures and scores are simulated. Select **賽事設定 → 清空賽事** to start a new tournament.

## Score a tournament

| Control | Action |
| --- | --- |
| **計分板** | Tap the winning side after a rally. The orange dot marks the server. **撤銷得分** can undo a game or match point. |
| **賽程** | Schedule a match, assign a table and set the first server. Select **編輯** to correct the score sheet. Leave all games blank to return a match to scheduled status. |
| **戰績** | Review completed regular-season matches. Teams rank by match wins, game differential, games won and registration order. |
| **淘汰賽** | After all league fixtures finish and every team has played, seed first against fourth and second against third. The two winners advance to the final. |
| **隊伍** | Add or rename teams. Existing fixtures follow a renamed team. Remove its fixtures before deleting it. |

Each match is best of five games. A game ends at 11 or more points with a two-point lead. Service rotates every two rallies, then every rally from 10–10. The first server alternates between games. The board supports one live match at a time.

Seeding the semifinals locks the regular season. Correcting a semifinal winner keeps the final's assigned table and serving side. If the final has started, clear its scores before changing a finalist. Reopening a semifinal removes the unplayed final until both winners are known again. **取消淘汰賽** removes the knockout rounds and reopens the regular season.

## Your data

**Resume on another device.** Choose **匯出 → 下載備份** to save the tournament as JSON. In either edition, choose **匯出 → 還原備份**, select the file (up to 2 MiB) and check the tournament name and counts before confirming replacement. The board restores service order and undo history, recalculates the standings and rejects inconsistent results without changing the current tournament.

- **匯出** also offers separate UTF-8 CSV reports for scores and standings.
- **賽事設定 → 清空賽事** clears all fixtures and teams. **載入範例** replaces the current tournament with the example. Both actions require confirmation.
- The [browser demo](static/demo.js) uses per-tab session storage. If storage is blocked, the board still works until the page reloads.
- The local app uses SQLite to store the tournament in `instance/league.sqlite3`. For a full backup including undo history, stop the app and copy that file.

**Second scoreboard.** Open the same local URL in another tab of the same browser to follow scores, standings or the bracket. Tabs check for changes on focus and share update signals when the browser supports BroadcastChannel. If two scorers submit at once, only one change counts. Check the refreshed score before tapping again. An outdated form keeps its text for copying but cannot overwrite newer results. If the connection drops, **重新同步** fetches the score without repeating a tap.

When a score update stalls for 10 seconds or its response is incomplete, the local board fetches the latest score automatically. Check the displayed score before tapping again. Only the read is retried.

[Scoring rules](scoring.py) calculate game winners, service and standings. The [league store](league.py) updates scores, undo history and bracket transitions in one transaction. [Flask](app.py) rejects stale writes when two tabs submit the same revision.

## Tests

Run the scoring, storage and API tests with the Python environment active.

```sh
python -m unittest discover -s tests -v
```

Build the demo with `python tools/build_demo.py` and serve `dist/` over HTTP to preview it. The build seeds a temporary database with example fixtures and never reads your local tournament.

The interface tests use Node.js 20+ and an isolated Chromium instance to compare the demo with the Flask app.

```sh
python tools/build_demo.py
npm ci --ignore-scripts
npx playwright install --only-shell chromium
npm test
```
