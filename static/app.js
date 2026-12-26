"use strict";

const byId = id => document.getElementById(id);
const app = byId("app");
const modal = byId("popup");
const form = byId("changes");
const nav = document.querySelector("nav");
const standalone = !!byId("seed");
const exportURLs = [];
const tabs = {board: "計分板", matches: "賽程", ranks: "戰績", cup: "淘汰賽", teams: "隊伍"};
const stages = {league: "例行賽", semi1: "準決賽 A", semi2: "準決賽 B", final: "決賽"};
const statusLabel = {live: "進行中", next: "未開賽", done: "已完賽"};
const paths = {
  board: "M4 5h16v14H4z M12 5v14 M7 9h1v5 M15 9h2v2.5h-2V14h2",
  matches: "M3 6h18v15H3z M3 10h18 M7 3v5 M17 3v5 M7 14h2 M14 14h2 M7 17h2",
  ranks: "M3 20V10h6v10 M9 20V4h6v16 M15 20v-7h6v7 M2 20h20",
  cup: "M7 4h10v7a5 5 0 0 1-10 0V4 M7 6H3v1q0 5 5 5 M17 6h4v1q0 5-5 5 M12 16v4 M8 21h8",
  teams: "M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M2 20v-1a7 5 0 0 1 14 0v1 M16 5a3 3 0 0 1 0 6 M18 15q4 1 4 5",
  export: "M12 3v12 M7 10l5 5 5-5 M4 15v5h16v-5",
  settings: "M3 7h4m4 0h10 M3 17h10m4 0h4 M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  undo: "M9 5 3 11l6 6 M4 11h10q7 0 7 8",
  edit: "M4 16 16 4a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1 1-5Z M14 6l4 4",
  add: "M4 12h16 M12 4v16", next: "M5 12h14 M13 6l6 6-6 6", close: "M5 5l14 14 M5 19 19 5",
  check: "M4 12l5 5L20 6", play: "M7 4v16l13-8z", back: "M15 5l-7 7 7 7",
};
const marks = [
  "M3 15Q10 1 21 5Q12 7 11 13Q16 9 22 13Q16 14 13 20H6L11 17Q7 17 3 15Z",
  "M12 1l2.4 6 6.2-3.4-3.5 6.1L23 12l-6 2.4 3.6 6.1-6.2-3.3L12 23l-2.4-5.8-6.2 3.3L7 14.4 1 12l6-2.3-3.6-6.1L9.6 7Z",
  "M1 4l11 4 9-4-2 7 4-1-9 9H7l4-5-5-1Z",
  "M1 19 10 4l3 5-6 10Zm8 0L17 6l6 13Z",
  "M2 5l13 4 6-6-2 9 4 1-7 3-5 6-1-6Z",
  "M12 1l3 8 8 3-8 3-3 8-3-8-8-3 8-3ZM3 2l2 3-2 2-2-2Z",
];
const icon = key => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
const text = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));
const button = (act, title, id="", css="link", disabled=false) =>
  `<button type="button" data-do="${act}" data-id="${id}" class="${css}" ${disabled ? "disabled" : ""}>${title}</button>`;
const number = n => String(n).padStart(2, "0");
const view = () => Object.hasOwn(tabs, location.hash.slice(1)) ? location.hash.slice(1) : "board";
let data, teams, selected, recent, filter = "all", busy = false, toastTimeout;
let channel, reading = false, pending = false, pendingBackup;

function notice(message, retry=false) {
  clearTimeout(toastTimeout);
  const box = byId("notice");
  box.textContent = message;
  box.hidden = false;
  if (retry) box.insertAdjacentHTML("beforeend",button("refresh","重新同步","","plain"));
  else toastTimeout = setTimeout(() => { box.hidden = true; }, 3600);
}

function badge(id) {
  const key = teams.get(id).order % marks.length;
  return `<span class="crest c${key}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${marks[key]}"/></svg></span>`;
}
const team = id => `<span class="team">${badge(id)}<span>${text(teams.get(id).name)}</span></span>`;
const game = id => data.matches.find(m => m.id === id);
const active = () => data.matches.find(m => m.status === "live");
const knockout = () => data.matches.some(m => m.stage !== "league");
const frozen = m => knockout() && m.stage === "league";
const label = m => `${stages[m.stage]} · 第 ${number(data.matches.indexOf(m)+1)} 場`;
const stat = m => `<span class="state ${m.status}">${statusLabel[m.status]}</span>`;

