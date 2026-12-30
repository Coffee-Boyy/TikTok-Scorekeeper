import { configuration, displayData, lineup, modes, seats, standings, versus } from "./studio.js";
import { tools, fields, frames, sources } from "./widgets.js";
import { esc, mount, clocks, clock, roundBoard } from "./boards.js";

const api = window.scorekeeper;
const el = id => document.getElementById(id);
const root = el("studio-page");
const nav = el("studio-nav");
const pages = { ledger:el("live-page"), reports:el("reports-page") };
const studio = () => current.show.studio;
let current, page = "ledger", tab = "Round", index = 0, tool = "scene";
let teamDraft, widgetDraft, dirty = false;
const num = n => Number(n || 0).toLocaleString();
const button = (op, label, kind="ghost", disabled=false) =>
  `<button type="button" class="button ${kind}" data-op="${esc(op)}" ${disabled ? "disabled" : ""}>${esc(label)}</button>`;
const copy = (id, label="Copy overlay link") => button("copy:"+id,label);
const title = (heading,actions="") => `<div class="st-line"><h2>${esc(heading)}</h2><div class="st-actions">${actions}</div></div>`;
const select = (key,label,value,items) => `<label>${esc(label)}<select data-key="${key}">${
  (Array.isArray(items) ? items.map(v => [v,v]) : Object.entries(items)).map(([k,v]) =>
    `<option value="${esc(k)}" ${String(value) === String(k) ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></label>`;
const input = (k,label,value,extra="") => `<label>${esc(label)}<input aria-label="${esc(label)}" data-key="${k}" value="${esc(value)}" ${extra}></label>`;
const toggle = (k,label,checked) => `<label class="st-check"><input type="checkbox" data-key="${k}" ${checked ? "checked" : ""}>${esc(label)}</label>`;
const picture = (k,label,value) => `<div class="st-actions">${value ? `<img class="st-thumb" alt="" src="http://127.0.0.1:17342/images/${esc(value)}">` : ""}
  ${button("image:"+k,label)}${value ? button("removeImage:"+k,"×") : ""}</div>`;
const giftInput = 'list="studio-gifts" placeholder="Choose or type"';
function changePage(next) {
  if (!current) return;
  if (dirty && !confirm("Discard unsaved edits?")) return;
  dirty = false;
  page = next;
  for (const b of nav.querySelectorAll("button")) {
    if (b.dataset.page === page) b.setAttribute("aria-current","page");
    else b.removeAttribute("aria-current");
  }
  pages.ledger.hidden = page !== "ledger";
  pages.reports.hidden = page !== "reports";
  root.hidden = Boolean(pages[page]);
  root.innerHTML = "";
  if (page === "home") home();
  if (page === "team") editTeam(studio().active);
  if (page === "extras") extras();
}
nav.addEventListener("click", e => {
  const next = e.target.dataset.page;
  if (!next || next === page) return;
  if (next === "reports") el("open-reports").click();
  else changePage(next);
});
el("open-reports").addEventListener("click", e => {
  changePage("reports");
  if (page !== "reports") e.stopImmediatePropagation();
},true);
el("reports-close").addEventListener("click", () => changePage("ledger"));
function tabs(selected,op,locked=false) {
  return `<div class="st-tabs">${studio().slots.map((s,i) => button(op+":"+i,s.config.name,i === selected ? "st-current" : "ghost",locked)).join("")}</div>`;
}
function tableRows(rows) {
  return rows.map((m,i) => `<div class="st-row"><small>${i+1}</small><b>${esc(m.name)}</b>
    <span>${num(m.count)} gifts</span><strong>${num(m.points)}</strong></div>`).join("") || '<p class="st-hint">No results yet.</p>';
}
function supporterRows(result) {
  return result.fans.map((fan,i) => {
    const breakdown = result.rows.filter(m => Object.hasOwn(fan.support,m.id)).map(m =>
      `<div class="st-row"><b>${esc(m.name)}</b><strong>${num(fan.support[m.id])}</strong></div>`).join("");
    return `<details><summary>${i+1}. ${esc(fan.name)} <small>${num(fan.count)} gifts · ${num(fan.points)} coins</small></summary>${breakdown}</details>`;
  }).join("") || '<p class="st-hint">No supporters yet.</p>';
}
function overview() {
  const st = studio();
  const result = standings(current.show,st.active,tab !== "Round");
  if (tab === "History") return st.history.map(h => `<details><summary>${esc(h.name)} #${h.number} · ${esc(h.winner)}
    <small>${new Date(h.ended).toLocaleString()}</small></summary><p>${esc(h.show)} · ${modes[h.mode]}</p>
    ${versus(h.mode) ? h.sides.map(m => esc(m.name)+" "+num(m.points)).join(" / ") : ""}
    ${tableRows(h.rows)}<h3>Top supporters · coins</h3>${tableRows(h.fans)}</details>`).join("") || '<p class="st-hint">Completed rounds will appear here.</p>';
  const fans = tab === "Supporters";
  return `<div class="st-metric">${fans ? "Top supporters · coins" : tab === "Round" ? "Round points" : "Collection points"} <strong>${num(fans ? result.fanCoins : result.total)}</strong></div>
    ${fans ? supporterRows(result) : tableRows(result.ranking)}
    ${tab === "Round" ? "<h3>Round supporters · coins</h3>"+supporterRows(result) : ""}
    ${fans ? copy("supporters","Copy supporter link") : ""}
    ${tab === "Totals" ? '<div class="st-actions">'+copy("totals","Copy ranking link")+button("clear","Clear totals","ghost",st.collecting)+"</div>" : ""}`;
}
function home() {
  const st = studio(), s = st.slots[st.active], c = s.config, r = s.round;
  const locked = r && r.status !== "ended";
  const members = lineup(s), n = seats(c);
  const rows = list => list.map((m,i) => `<div class="st-row"><small>${i+1}</small><b>${esc(m.icon)} ${esc(m.name)}</b>
    <span>${esc(m.gift || (m.handle && "@"+m.handle))}</span>${button("promote:"+m.id,"Lead","ghost",locked || m === members[0])}</div>`).join("");
  const open = [...root.querySelectorAll("details")].map(d => d.open);
  const html = `${tabs(st.active,"activate",locked)}<div class="st-grid">
    <section class="panel">${title(c.name,button("team","Edit team")+copy("active"))}
    <div class="st-line"><span>${modes[c.mode]} · Round ${r ? s.number : s.number+1}</span>
      ${button("collect",st.collecting ? "Stop collection" : "Start collection",st.collecting ? "ghost" : "success",locked || !members.length)}</div>
    ${members.length ? `<div class="st-stage"><div class="broadcast" id="round-preview"></div></div>
    <div class="st-actions st-center">
      ${button("reset","Reset","ghost",!r)}
      ${locked ? (r.status === "paused" ? button("resume","Resume","success") : button("pause","Pause","success")) : button("start","Start round","success")}
      ${button("end","End round","danger",!locked)}</div>
    <p class="st-hint">Rounds count only active time. Collection continues between rounds.</p>
    ${title("Lineup · "+Math.min(n,members.length)+" / "+n,button("rotate","Next lineup","ghost",locked || n >= members.length))}
    ${rows(members.slice(0,n))}${members.length > n ? "<h3>Waiting</h3>"+rows(members.slice(n)) : ""}` :
    `<div class="st-intro"><div class="st-kicker">${modes[c.mode]}</div><h2>Build your first lineup</h2>
    <p>Choose dancers and gifts, then start a round. You can import guests from the live scoreboard.</p>${button("team","Set up dancers","success")}</div>`}
    </section>
    <section class="panel">${title("Data overview",button("ledger","Review gifts"))}
    <div class="st-tabs">${["Round","Totals","Supporters","History"].map(t => button("tab:"+t,t,t === tab ? "st-current" : "ghost")).join("")}</div>${overview()}</section></div>`;
  if (html !== root.lastHome || !root.childElementCount) {
    root.lastHome = html;
    root.innerHTML = html;
    root.querySelectorAll("details").forEach((d,i) => { d.open = Boolean(open[i]); });
  }
  if (el("round-preview")) mount(el("round-preview"),"active",displayData(current.show));
}
function editTeam(i) {
  index = i;
  dirty = false;
  teamDraft = structuredClone(studio().slots[i].config);
  teamDraft.goals = teamDraft.goals.join(", ");
  renderTeam();
}
function renderTeam() {
  const c = teamDraft;
  const member = (m,i) => `<div class="st-member" data-item="${i}">
    <small>${i+1}</small>${picture("image",m.image ? "Edit" : "Photo",m.image)}${input("name","Display name",m.name,'maxlength="32"')}${input("handle","TikTok handle",m.handle,'placeholder="@handle"')}
    ${input("tiktokUserId","TikTok user ID",m.tiktokUserId,'inputmode="numeric"')}${input("gift","Gift",m.gift,giftInput)}
    ${input("icon","Icon",m.icon,'maxlength="12"')}${select("side","Team",m.side,["A","B"])}
    <div class="st-actions">${button("up:"+i,"↑","ghost",!i)}${button("down:"+i,"↓","ghost",i === c.cast.length-1)}${button("remove:"+i,"×")}</div>
    </div>`;
  root.innerHTML = `${tabs(index,"edit")}<section class="panel">
    ${title("Configuration "+(index+1),button("duplicate","Copy active cast")+button("backup","Backup all")+button("restore","Restore")+copy("slot"+index,"Copy saved link")+button("save","Save configuration","success"))}
    <div class="st-form">${input("name","Name",c.name,'maxlength="28"')}${select("mode","Mode",c.mode,modes)}
    ${select("size","PK seats",c.size,[3,4,5,6,7,8])}${input("seconds","Seconds",c.seconds,'type="number" min="1" max="86400"')}
    ${select("unit","Score by",c.unit,{ coins:"Gift value",count:"Gift quantity",chat:"Chat votes",both:"Gifts + chat" })}
    ${input("goals","KPI / stage targets",c.goals)}${input("teamA","Team A",c.teamA)}${input("teamB","Team B",c.teamB)}</div>
    <div class="st-actions">${Object.entries({timed:"Timer",showScore:"Scores",showRank:"Rank",showGift:"Gifts",showFans:"Supporters",horizontal:"Horizontal",onlyMapped:"Mapped gifts only"}).map(([k,label]) => toggle(k,label,c[k])).join("")}</div>
    <p class="st-hint">Chat accepts a lineup number or exact name once per viewer per round. Assigned gifts take priority over general routing during collection.</p>
    </section><section class="panel">${title("Cast · "+c.cast.length+" / 12",button("import","Import guests")+button("add","+ Dancer","ghost",c.cast.length >= 12))}
    ${c.cast.map(member).join("") || '<p class="st-hint">Add a dancer or import the current guest list.</p>'}
    </section><section class="panel">${title("Overlay preview",button("home","Back to Home"))}<div class="st-stage"><div class="broadcast" id="team-preview"></div></div></section>`;
  teamPreview();
}
function teamPreview() {
  const target = el("team-preview");
  try {
    const config = configuration(teamDraft);
    const slot = { config, order:config.cast.map(m=>m.id), round:null };
    const scores = standings({ ...current.show,studio:{ slots:[slot] } },0);
    target.innerHTML = roundBoard({ config,scores,totals:scores,number:0 });
    clocks(target);
  } catch (e) { target.textContent = e.message; }
}
function editWidget(id) {
  tool = id;
  widgetDraft = structuredClone(studio().widgets[tool].config);
  dirty = false;
  renderTool();
}
function extras() {
  root.innerHTML = `<div class="st-extras"><aside class="panel"><input type="search" id="st-search" placeholder="Search tools" aria-label="Search tools">
    ${Object.entries(tools).map(([id,label]) => button("tool:"+id,label)).join("")}</aside>
    <section id="st-tool" class="panel"></section></div>`;
  el("st-search").oninput = e => {
    for (const b of root.querySelectorAll("aside button")) b.hidden = !b.textContent.toLowerCase().includes(e.target.value.toLowerCase());
  };
  editWidget(tool);
}
const hints = {
  scene:"Combine the four sources below. Use their individual tabs to edit names, portraits, actions and timer duration.",
  badges:"Choose a portrait and frame for each award. Live sources replace the text with the leader’s name. Round leader uses the cast photo when available.",
  menu:"Match the gift name exactly. Add a PNG for a custom icon. Counts use completed gift quantities. The highest count glows gold.",
  vote:"Chat accepts the option number or exact label. Gift votes count quantity. Save options before starting.",
  teams:"Combine totals from local team configurations. Each gift counts in the configuration collecting when it arrived.",
  label:"Use {name}, {gift}, {count} or {comment}. This is an on-screen label printer.",
  goals:"Set a target to zero to hide that goal.",
  timer:"The crew layout uses this timer. Changing the duration resets the clock.",
  wheel:"Save the segments before spinning.",
  fans:"Draw randomly from unique eligible viewers. Reset to clear earlier entries."
};
function renderTool() {
  for (const b of root.querySelectorAll("aside button")) b.classList.toggle("st-current",b.dataset.op === "tool:"+tool);
  const c = widgetDraft;
  const form = Object.entries(fields[tool]).map(([k,f]) => {
    if (f.options === "image") return picture(k,f.label,c[k]);
    if (typeof f.value === "boolean") return toggle(k,f.label,c[k]);
    if (typeof f.value === "number") return input(k,f.label,c[k],`type="number" min="${f.options[0]}" max="${f.options[1]}"`);
    return f.options ? select(k,f.label,c[k],f.options) : input(k,f.label,c[k]);
  }).join("");
  const items = c.items?.map((m,i) => `<div class="st-item" data-item="${i}">${toggle("enabled",String(i+1),m.enabled)}
    ${tool === "badges" ? input("title","Title",m.title)+input("name","Name",m.name)+select("frame","Border",m.frame,frames)+select("source","Name source",m.source,sources)+picture("image","Portrait",m.image)+copy("badge"+i,"Link") :
      input("gift","Gift",m.gift,giftInput)+input("label","Action",m.label)+input("icon","Icon",m.icon)+toggle("count","Count",m.count)+picture("image","Image",m.image)+
      `<div class="st-actions">${button("minus:"+i,"−")}<span data-count="${i}"></span>${button("plus:"+i,"+")}</div>`}</div>`).join("") || "";
  el("st-tool").innerHTML = `${title(tools[tool],copy(tool)+button("apply","Save changes","success"))}
    <div class="st-stage ${["scene","badges","menu","banner"].includes(tool) ? "st-wide" : ""}"><div class="broadcast" id="widget-preview"></div></div>
    <div class="st-actions st-center" id="widget-actions"></div>
    <p class="st-hint">${esc(hints[tool] || "Start listening for live events or reset to clear this widget.")}</p>
    <div class="st-form">${form}</div>${items}${tool === "fans" ? '<div id="st-draws"></div>' : ""}`;
  widgetPreview();
}
function widgetPreview() {
  const w = studio().widgets[tool];
  const data = displayData(current.show);
  const c = widgetDraft;
  data.widgets[tool].config = c;
  mount(el("widget-preview"),tool,data);
  if (tool === "fans") el("st-draws").innerHTML = "<h3>Draw history</h3>"+w.recent.map(d =>
    `<div class="st-row"><small>${new Date(d.at).toLocaleTimeString()}</small><b>${esc(d.name)}</b></div>`).join("");
  const controls = el("widget-actions");
  const active = w.active && (!w.deadline || w.deadline > Date.now());
  let html = "";
  if (tool === "wheel") html = button("widget:spin","Spin","success")+button("widget:quick","Quick pick");
  else if (tool === "scene") html = ["banner","badges","menu","timer"].map(id => button("tool:"+id,tools[id])).join("");
  else if (!["teams","banner","badges"].includes(tool)) {
    html = button(active ? "widget:pause" : "widget:start",active ? "Pause" : w.remaining ? "Resume" : "Start",active ? "ghost" : "success")+button("widget:reset","Reset");
    if (["fireworks","fountain","label"].includes(tool)) html += button("widget:test","Send test to overlay");
    if (tool === "fans") html += button("widget:quick","Draw winner","success");
  }
  if (controls.innerHTML !== html) controls.innerHTML = html;
  root.querySelectorAll("[data-count]").forEach(span => {
    span.textContent = num(w.values["g"+c.items[+span.dataset.count].gift.trim().toLowerCase()]);
  });
}
function group(target) {
  const row = target.closest("[data-item]");
  if (page === "team") return row ? teamDraft.cast[+row.dataset.item] : teamDraft;
  return row ? widgetDraft.items[+row.dataset.item] : widgetDraft;
}
root.addEventListener("input",e => {
  const t = e.target;
  if (!t.dataset.key) return;
  dirty = true;
  group(t)[t.dataset.key] = t.type === "checkbox" ? t.checked : t.value;
  if (page === "team") teamPreview();
  else widgetPreview();
});
function allowDiscard() { return !dirty || confirm("Discard unsaved edits?"); }
root.addEventListener("click", async e => {
  const b = e.target.closest("[data-op]");
  if (!b) return;
  const [op,arg] = b.dataset.op.split(":");
  const i = Number(arg);
  const cast = teamDraft?.cast;
  const widget = (op,extra) => api.studio("widget",{ id:tool,op,...extra });
  try {
    if (["ledger","team","home"].includes(op)) return changePage(op);
    if (op === "copy") {
      await api.copyBoard(arg);
      notice("Overlay link copied. Add it as a browser source.");
    } else if (op === "tab") { tab = arg; home(); }
    else if (op === "edit") { if (allowDiscard()) editTeam(i); }
    else if (op === "tool") { if (allowDiscard()) editWidget(arg); }
    else if (op === "save") {
      await api.studio("save",{ index,config:teamDraft });
      editTeam(index);
      notice("Configuration saved. Select its tab on Home to collect.");
    } else if (op === "backup" || op === "restore") {
      if (op === "restore" && !confirm("Replace all eight configurations and clear their collection totals? Round history and gift reports will be kept.")) return;
      if (await api.studioBackup(op === "restore")) {
        if (op === "restore") editTeam(index);
        notice(op === "restore" ? "Teams restored." : "Saved configurations backed up.");
      }
    } else if (["add","import","duplicate","up","down","remove"].includes(op)) {
      if (op === "add" && cast.length < 12) cast.push({id:crypto.randomUUID(),side:cast.length%2 ? "B":"A"});
      if (op === "import") for (const p of current.show.participants) {
        if (p.role !== "guest" || cast.length >= 12 || cast.some(m => m.name === p.name || (p.handle && m.handle === p.handle))) continue;
        cast.push({id:crypto.randomUUID(),name:p.name,handle:p.handle,tiktokUserId:p.tiktokUserId,side:cast.length%2 ? "B":"A"});
      }
      if (op === "duplicate") teamDraft.cast = structuredClone(studio().slots[studio().active].config.cast);
      if (op === "remove") cast.splice(i,1);
      if (op === "up" || op === "down") cast.splice(i+(op === "up" ? -1 : 1),0,...cast.splice(i,1));
      dirty = true;
      renderTeam();
    } else if (op === "image" || op === "removeImage") {
      const item = group(b);
      const asset = op === "image" ? await api.studioImage() : "";
      if (asset === null) return;
      item[arg] = asset;
      dirty = true;
      if (page === "team") renderTeam();
      else renderTool();
    } else if (op === "apply") {
      await widget("save",{config:widgetDraft});
      editWidget(tool);
      notice("Overlay updated.");
    } else if (["widget","minus","plus"].includes(op)) {
      if (dirty) throw Error("Save changes before controlling this widget.");
      if (op === "widget") await widget(arg);
      else await widget("adjust",{index:i,delta:op === "minus" ? -1 : 1});
    } else {
      if (op === "clear" && !confirm("Clear scores for this configuration? The gift ledger and history will be kept.")) return;
      if (op === "reset" && !confirm("Reset the displayed round without adding it to history? Collection totals are kept.")) return;
      await api.studio(op,{index:i,id:arg});
    }
  } catch (error) { notice(error.message.replace(/^Error invoking remote method .*?: Error: /,""),true); }
});

function update(next) {
  current = next;
  const st = studio(), s = st.slots[st.active];
  const gifts = [...new Set([...GIFT_CATALOG,...next.giftNames])].sort();
  const list = el("studio-gifts");
  if (list.dataset.size !== String(gifts.length)) {
    list.innerHTML = gifts.map(g => `<option value="${esc(g)}"></option>`).join("");
    list.dataset.size = String(gifts.length);
  }
  el("studio-status").innerHTML = st.collecting ? `● ${esc(s.config.name)} · ${esc(s.round?.status || "Collecting")} ${s.round && s.config.timed ? clock(s.round,s.config) : ""}` : "";
  if (page === "home") home();
  if (page === "extras") widgetPreview();
  clocks(nav);
}
window.studioView = {update};
if (state) update(state);
setInterval(() => {
  clocks(nav);
  clocks(root);
  if (page === "extras" && ["timer","vote"].includes(tool)) {
    const w = studio().widgets[tool];
    if (w.deadline && w.deadline <= Date.now() && root.querySelector('[data-op="widget:pause"]')) widgetPreview();
  }
},250);
