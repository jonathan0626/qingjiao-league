"use strict";

// The Pages build loads this file in place of the local Flask API. No network
// requests or shared credentials are involved. Both editions use app.js.
window.Qingjiao = (() => {
  const seed = JSON.parse(document.getElementById("seed").textContent);
  const key = "qingjiao:v1:" + location.pathname.replace(/index\.html$/, "");
  const warning = document.getElementById("storage-warning");
  const stages = {league:"例行賽", semi1:"準決賽 A", semi2:"準決賽 B", final:"決賽"};
  const statuses = {live:"進行中", next:"未開賽", done:"已完賽"};

  function check(ok, message="編號或數值超出可用範圍。") {
    if (!ok) throw new Error(message);
  }
  const validId = id => Number.isSafeInteger(id) && id > 0;
  const validSide = side => side === 0 || side === 1;
  function find(list, id) {
    const row = list.find(item => item.id === id);
    check(row, "找不到指定的隊伍或場次。");
    return row;
  }

  function name(value, max) {
    check(typeof value === "string", "請填寫名稱。");
    const result = value.normalize("NFKC").trim();
    check(result && [...result].length <= max && !/\p{C}/u.test(result),
      "名稱須為 1 至 " + max + " 個可見字元。");
    return result;
  }

  // Mirror scoring.py. Only a completed game may precede another game.
  function summarize(sheet, first=0) {
    check(Array.isArray(sheet) && sheet.length <= 5, "每場最多五局。");
    check(validSide(first));
    const score = [0,0];
    let complete = false;
    for (const pair of sheet) {
      check(!score.includes(3), "先贏三局即勝出，請移除多餘的局數。");
      check(Array.isArray(pair) && pair.length === 2 &&
        pair.every(p=>Number.isInteger(p) && p>=0 && p<=999), "請輸入 0 到 999 的整數比分。");
      const high = Math.max(...pair);
      const gap = high - Math.min(...pair);
      complete = high >= 11 && gap >= 2;
      check(high <= 11 || gap <= 2, "單局達 11 分且領先兩分即結束，請檢查局分。");
      if (complete) score[pair[0] > pair[1] ? 0 : 1]++;
      else check(pair === sheet.at(-1), "上一局結束後才能記錄下一局。");
    }
    const done = score.includes(3);
    const games = complete && !done ? [...sheet, [0,0]] : sheet;
    const status = done ? "done" : games.length ? "live" : "next";
    let server = null;
    if (status === "live") {
      const [a,b] = games.at(-1);
      const changes = a+b < 20 ? Math.floor((a+b)/2) : a+b-10;
      server = (first + games.length - 1 + changes) % 2;
    }
    return {games, score, status, server, winner:done ? score.indexOf(3) : null};
  }

  function standings(db) {
    const rows = new Map(db.teams.map(({id})=>[id, {id,played:0,wins:0,losses:0,won:0,lost:0,diff:0}]));
    for (const m of db.matches) {
      if (m.stage !== "league" || m.status !== "done") continue;
      m.teams.forEach((id,i)=>{
        const r = rows.get(id);
        r.played++;
        r[i===m.winner ? "wins" : "losses"]++;
        r.won += m.score[i];
        r.lost += m.score[1-i];
        r.diff = r.won - r.lost;
      });
    }
    return [...rows.values()].sort((a,b)=>b.wins-a.wins || b.diff-a.diff || b.won-a.won || a.id-b.id);
  }

  function fixture(db, {teams, court, first=0, games=[]}, old, stage="league") {
    check(Array.isArray(teams) && teams.length===2 && teams[0]!==teams[1], "請選擇兩支不同的隊伍。");
    for (const teamId of teams) find(db.teams, teamId);
    check(Number.isInteger(court) && court>=1 && court<=32);
    const scores = summarize(games, first);
    if (old) {
      const changed = old.teams.some((id,i)=>id!==teams[i]);
      check(!changed || old.stage==="league", "淘汰賽對戰組合由晉級結果決定。");
      if (changed || JSON.stringify(old.games)!==JSON.stringify(scores.games)) delete db.undo[old.id];
      Object.assign(old, {teams,court,first}, scores);
    } else {
      db.matches.push({id:db.nextMatch++, stage, teams, court, first, ...scores});
    }
  }

  function remove(db, match) {
    db.matches.splice(db.matches.indexOf(match), 1);
    delete db.undo[match.id];
  }

  function adjust(db, action, match, side) {
    let games = match.games;
    if (action==="start") {
      check(match.status==="next", "此場比賽已開賽。");
      games = [[0,0]];
    } else if (action==="undo") {
      check(db.undo[match.id]?.length, "尚無可以撤銷的得分。");
      games = db.undo[match.id].pop();
    } else {
      check(match.status==="live", "請在進行中的比賽記分。");
      check(validSide(side));
      (db.undo[match.id] ??= []).push(structuredClone(games));
      games.at(-1)[side]++;
    }
    Object.assign(match, summarize(games, match.first));
  }

  function reconcileFinal(db) {
    const final = db.matches.find(m=>m.stage==="final");
    const teams = db.matches.filter(m=>["semi1","semi2"].includes(m.stage) && m.status==="done")
      .map(m=>m.teams[m.winner]);
    if (final) {
      if (final.teams.every((id,i)=>id===teams[i])) return;
      check(!final.games.length, "更改晉級隊伍前，請先將決賽改為未開賽。");
      if (teams.length===2) final.teams = teams;
      else remove(db,final);
    } else if (teams.length===2) fixture(db, {teams,court:1}, null, "final");
  }

  function reset(db, sample) {
    db.sample = Number(sample);
    db.teams = [];
    db.matches = [];
    db.undo = {};
    if (!sample) return;
    const ids = new Map();
    for (const team of seed.teams) {
      ids.set(team.id, db.nextTeam);
      db.teams.push({id:db.nextTeam++,name:team.name});
    }
    for (const row of seed.matches) {
      if (seed.undo[row.id]) db.undo[db.nextMatch] = structuredClone(seed.undo[row.id]);
      fixture(db, {...row, teams:row.teams.map(id=>ids.get(id))});
    }
  }

  function apply(db, action, body) {
    const {id} = body;
    const locked = db.matches.some(m=>m.stage!=="league");
    if (["empty","demo","reset-knockout"].includes(action)) {
      check(body.confirm===true, "請先確認重設。");
      if (action==="reset-knockout") {
        for (const m of [...db.matches]) if(m.stage!=="league") remove(db,m);
      } else reset(db,action==="demo");
    } else if (action==="title") {
      db.title = name(body.title,20);
    } else if (action==="drop-team") {
      check(!locked, "進行淘汰賽時只能修改隊名。");
      check(!db.matches.some(m=>m.teams.includes(id)), "已有關聯場次，請先調整賽程。");
      db.teams.splice(db.teams.indexOf(find(db.teams,id)),1);
    } else if (action==="team") {
      const label = name(body.name,12);
      const canonical = s=>s.toUpperCase().toLowerCase();
      check(!db.teams.some(t=>t.id!==id && canonical(t.name)===canonical(label)), "這個隊名已經使用。");
      if (id==null) {
        check(!locked, "進行淘汰賽時只能修改隊名。");
        db.teams.push({id:db.nextTeam++,name:label});
      } else find(db.teams,id).name=label;
    } else if (action==="knockout") {
      check(!locked, "已建立淘汰賽。");
      const ranking = standings(db);
      check(ranking.length>=4 && ranking.every(t=>t.played), "至少需要四隊，且每隊都要有完賽紀錄。");
      check(db.matches.every(m=>m.status==="done"), "請先完成所有例行賽。");
      const [a,b,c,d] = ranking.map(t=>t.id);
      fixture(db,{teams:[a,d],court:1},null,"semi1");
      fixture(db,{teams:[b,c],court:2},null,"semi2");
    } else {
      check(["fixture","drop-match","point","start","undo"].includes(action), "不支援的賽事操作。");
      const m = action==="fixture" && id===undefined ? null : find(db.matches,id);
      check(!locked || (m && m.stage!=="league" && action!=="drop-match"), "如需調整賽程，請先取消淘汰賽。");
      if (action==="drop-match") remove(db,m);
      else if (action==="fixture") fixture(db,body,m);
      else adjust(db,action,m,body.side);
      check(db.matches.filter(m=>m.status==="live").length<=1,
        "已有一場比賽進行中，請先完成該場或編輯為未開賽。");
      if (m && ["semi1","semi2"].includes(m.stage)) reconcileFinal(db);
    }
    db.revision++;
  }

  function snapshot(db) {
    const matches=db.matches.map(m=>({...m, undoable:Boolean(db.undo[m.id]?.length)}));
    return {title:db.title, sample:db.sample, revision:db.revision, teams:db.teams, matches, standings:standings(db)};
  }

  // Validate persisted identifiers and re-derive all results before displaying.
  function restore(data) {
    check(validId(data.nextMatch) && validId(data.nextTeam) && validId(data.revision));
    check(validSide(data.sample));
    const db = {title:name(data.title,20), sample:data.sample, revision:data.revision,
      nextTeam:data.nextTeam, nextMatch:data.nextMatch, teams:[], matches:[], undo:{}};
    for (const team of data.teams) {
      check(validId(team.id) && team.id<db.nextTeam);
      db.teams.push({id:team.id,name:name(team.name,12)});
    }
    for (const m of data.matches) {
      check(validId(m.id) && m.id<db.nextMatch && Object.hasOwn(stages,m.stage));
      const row = {id:m.id,stage:m.stage,teams:m.teams,games:m.games};
      fixture(db,m,row);
      db.matches.push(row);
      if (data.undo[m.id]) db.undo[m.id]=data.undo[m.id].map(g=>summarize(g).games);
    }
    return db;
  }

  function load() {
    try {
      const saved = sessionStorage.getItem(key);
      if (saved) return restore(JSON.parse(saved));
    } catch {
      warning.hidden=false;
    }
    const db = {title:seed.title, revision:0, nextTeam:1, nextMatch:1};
    reset(db,true);
    return db;
  }

  let db=load();
  function dispatch(action, body={}) {
    if (action!=="state") {
      const draft = structuredClone(db);
      apply(draft,action,structuredClone(body));
      db=draft;
      try {
        sessionStorage.setItem(key, JSON.stringify(db));
        warning.hidden=true;
      } catch {
        warning.hidden=false;
      }
    }
    return snapshot(db);
  }

  function csv(kind) {
    const rows = [];
    const names = new Map(db.teams.map(t=>[t.id,/^[=+@-]/.test(t.name) ? "'"+t.name : t.name]));
    if (kind==="standings") {
      rows.push(["排名","隊伍","場次","勝","敗","得局","失局","局差"]);
      standings(db).forEach((r,i)=>rows.push([i+1,names.get(r.id),r.played,r.wins,r.losses,r.won,r.lost,r.diff]));
    } else {
      const header = ["場次","賽制","桌次","狀態","甲隊","乙隊","甲得局","乙得局","勝隊"];
      for (let n=1;n<=5;n++) header.push("第"+n+"局甲","第"+n+"局乙");
      rows.push(header);
      db.matches.forEach((m,i)=>{
        const teams=m.teams.map(id=>names.get(id));
        const scores=m.games.flat();
        rows.push([i+1,stages[m.stage],m.court,statuses[m.status],...teams,...m.score,
          teams[m.winner] || "", ...scores, ...Array(10-scores.length).fill("")]);
      });
    }
    const quote = x => /[",\r\n]/.test(x) ? '"' + String(x).replaceAll('"','""') + '"' : x;
    return "\ufeff"+rows.map(row=>row.map(quote).join(",")).join("\r\n")+"\r\n";
  }

  return {dispatch, csv};
})();