function board(m) {
  if (!m) return `<section class="panel blank"><h2>準備好開賽了嗎？</h2>
    ${data.teams.length < 2 ? '<a class="btn" href="#teams">建立隊伍</a>' : button("new-match","建立場次","","btn")}</section>`;
  const live = m.status === "live";
  const done = m.status === "done";
  const points = live ? m.games.at(-1) : done ? m.score : [0, 0];
  const sides = m.teams.map((id,i) => {
    const name = text(teams.get(id).name);
    const detail = live ? `<span class="point-action">${icon("add")} 得分</span>` :
      done ? (m.winner === i ? icon("cup")+" 勝方" : "完賽") : "準備中";
    const inner = `<span class="side-name">${name}</span>
      <span class="big">${points[i]}</span>
      <span class="score-action">${detail}</span>`;
    return live ? `<button type="button" class="side" data-do="point" data-side="${i}" data-id="${m.id}" aria-label="${name} 加一分">${inner}</button>` :
      `<div class="side">${inner}</div>`;
  }).join("");
  return `<section class="panel score-panel">
    <div class="score-head"><div>${stat(m)}<b>第 ${m.court} 桌</b></div><span>${label(m)}</span></div>
    <div class="game-head">
      <span>${team(m.teams[0])}${m.server === 0 ? '<i class="serve" title="發球方" aria-label="發球方"></i>' : ""}</span>
      <strong>${m.score[0]} <i>:</i> ${m.score[1]}</strong>
      <span>${m.server === 1 ? '<i class="serve" title="發球方" aria-label="發球方"></i>' : ""}${team(m.teams[1])}</span>
    </div>
    <div class="court ${live ? "playing" : ""}">
      <div class="net"></div><span class="game-no">${live ? "第 "+m.games.length+" 局" : done ? "總局數" : "待開賽"}</span>
      ${sides}
    </div>
    <div class="sets">${[1,2,3,4,5].map(n => {
      const scores = m.games[n-1];
      const current = n === m.games.length && live;
      return `<div class="${current ? "current":""}"><small>第 ${n} 局</small>
        ${scores ? `<b>${scores[0]}<i>:</i>${scores[1]}</b>` : "<b class='muted'>—</b>"}</div>`;
    }).join("")}</div>
    <div class="board-foot">
      ${live ? '<small><i class="serve"></i> 發球方</small>' : '<small>五局三勝</small>'}
      ${(live || done) && !frozen(m) ? button("undo", icon("undo")+" 撤銷得分",m.id,"plain",!m.undoable):""}
      ${!frozen(m) ? button("edit",icon("edit")+" 編輯",m.id,"plain"):""}
      ${m.status === "next" ? button("start","開賽 "+icon("play"),m.id,"btn",!!active()):""}
    </div>
  </section>`;
}

function ranks(compact=false) {
  return `<section class="panel ranking">
    <div class="section-head"><h2>${icon("ranks")} 例行賽排名</h2>
    ${compact ? '<a href="#ranks">完整戰績 '+icon("next")+'</a>' : button("export","匯出 "+icon("export"))}</div>
    <table><thead><tr><th>名次</th><th>隊伍</th><th>場</th><th>勝</th><th>敗</th>
      ${compact ? "" : '<th class="extra">得局</th><th class="extra">失局</th>'}<th>局差</th></tr></thead>
    <tbody>${data.standings.slice(0,compact ? 6 : undefined).map((r,i) => `<tr>
      <td><em>${i+1}</em></td><td>${team(r.id)}</td><td>${r.played}</td><td><b>${r.wins}</b></td><td>${r.losses}</td>
      ${compact ? "" : `<td class="extra">${r.won}</td><td class="extra">${r.lost}</td>`}<td>${r.diff>0?"+":""}${r.diff}</td>
    </tr>`).join("")}</tbody></table>
    <div class="rank-foot"><i></i>前四名晉級淘汰賽</div>
  </section>${compact ? "" : '<p class="help">只計已完成的例行賽。依勝場、局差、得局數排序，仍同分時依報名順序決定名次。</p>'}`;
}

function fixtureRow(m) {
  const show = m.status !== "next";
  return `<article class="fixture">
    <div class="identity">${stat(m)}<span>第 ${m.court} 桌 · ${label(m)}</span></div>
    <div class="pair">${team(m.teams[0])}<strong>${show ? m.score.join(" : ") : "VS"}</strong>${team(m.teams[1])}</div>
    <div class="choices">
      ${!frozen(m) ? button("edit",icon("edit")+" 編輯",m.id,"plain"):""}
      ${m.status === "next" ? button("start","開賽",m.id,"btn",!!active()) :
        button("show",show && m.status==="done" ? "查看" : "計分",m.id,"btn")}
    </div>
  </article>`;
}

