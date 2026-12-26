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
from flask import send_from_directory

logging.getLogger("werkzeug").setLevel(logging.ERROR)
with TemporaryDirectory() as temp:
    app = create_app({"DATABASE": Path(temp) / "league.sqlite3", "TESTING": True})
    @app.get("/qingjiao-league/")
    @app.get("/nested/demo/league/")
    @app.get("/qingjiao-league/<path:filename>")
    @app.get("/nested/demo/league/<path:filename>")
    def demo(filename="index.html"):
        return send_from_directory("dist", filename)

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

async function checkSync(context, page, origin) {
  const other = await context.newPage();
  other.setDefaultTimeout(6000);
  const scores = (tab, pair) => tab.waitForFunction(expected =>
    [...document.querySelectorAll(".big")].map(el=>el.textContent).join(":")===expected, pair);
  const homePoint = () => page.locator('[data-side="0"]').click();
  const state = async () => (await context.request.get(origin+"/api/state")).json();
  await other.goto(origin);
  await scores(other,"8:6");
  await homePoint();
  await scores(other,"9:6");

  // A live update must not attach a newer revision to an old score sheet.
  await other.click('[data-do="edit"]');
  await other.fill('[name="g30"]',"7");
  await homePoint();
  await other.locator("#error").waitFor();
  assert.equal(await other.inputValue('[name="g30"]'),"7");
  assert.ok(await other.locator("dialog button[type=submit]").isDisabled());
  await other.locator("form").evaluate(el=>el.requestSubmit());
  await other.locator('[data-do="close"]').first().click();
  await scores(other,"10:6");
  await homePoint();
  await other.locator(".score-head .done").waitFor();
  await scores(other,"3:1");

  // An API client outside this browser sends no BroadcastChannel message.
  // A stale undo must not be retried against the new score.
  const current = await state();
  const id = current.matches[9].id;
  const undone = await context.request.post(origin+"/api/undo",{data:{id,revision:current.revision}});
  assert.equal(undone.status(),200);
  const [conflict] = await Promise.all([
    other.waitForResponse(r=>r.url()===origin+"/api/undo"),
    other.locator('[data-do="undo"]').evaluate(el=>el.click()),
  ]);
  assert.equal(conflict.status(),409);
  await scores(other,"10:6");
  assert.equal((await state()).revision,current.revision+1);
  await other.click('[data-side="1"]');
  await scores(other,"10:7");
  await scores(page,"10:7");

  // A failed read offers a retry. It must never replay the last point.
  await other.route("**/api/state",route=>route.abort(),{times:1});
  await homePoint();
  await other.locator('[data-do="refresh"]').waitFor();
  await other.locator('[data-do="refresh"]').evaluate(el=>el.click());
  await scores(other,"3:1");
  assert.equal((await state()).revision,current.revision+3);

  // The server committed the undo, but the browser never saw its response.
  // Recover by reading the state, then let the other tab catch up on focus.
  await other.route("**/api/undo",async route=>{
    await route.fetch();
    await route.abort();
  },{times:1});
  await other.click('[data-do="undo"]');
  await scores(other,"10:7");
  assert.equal((await state()).revision,current.revision+4);
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await scores(page,"10:7");

  // The write succeeded, but the JSON body ended halfway through the response.
  await other.route("**/api/point", async route=>{
    await route.fetch();
    await route.fulfill({status:200, contentType:"application/json", body:'{"revision":'});
  }, {times:1});
  await other.click('[data-side="1"]');
  await scores(other,"10:8");
  assert.equal((await state()).revision,current.revision+5);

  // A request with no response must release the board without replaying the tap.
  await other.clock.install();
  let release, confirm;
  const gate = new Promise(resolve=>{ release = resolve; });
  const committed = new Promise(resolve=>{ confirm = resolve; });
  await other.route("**/api/point", async route=>{
    await route.fetch();
    confirm();
    await gate;
    await route.abort();
  }, {times:1});
  try {
    await other.click('[data-side="1"]');
    await committed;
    await other.clock.fastForward(11000);
    await scores(other,"10:9");
    assert.equal((await state()).revision,current.revision+6);
  } finally {
    release();
  }
  await other.click('[data-do="undo"]');
  await scores(other,"10:8");
  await other.close();
  console.log("Live scoreboard, stale edits, conflict recovery and offline retry passed.");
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

async function exercise(browser, width, height, base="") {
  const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const server = spawn(python, ["-B", "-c", serve], {windowsHide:true, stdio:["pipe","pipe","inherit"]});
  const exit = once(server, "exit");
  let context;
  try {
    const [data] = await Promise.race([once(server.stdout,"data"),exit.then(()=>{ throw Error("Server stopped"); })]);
    const origin = "http://127.0.0.1:" + Number(data);
    const url = origin + (base || "/");
    const mobile = width <= 480;
    context = await browser.newContext({viewport:{width,height},hasTouch:mobile,isMobile:mobile,acceptDownloads:true});
    const failures = [];
    await context.route("**/*", route=>{
      const req = route.request();
      if (new URL(req.url()).origin===origin &&
          (!base || (req.url().startsWith(url) && req.method()==="GET"))) return route.continue();
      failures.push("Unexpected request " + req.method() + " " + req.url());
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
      if (base) await tap(selector);
      else {
        const [response] = await Promise.all([
          page.waitForResponse(r=>r.url()===origin+"/api/"+verb), tap(selector)
        ]);
        assert.equal(response.status(),200,await response.text());
      }
      await page.locator("dialog").waitFor({state:"hidden"});
    };
    const waitScore = value => page.waitForFunction(n=>document.querySelector(".big")?.textContent===n,value);
    await page.goto(url);
    await waitScore("8");
    assert.ok(await page.locator("#sample").isVisible());
    assert.deepEqual(await page.locator(".game-head .team").allTextContents(), ["交大機械","清大動機"]);
    await fit(page);
    await save("point",'[data-side="0"]');
    await waitScore("9");
    if (width<=390) {
      await tap("#export");
      await fit(page);
      const [file] = await Promise.all([page.waitForEvent("download"),tap('[download="qingjiao-league.json"]')]);
      const backup = JSON.parse(await readFile(await file.path(),"utf8"));
      assert.deepEqual(backup.matches[9].games.at(-1), [9,6]);
      await tap('dialog [data-do="close"]');
      await save("point",'[data-side="0"]');
      await waitScore("10");
      await tap("#export");
      await page.setInputFiles("#backup-file",{name:"invalid.json",mimeType:"application/json",buffer:Buffer.from("{")});
      await page.locator("#error").waitFor();
      await page.setInputFiles("#backup-file",await file.path());
      await page.locator('form[data-action="restore"]').waitFor();
      await fit(page);
      await tap(".form-foot [data-do=close]");
      await waitScore("10");
      await tap("#export");
      await page.setInputFiles("#backup-file",await file.path());
      await save("restore");
      await waitScore("9");
    }
    if (base) {
      const other = await context.newPage();
      await other.goto(url);
      await other.waitForSelector(".big");
      assert.equal(await other.locator(".big").first().textContent(), "8");
      await other.click('[data-side="1"]');
      assert.deepEqual(await page.locator(".big").allTextContents(),["9","6"]);
      await other.close();
    }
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
    const [download] = await Promise.all([page.waitForEvent("download"),tap('[download="qingjiao-matches.csv"]')]);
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
    if (base && width===1440) await compareEditions(context, origin, url);
    if (!base && width===1440) {
      await tap("#settings");
      await tap('[data-do="demo"]');
      await save("demo");
      await waitScore("8");
      await checkSync(context,page,origin);
    }
    assert.deepEqual(failures,[]);
    console.log((base || "Flask") + " passed at " + width + "x" + height);
  } finally {
    server.stdin.end();
    await context?.close();
    await exit;
  }
}

// The test runner calls the Flask reference directly. The static page is
// limited to GETs under its own subdirectory throughout the test.
async function compareEditions(context, origin, url) {
  const page = await context.newPage();
  await page.goto(url);
  const local = (action, body) => page.evaluate(
    ([op, fields]) => window.Qingjiao.dispatch(op, fields), [action,body]);
  let state = await (await context.request.get(origin+"/api/state")).json();
  assert.deepEqual(await local("state"), state);
  async function change(action, body, valid=true) {
    const response = await context.request.post(origin+"/api/"+action, {
      data: {revision:state.revision, ...body}
    });
    if (!valid) {
      assert.equal(response.status(),400);
      await assert.rejects(local(action,body));
      assert.deepEqual(await local("state"),state);
      return;
    }
    assert.equal(response.status(),200);
    state = await response.json();
    assert.deepEqual(await local(action,body),state);
  }
  const win = [[11,7],[11,6],[11,4]];
  const edit = (m, games, valid=true) => change("fixture",
    {id:m.id,teams:m.teams,court:m.court,first:m.first,games},valid);
  await change("point",{id:10,side:1});
  await change("undo",{id:10});
  await change("knockout",{},false);
  await edit(state.matches[9],[[13,10]],false);
  await edit(state.matches[9],[[11,8],[9,11],[11,6],[10,10]]);
  for (const side of [0,1,0,0]) await change("point",{id:10,side});
  for (const m of state.matches.slice(10)) await edit(m,win);
  await change("knockout",{});
  for (const m of state.matches.slice(-2)) await edit(m,win);
  const second = state.matches.at(-2);
  await edit(second,[]);
  assert.ok(!state.matches.some(m=>m.stage==="final"));
  await edit(second,win);
  const [semiA,semiB,final] = state.matches.slice(-3);
  await change("fixture",{id:final.id,teams:final.teams,court:7,first:1});
  const scheduled = state.matches.at(-1);
  await edit(semiB,[[8,11],[9,11],[10,12]]);
  assert.deepEqual(state.matches.at(-1), {...scheduled,teams:[semiA.teams[0],semiB.teams[1]]});
  await page.reload();
  assert.deepEqual(await local("state"),state);
  await change("start",{id:final.id});
  assert.equal(state.matches.at(-1).server,1);
  await edit(semiB,win,false);
  await edit(state.matches.at(-1),win);
  await change("team",{id:1,name:'=1,"2"'});
  await page.reload();
  assert.deepEqual(await local("state"), state);
  for (const kind of ["matches","standings"]) {
    const csv = await page.evaluate(name=>window.Qingjiao.csv(name),kind);
    const response = await context.request.get(origin+"/export/"+kind+".csv");
    assert.equal(csv,(await response.body()).toString("utf8"));
  }
  const archive = await page.evaluate(()=>window.Qingjiao.backup());
  assert.deepEqual(archive,await (await context.request.get(origin+"/export/league.json")).json());
  for (const tamper of [
    file=>file.matches.at(-1).teams.reverse(),
    file=>file.matches.at(-3).teams.reverse(),
    file=>file.matches.pop(),
    file=>file.matches[9].undo[1][3][0]--,
    file=>file.teams.push(file.teams[0]),
  ]) {
    const backup = structuredClone(archive);
    tamper(backup);
    await change("restore",{confirm:true,backup},false);
  }
  await change("reset-knockout",{confirm:true});
  await change("drop-match",{id:1});
  await change("drop-team",{id:1},false);
  await change("empty",{confirm:true});
  await change("team",{name:"交大機械"});
  await change("drop-team",{id:state.teams[0].id});
  await change("restore",{confirm:true,backup:archive});
  await page.reload();
  assert.deepEqual(await local("state"),state);
  assert.deepEqual(await page.evaluate(()=>window.Qingjiao.backup()),archive);
  assert.deepEqual(await (await context.request.get(origin+"/export/league.json")).json(),archive);
  await change("reset-knockout",{confirm:true});
  await change("undo",{id:state.matches[9].id});
  assert.deepEqual(state.matches[9].games.at(-1),[12,11]);
  await change("demo",{confirm:true});
  await change("undo",{id:state.matches[9].id});

  await page.evaluate(()=>{
    const key = Object.keys(sessionStorage).find(k=>k.startsWith("qingjiao:v1:"));
    const saved = JSON.parse(sessionStorage.getItem(key));
    saved.matches[10].games=[[3,4]];
    sessionStorage.setItem(key, JSON.stringify(saved));
  });
  await page.reload();
  await page.locator("#storage-warning").waitFor();
  assert.equal((await local("state")).matches.filter(m=>m.status==="live").length,1);
  await page.addInitScript(()=>{
    Object.defineProperty(window, "sessionStorage", {get() { throw new Error("Disabled"); }});
  });
  await page.reload();
  await page.locator("#storage-warning").waitFor();
  await page.locator('[data-side="0"]').click();
  await page.waitForFunction(()=>document.querySelector(".big").textContent==="9");
  await page.close();
  console.log("Both editions agree on scoring, bracket, undo, validation, restores and CSV. Corrupt and blocked storage passed.");
}

async function main() {
  const browser = await chromium.launch({headless:true});
  try {
    await exercise(browser,390,844,"/qingjiao-league/");
    await exercise(browser,1440,960,"/nested/demo/league/");
    for (const [w,h] of [[390,844],[320,680],[920,960],[1440,960]]) await exercise(browser,w,h);
  } finally { await browser.close(); }
}

main().catch(error=>{console.error(error); process.exitCode=1;});
