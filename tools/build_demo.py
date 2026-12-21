"""Build a static, subdirectory-safe scoreboard from a disposable league."""

from pathlib import Path
import json
import shutil
import sys
from tempfile import TemporaryDirectory

from flask import render_template

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app import create_app
from league import snapshot, transaction


def build():
    # Never open the scorekeeper's database or copy the whole repository.
    output = ROOT / "dist"
    static = output / "static"
    static.mkdir(parents=True, exist_ok=True)
    names = {"app.css", "app.js", "mark.svg", "demo.js"}
    for folder, allowed in [(output, {"static", "index.html", ".nojekyll"}), (static, names)]:
        if folder.is_symlink() or any(p.is_symlink() or p.name not in allowed for p in folder.iterdir()):
            raise RuntimeError(f"Unexpected files or links in {folder}. Build in a clean directory.")

    with TemporaryDirectory() as tmp:
        database = Path(tmp) / "sample.sqlite3"
        app = create_app({"TESTING": True, "DATABASE": database})
        with transaction(database) as db:
            seed = snapshot(db)
            seed["undo"] = {}
            for point in db.execute("SELECT match_id,previous FROM points ORDER BY id"):
                seed["undo"].setdefault(str(point["match_id"]), []).append(json.loads(point["previous"]))
        with app.app_context():
            html = render_template("index.html", demo=seed)

    for name in names:
        shutil.copyfile(ROOT / "static" / name, static / name)
    (output / "index.html").write_text(html, encoding="utf-8")
    (output / ".nojekyll").touch()
    print("Built static demo in dist/")


if __name__ == "__main__":
    build()