function dashboard() {
  // A second scoreboard keeps the final score on screen until the next match starts.
  const live = active();
  if (live) recent = live.id;
  const current = game(selected) || game(recent) || data.matches.find(m=>m.status==="next") || data.matches.at(-1);
  const upcoming = data.matches.filter(m=>m.status==="next" && m!==current).slice(0,3);
  const played = data.matches.filter(m=>m.status==="done").length;
  return `<div class="lead"><h1>賽事總覽</h1>
    <span>${data.teams.length} 支隊伍 <b>·</b> 已完成 ${played} / ${data.matches.length} 場</span></div>
    <div class="dashboard">${board(current)}${ranks(true)}
    <section class="soon"><div class="section-head"><h2>${icon("matches")} 接下來的賽程</h2><a href="#matches">全部賽程 ${icon("next")}</a></div>
    <div class="next-list">${upcoming.map(m=>`<button type="button" class="panel upcoming" data-do="edit" data-id="${m.id}">
      <span class="up-top"><b>第 ${m.court} 桌</b> ${label(m)}</span>
      <span class="pair">${team(m.teams[0])}<strong>VS</strong>${team(m.teams[1])}</span>
    </button>`).join("") || (knockout() ? '<a class="panel blank" href="#cup">查看淘汰賽</a>' : button("new-match",icon("add")+" 新增場次","","panel blank"))}</div></section>
    </div>`;
}

function schedule() {
  const rows = data.matches.filter(m=>filter==="all"||m.status===filter);
  return `<div class="lead"><h1>賽程</h1>${knockout() ? '<a href="#cup">前往淘汰賽</a>' : button("new-match",icon("add")+" 新增場次","","btn",data.teams.length<2)}</div>
    <div class="filters">${Object.entries({all:"全部",...statusLabel}).map(([k,v]) =>
      `<button data-do="filter" data-id="${k}" aria-pressed="${filter===k}">${v}</button>`).join("")}</div>
    <section class="panel list">${rows.map(fixtureRow).join("") || '<p class="blank">沒有符合的場次。</p>'}</section>
    ${active()?'<p class="help">一次只計一場。可直接編輯其他場次，補登已完賽比分。</p>':""}`;
}

function cup() {
  const [a,b,c,d] = data.standings;
  const ready = d && data.standings.every(r=>r.played) && data.matches.every(m=>m.status==="done");
  const slots = [[a?.id,d?.id],[b?.id,c?.id],[null,null]];
  const final = data.matches.find(m=>m.stage==="final");
  const champion = final?.status==="done" && final.teams[final.winner];
  return `<div class="lead"><h1>淘汰賽</h1>${knockout()?button("reset-knockout","取消淘汰賽","","plain danger"):
      button("knockout","建立四強賽","","btn",!ready)}</div>
    ${champion?`<div class="champion">${icon("cup")} 冠軍 ${team(champion)}</div>`:""}
    ${!knockout()?'<p class="help">例行賽完賽且至少四隊都有出賽紀錄後，就能確認對戰組合。</p>':""}
    <div class="bracket">${["semi1","semi2","final"].map((stage,i)=>{
      const m = data.matches.find(row=>row.stage===stage);
      return `<section class="panel round"><h2>${stages[stage]}</h2>${m ? fixtureRow(m) :
        `<div class="pair">${slots[i][0]?team(slots[i][0]):["第 1 名","第 2 名","A 勝隊"][i]}<strong>VS</strong>${slots[i][1]?team(slots[i][1]):["第 4 名","第 3 名","B 勝隊"][i]}</div>`}</section>`;
    }).join("")}</div>`;
}

function roster() {
  return `<div class="lead"><h1>參賽隊伍</h1>${knockout() ? "" : button("new-team",icon("add")+" 新增隊伍","","btn")}</div>
    <section class="panel list">${data.teams.map(t=>`<article class="line">
      ${team(t.id)}${button("edit-team",icon("edit")+" 編輯",t.id,"plain")}</article>`).join("")||'<p class="blank">新增兩支隊伍就能開始排賽程。</p>'}</section>`;
}

