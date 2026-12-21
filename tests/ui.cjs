// Run every scenario with a new league file and a disposable browser context.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { readFile } = require("node:fs/promises");
const { chromium } = require("playwright");

const serve = `
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import sys, logging
from werkzeug.serving import make_server
from app import create_app

logging.getLogger("werkzeug").setLevel(logging.ERROR)
with TemporaryDirectory() as temp:
    app = create_app({"DATABASE": Path(temp) / "league.sqlite3", "TESTING": True})
    with make_server("127.0.0.1", 0, app) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        print(server.server_port, flush=True)
        sys.stdin.buffer.read()
        server.shutdown()
        thread.join()
`;

async function fit(page) {
  const problem = await page.evaluate(() => {
    const targets = [document.documentElement, ...document.querySelectorAll("dialog[open],.panel,.pair")];
    return targets.find(node=>node.scrollWidth>node.clientWidth+1)?.outerHTML.slice(0,120);
  });
  assert.equal(problem, undefined, "Horizontal overflow at " + page.viewportSize().width + "px in " + problem);
}

async function playCup(page, nav, tap, save) {
  for (const name of ["交大機械","清大動機","交大土木","清大工院"]) {
    await tap('[data-do="new-team"]');
    await page.fill('[name="name"]', name);
    await save("team");
  }
  await nav("matches", ".filters");
  async function finish() {
    for(let i=0; i<3; i++) {
      await page.fill('[name="g'+i+'0"]', "11");
      await page.fill('[name="g'+i+'1"]', "9");
    }
    await save("fixture");
  }
  for (const pair of [[0,1],[2,3]]) {
    await tap('[data-do="new-match"]');
    await page.selectOption('[name="team0"]', {index:pair[0]});
    await page.selectOption('[name="team1"]', {index:pair[1]});
    await finish();
  }
  await nav("cup", ".bracket");
  await tap('[data-do="knockout"]');
  await save("knockout");
  for (let n=1; n<=3; n++) {
    await tap('.round:nth-child('+n+') [data-do="edit"]');
    await finish();
    await fit(page);
  }
  assert.match(await page.locator(".champion").textContent(), /交大機械/);
}

async function exercise(browser, width, height) {
  const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const server = spawn(python, ["-B", "-c", serve], {windowsHide:true, stdio:["pipe","pipe","inherit"]});
  const exit = once(server, "exit");
  let context;
  try {
    const [data] = await Promise.race([once(server.stdout,"data"),exit.then(()=>{ throw Error("Server stopped"); })]);
    const origin = "http://127.0.0.1:" + Number(data);
    const mobile = width <= 480;
    context = await browser.newContext({viewport:{width,height},hasTouch:mobile,isMobile:mobile,acceptDownloads:true});
    const failures = [];
    await context.route("**/*", route=>{
      if (new URL(route.request().url()).origin===origin) return route.continue();
      failures.push("Unexpected external request");
      return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", e=>failures.push(e.message));
    page.setDefaultTimeout(6000);
    const tap = selector => page.locator(selector).first()[mobile ? "tap" : "click"]();
    const nav = async (tab, target) => {
      await tap('nav a[href="#'+tab+'"]');
      await page.locator(target).first().waitFor();
      await fit(page);
    };
    const save = async (verb,selector='dialog button[type="submit"]')=>{
      const [response] = await Promise.all([
        page.waitForResponse(r=>r.url()===origin+"/api/"+verb), tap(selector)
      ]);
      assert.equal(response.status(),200,await response.text());
      await page.locator("dialog").waitFor({state:"hidden"});
    };
    const waitScore = value => page.waitForFunction(n=>document.querySelector(".big")?.textContent===n,value);
    await page.goto(origin);
    await waitScore("8");
    assert.ok(await page.locator("#sample").isVisible());
    assert.deepEqual(await page.locator(".game-head .team").allTextContents(), ["交大機械","清大動機"]);
    await fit(page);
    await save("point",'[data-side="0"]');
    await waitScore("9");
    await page.reload();
    await waitScore("9");
    await save("undo",'[data-do="undo"]');
    await waitScore("8");
    await tap('[data-do="edit"]');
    await fit(page);
    await page.fill('[name="g30"]',"11");
    await save("fixture");
    await page.locator(".score-head .done").waitFor();
    await nav("ranks", ".ranking");
    assert.equal(await page.locator("tbody tr").count(),6);
    await nav("cup",".bracket");
    assert.ok(await page.locator('[data-do="knockout"]').isDisabled());
    await nav("teams",".line");
    await tap('[data-do="new-team"]');
    await page.fill('[name="name"]',"測試球隊");
    await save("team");
    await page.getByText("測試球隊",{exact:true}).waitFor();
    await nav("matches",".fixture");
    await tap('[data-do="filter"][data-id="next"]');
    await save("start",'[data-do="start"]');
    await waitScore("0");
    await tap("#export");
    const [download] = await Promise.all([page.waitForEvent("download"),tap('[href="/export/matches.csv"]')]);
    assert.equal(download.suggestedFilename(),"qingjiao-matches.csv");
    assert.equal((await readFile(await download.path(),"utf8")).trim().split("\r\n").length,16);
    await tap('dialog [data-do="close"]');
    await tap("#settings");
    await tap('[data-do="empty"]');
    await save("empty");
    await page.locator('[data-do="new-team"]').waitFor();
    assert.equal(await page.locator(".line").count(),0);
    assert.ok(await page.locator("#sample").isHidden());
    if (width===390) await playCup(page, nav, tap, save);
    assert.deepEqual(failures,[]);
    console.log("Score, undo, edit, navigation, teams, export and reset passed at " + width + "x" + height);
  } finally {
    server.stdin.end();
    await context?.close();
    await exit;
  }
}

async function main() {
  const browser = await chromium.launch({headless:true});
  try {
    for (const [w,h] of [[390,844],[320,680],[920,960],[1440,960]]) await exercise(browser,w,h);
  } finally { await browser.close(); }
}

main().catch(error=>{console.error(error); process.exitCode=1;});