function render() {
  teams = new Map(data.teams.map((t,i)=>[t.id,{...t, order:i}]));
  byId("title").textContent = data.title;
  byId("sample").hidden = !data.sample;
  document.title = data.title + " · " + tabs[view()];
  nav.innerHTML = Object.entries(tabs).map(([k,v])=>
    `<a href="#${k}" ${view()===k?'aria-current="page"':""}>${icon(k)}${v}</a>`).join("");
  app.innerHTML = ({board:dashboard, matches:schedule, ranks:()=>`<div class="lead"><h1>戰績</h1></div>${ranks()}`, cup, teams:roster})[view()]();
}

function openForm(title, body, action="", id="", submit="儲存", destructive=false) {
  delete form.dataset.stale;
  form.dataset.action = action;
  form.dataset.id = id;
  form.innerHTML = `<div class="section-head"><h2 id="heading">${title}</h2>
    <button class="plain" type="button" data-do="close" aria-label="關閉">${icon("close")}</button></div>
    ${body}<p id="error" role="alert" hidden></p>
    ${action?`<div class="form-foot">${button("close","取消","","plain")}<button type="submit" class="btn ${destructive?"red":""}">${submit}</button></div>`:""}`;
  if (!modal.open) modal.showModal();
  modal.scrollTop=0;
  form.querySelector("input:not([disabled]),select:not([disabled])")?.focus();
}

function fixtureForm(m) {
  const editable = !m || m.stage === "league";
  const row = n => `<label>${n?"乙隊":"甲隊"}
    <select name="team${n}" ${editable?"":"disabled"}>${data.teams.map(t =>
      `<option value="${t.id}" ${t.id===(m?.teams[n]??data.teams[n].id)?"selected":""}>${text(t.name)}</option>`).join("")}</select></label>`;
  const games = m?.games || [];
  const cell = (n,side) => `<input type="number" inputmode="numeric" min="0" max="999"
      aria-label="第 ${n+1} 局${side?"乙":"甲"}隊" name="g${n}${side}" value="${games[n]?.[side]??""}">`;
  openForm(m ? "編輯場次" : "新增場次", `<div class="fields">${row(0)}${row(1)}
    <label>桌次<input type="number" name="court" min="1" max="32" required value="${m?.court||1}"></label>
    <label>首局發球<select name="first"><option value="0">甲隊</option><option value="1" ${m?.first?"selected":""}>乙隊</option></select></label></div>
    <div class="caption"><b>各局比分</b>${button("erase","清除比分")}</div>
    <small>依序填入甲、乙兩隊分數。全部留白代表未開賽。</small>
    <div class="sheet">${[0,1,2,3,4].map(n=>`<div>第 ${n+1} 局 ${cell(n,0)} : ${cell(n,1)}</div>`).join("")}</div>
    ${m && editable?button("drop-match","刪除場次",m.id,"link danger"):""}`,"fixture",m?.id);
}

function collect() {
  const action = form.dataset.action;
  const id = Number(form.dataset.id);
  const value = key => form.elements[key].value;
  const body = id ? {id} : {};
  if (action==="team") body.name=value("name");
  else if (action==="title") body.title=value("title");
  else if (action==="fixture") {
    body.teams = [Number(value("team0")),Number(value("team1"))];
    body.court = Number(value("court"));
    body.first = Number(value("first"));
    body.games = [];
    for(let n=0;n<5;n++) {
      const a=value("g"+n+"0"), b=value("g"+n+"1");
      if (!a && !b) continue;
      if (!a || !b || body.games.length!==n) throw new Error("請依序填滿每局雙方的比分。");
      body.games.push([Number(a),Number(b)]);
    }
  } else if (action==="restore") {
    body.confirm = true;
    body.backup = pendingBackup;
  } else body.confirm = true;
  return body;
}

class Conflict extends Error {}
class Unconfirmed extends Error {}

async function request(action, body={}) {
  if (standalone) return window.Qingjiao.dispatch(action, body);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  const options = action==="state" ? {} : {
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...body, revision:data.revision}),
  };
  let response, result;
  try {
    response = await fetch("/api/"+action, {...options, signal:controller.signal});
    result = await response.json();
  } catch {
    // A write may have reached SQLite before its response stalled or was truncated.
    throw new Unconfirmed();
  } finally {
    clearTimeout(timeout);
  }
  if (response.status===409) throw new Conflict();
  if (response.status>=500) throw new Unconfirmed();
  if (!response.ok) throw new Error(result?.error || "操作失敗。");
  if (!Number.isInteger(result?.revision) || !Array.isArray(result.matches) ||
      !Array.isArray(result.teams) || !Array.isArray(result.standings)) throw new Unconfirmed();
  return result;
}

function report(error) {
  const msg = error instanceof TypeError ? "無法連線。請先重新整理確認比分。" : error.message;
  if (!modal.open) return notice(msg);
  byId("error").textContent = msg;
  byId("error").hidden = false;
}

function protectDraft() {
  if (!modal.open || !form.dataset.action) return;
  form.dataset.stale = "true";
  for (const control of form.querySelectorAll("button:not([data-do=close])")) control.disabled = true;
  const tip = form.querySelector("input") ? "請先複製需要的內容，再關閉並重新編輯。" : "請關閉並重新確認。";
  report(new Error("賽事資料已變更。" + tip));
}

// Coalesce updates while a request is in flight. Only the local API shares a
// tournament between tabs. A refresh never repeats a scoring command.
async function refresh() {
  pending = true;
  if (!data || reading || busy) return;
  pending = false;
  reading = true;
  try {
    const latest = await request("state");
    if (busy) {
      pending = true;
      return;
    }
    if (byId("notice").querySelector("[data-do=refresh]")) byId("notice").hidden = true;
    if (latest.revision <= data.revision) return;
    data = latest;
    protectDraft();
    render();
  } catch {
    notice("暫時無法取得最新比分。",true);
  } finally {
    reading = false;
    if (pending && !busy) refresh();
  }
}

if (!standalone) {
  try {
    channel = new BroadcastChannel("qingjiao:league");
    channel.onmessage = event => {
      if (event.data > (data?.revision ?? -1)) refresh();
    };
  } catch { /* A focus change still checks the server if messaging is unavailable. */ }
  window.addEventListener("focus", ()=>{ if (data) refresh(); });
  window.addEventListener("online", refresh);
  window.addEventListener("pageshow", event=>{ if (event.persisted) refresh(); });
}

async function save(action,body) {
  if (busy || (modal.open && form.dataset.stale)) return;
  busy = true;
  const focus = document.activeElement;
  try {
    data = await request(action, body);
    channel?.postMessage(data.revision);
    modal.close();
    if (["point","undo","start"].includes(action)) {
      selected=null;
      recent=body.id;
      const m=game(recent);
      byId("announcement").textContent = m.status==="done" ? "比賽結束 "+m.score.join(" 比 ") :
        "第 "+m.games.length+" 局 "+m.games.at(-1).join(" 比 ");
      if(action==="start") location.hash="board";
    } else {
      recent=null;
      selected=action==="fixture" && view()==="board" && !active() ? body.id : null;
      if (action==="empty") location.hash="teams";
      if (action==="demo" || action==="restore") location.hash="board";
      if (["empty","demo","restore"].includes(action)) filter="all";
      notice(action==="restore" ? "已還原賽事" : "已更新賽事");
    }
    render();
    if (focus?.dataset.side && view()==="board") {
      app.querySelector(`[data-side="${focus.dataset.side}"]`)?.focus({preventScroll:true});
    }
  } catch(error) {
    if (error instanceof Conflict) {
      protectDraft();
      if (!modal.open) notice("其他分頁已更新賽事，本次操作未套用。請確認最新比分。");
      pending = true;
    } else if (error instanceof Unconfirmed) {
      // The server may have committed even though its response was lost.
      report(new Error("未收到儲存結果。請核對同步後的資料，避免重複計分。"));
      pending = true;
    } else report(error);
  } finally {
    busy = false;
    if (pending) refresh();
  }
}

function exportLink(kind, title) {
  const backup = kind==="league";
  const file = kind+(backup ? ".json" : ".csv");
  let url = "/export/"+file;
  if (standalone) {
    const content = backup ? JSON.stringify(window.Qingjiao.backup()) : window.Qingjiao.csv(kind);
    url = URL.createObjectURL(new Blob([content], {type:backup ? "application/json" : "text/csv;charset=utf-8"}));
    exportURLs.push(url);
  }
  return `<a class="${backup ? "btn" : ""}" href="${url}" download="qingjiao-${file}">${title} ${icon("export")}</a>`;
}

form.addEventListener("change",async event=>{
  const input = event.target;
  if (input.id!=="backup-file" || !input.files.length) return;
  const file = input.files[0];
  input.value="";
  if (file.size>2*1024*1024) return report(new Error("請選擇 2 MiB 以內的備份。"));
  try {
    const backup = JSON.parse(await file.text());
    if (!modal.open || !input.isConnected) return;
    if (backup?.format!=="qingjiao-league/1" || typeof backup.title!=="string" ||
        !Array.isArray(backup.teams) || !Array.isArray(backup.matches)) throw new Error();
    pendingBackup = backup;
    openForm("還原賽事",`<div class="backup"><b>${text(backup.title)}</b>
      <p>${backup.teams.length} 支隊伍 · ${backup.matches.length} 場比賽</p></div>
      <p>確認後將覆蓋目前「${text(data.title)}」的所有資料。若要保留原賽事，請先備份。</p>`,
      "restore","","確認還原",true);
    form.querySelector(".form-foot [data-do=close]").focus();
  } catch {
    if (modal.open && input.isConnected) report(new Error("請選擇青椒小聯賽的 JSON 備份。"));
  }
});

modal.addEventListener("close", () => {
  pendingBackup = null;
  for (const url of exportURLs.splice(0)) URL.revokeObjectURL(url);
});

const prompts = {
  "drop-team":["刪除隊伍","刪除後無法復原。"],
  "drop-match":["刪除場次","這場比賽的所有得分都會移除。"],
  "knockout":["建立四強賽","排名前四名將晉級，例行賽與參賽名單將鎖定。"],
  "reset-knockout":["取消淘汰賽","刪除準決賽與決賽紀錄，保留例行賽。"],
  "empty":["清空賽事","移除所有隊伍、比分與賽程。建議先下載 JSON 備份。"],
  "demo":["載入範例","使用六隊範例取代所有現有隊伍與場次。"],
};

document.addEventListener("click",event=>{
  const target = event.target.closest("[data-do]");
  if (!target || !data || busy) return;
  const act=target.dataset.do, id=Number(target.dataset.id);
  if (Object.hasOwn(prompts,act)) {
    const [title,message]=prompts[act];
    return openForm(title,`<p>${message}</p>`,act,id,"確認",act!=="knockout");
  }
  switch (act) {
    case "refresh": return refresh();
    case "close": return modal.close();
    case "point": return save("point",{id,side:Number(target.dataset.side)});
    case "undo": case "start": return save(act,{id});
    case "show": selected=id; location.hash="board"; break;
    case "filter": filter=target.dataset.id; render(); break;
    case "new-match": return fixtureForm();
    case "edit": return fixtureForm(game(id));
    case "erase":
      for (const el of form.querySelectorAll(".sheet input")) el.value="";
      break;
    case "new-team": case "edit-team":
      return openForm(id?"編輯隊伍":"新增隊伍",`<label>隊名<input type="text" name="name" required maxlength="12" value="${text(teams.get(id)?.name||"")}"></label>
        ${id && !knockout()?button("drop-team","刪除隊伍",id,"link danger"):""}`,"team",id);
    case "pick-backup": return byId("backup-file").click();
    case "export":
      return openForm("備份與匯出",`<div class="backup"><b>賽事備份 · JSON</b>
        <p>保留比分、發球順序與撤銷紀錄，換裝置也能接著計分。</p>
        <div class="choices">${exportLink("league","下載備份")}
          ${button("pick-backup","還原備份","","plain")}</div>
        <input type="file" id="backup-file" accept=".json,application/json" hidden></div>
        <div class="downloads">${exportLink("matches","逐局比分與賽程 · CSV")}
        ${exportLink("standings","例行賽戰績 · CSV")}</div>`);
    case "settings":
      return openForm("賽事設定",`<label>賽事名稱<input name="title" value="${text(data.title)}" required maxlength="20"></label>
        <p class="help">${standalone ? "資料只留在此分頁，關閉前請先匯出。" : "本機儲存"} · 五局三勝 · 每局 11 分</p>
        <div class="choices">${button("demo","載入範例","","plain")}${button("empty","清空賽事","","plain danger")}</div>`,"title");
  }
});
form.addEventListener("submit",event=>{
  event.preventDefault();
  try { save(form.dataset.action, collect()); } catch(error) { report(error); }
});
modal.addEventListener("cancel",event=>{ if(busy) event.preventDefault(); });
window.addEventListener("hashchange",()=>{
  if(!data) return;
  if(view()!=="board") selected=recent=null;
  modal.close();
  render();
  window.scrollTo(0,0);
});
byId("settings").innerHTML=icon("settings");
byId("export").innerHTML=icon("export")+"<span>匯出</span>";
request("state").then(result=>{data=result; render(); if (pending) refresh();}).catch(()=>{
  app.innerHTML='<p class="blank">賽事資料載入失敗，<a href="./">重新整理</a></p>';
});
