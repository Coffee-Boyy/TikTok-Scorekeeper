import { split } from "./widgets.js";
import { modes, versus } from "./studio.js";

export const esc = v => String(v ?? "").replace(/[&<>"']/g, c =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const number = n => Number(n || 0).toLocaleString();
const img = (file, fallback) => file && /^[a-f0-9-]{36}\.png$/.test(file)
  ? `<img alt="" src="http://127.0.0.1:17342/images/${file}">` : esc(fallback);
const empty = '<div class="bc-empty">Waiting for activity</div>';
const meter = (n,max) => `<progress value="${Math.min(n,max)}" max="${Math.max(1,max)}"></progress>`;
export function clock(w, config = w.config) {
  const total = config.duration ?? config.seconds;
  return `<span class="bc-clock" data-total="${total}" data-until="${w.deadline || 0}" data-left="${w.remaining ?? total*1000}" data-up="${Boolean(config.up)}" data-done="${esc(config.done || "00:00")}"></span>`;
}
export function clocks(root) {
  const now = Date.now();
  for (const el of root.querySelectorAll(".bc-clock")) {
    const d = el.dataset;
    const left = Math.max(0,Math.ceil((+d.until ? d.until-now : +d.left)/1000));
    const t = d.up === "true" ? +d.total-left : left;
    const label = left === 0 ? d.done : [Math.floor(t/60),t%60].map(n => String(n).padStart(2,"0")).join(":");
    if (label !== el.textContent) el.textContent = label;
    el.classList.toggle("urgent",left <= 10);
  }
  root.querySelectorAll("[data-hide]").forEach(el => { if (+el.dataset.hide < now) el.hidden = true; });
}

function badge(m,i,slot,widgets) {
  if (!m.enabled) return "";
  const dynamic = { "Round leader": slot.scores.ranking[0], "Top supporter": slot.totals.fans[0],
    "Top liker": widgets.likers.ranking[0] }[m.source];
  const name = dynamic?.name || m.name || "";
  const mark = { Silver:"♛", Gold:"♛", Evergreen:"🔔", Holly:"🎀", Star:"✦", Neon:"✧" }[m.frame];
  const ornaments = Array.from({ length:12 },(_,j) => `<i style="--angle:${j*30}deg">${["Holly","Evergreen"].includes(m.frame) ? (j%2 ? "●" : "❄") : "✦"}</i>`).join("");
  return `<div class="bc-badge ${m.frame}" data-position="${i}">
    <div class="bc-ring"><div class="bc-face">${img(dynamic?.image || m.image,name[0] || "★")}</div>${ornaments}<b>${mark}</b></div>
    <div class="bc-sash">${esc(m.title)}</div><div class="bc-who">${esc(name)}</div></div>`;
}
function menuBoard(w) {
  const c = w.config;
  const counts = c.items.map(m => m.enabled ? w.values["g"+m.gift.toLowerCase()] || 0 : 0);
  const high = Math.max(...counts);
  return `<div class="bc-menu" style="--opacity:${c.opacity/100}">${c.items.map((m,i) => !m.enabled ? "" :
    `<div class="bc-tile ${high && high === counts[i] && c.highlight ? "bc-hot" : ""}" data-cell="${i}" style="--cell:${i}">
      <div class="bc-symbol">${img(m.image,m.icon || "🎁")}</div>
      ${m.count && c.showCounts ? `<b>${number(counts[i])}</b>` : ""}
      <div><span class="${c.scroll && m.label.length > 9 ? "bc-scroll" : ""}">${esc(m.label)}</span></div>
    </div>`).join("")}</div>`;
}
function scene(view, data) {
  const w = data.widgets, c = w.scene.config;
  const banner = `<div class="bc-banner"><span>${img(w.banner.config.logo,"✦")}</span>${esc(w.banner.config.name)}</div>`;
  const badges = w.badges.config.items.map((m,i) => badge(m,i,data.slots[data.active],w));
  const time = `<div class="bc-rt">${esc(w.timer.config.title)} ${clock(w.timer)}</div>`;
  if (view.startsWith("badge") && view !== "badges") return `<div class="bc-single">${badges[Number(view.at(-1))]}</div>`;
  if (view === "banner") return banner;
  if (view === "menu") return menuBoard(w.menu);
  return `<div class="bc-scene">${c.showBadges || view === "badges" ? `<div class="bc-badges">${badges.join("")}</div>` : ""}
    ${view === "badges" ? "" : (c.showBanner ? banner : "") + (c.showTime ? time : "") + (c.showMenu ? menuBoard(w.menu) : "")}</div>`;
}
const row = (name,n,detail="") => `<div class="bc-line"><span>${esc(name)}</span><strong>${number(n)}</strong></div>${detail}`;
const card = (title,content) => `<div class="bc-card"><div class="bc-head">${esc(title)}</div>${content || empty}</div>`;

export function roundBoard(slot) {
  const { config:c, scores, totals, round:r, number:n } = slot;
  const result = ["order","mvp"].includes(c.mode) ? totals : scores;
  const rows = c.mode === "order" || !c.showRank ? result.rows : result.ranking;
  const head = `<div class="bc-line"><span>${esc(c.name)} · ${modes[c.mode]}</span>${c.timed && !["order","mvp"].includes(c.mode) ? clock(r || {},c) : ""}</div>`;
  const sides = result.sides;
  const battle = versus(c.mode) ? `<div class="bc-line"><b>${esc(sides[0].name)} ${c.showScore ? number(sides[0].points) : ""}</b> VS <b>${esc(sides[1].name)} ${c.showScore ? number(sides[1].points) : ""}</b></div>
    <div class="bc-split">${meter(result.total ? sides[0].points : 1,result.total || 2)}</div>` : "";
  const tiles = rows.map((m,i) => {
    const level = c.goals.filter(g => m.points >= g).length;
    const progress = ["kpi","stage","freedom"].includes(c.mode) ?
      `<div class="bc-target">${c.mode === "stage" ? "LV "+(1+Math.min(level,c.goals.length-1)) : ""} ${c.goals[level] ? "→ "+number(c.goals[level]) : "✓ Goal met"}
        <div>${c.goals.map((g,j) => `<span>${meter(Math.max(0,m.points-(c.goals[j-1]||0)),g-(c.goals[j-1]||0))}<small>${c.mode === "stage" ? "LV "+(j+1)+" · " : ""}${number(g)}</small></span>`).join("")}</div></div>` : "";
    return `<div class="bc-player ${versus(c.mode) ? "bc-"+m.side : ""}"><div>
      ${m.image ? `<span class="bc-avatar">${img(m.image,"")}</span>` : ""}
      ${c.mode === "mvp" && !i ? "♛ " : c.showRank ? (i+1)+". " : ""}${esc(m.icon)} ${esc(m.name)}
      ${c.showGift && m.gift ? `<small>${esc(m.gift)}</small>` : ""}
      ${["chat","both"].includes(c.unit) ? `<small>Chat ${m.position}</small>` : ""}</div>
      ${c.showScore ? `<strong>${number(m.points)}</strong>` : ""}${progress}</div>`;
  }).join("");
  const fans = c.showFans ? result.fans.slice(0,3).map(f => row("♥ "+f.name,f.points)).join("") : "";
  return `<div class="bc-card">${head}<div class="bc-head">Round ${r ? n : n+1} · ${esc(r?.winner || r?.status || "Ready")}</div>${battle}<div class="bc-players ${c.horizontal ? "bc-across" : ""}">${tiles || empty}</div>${fans}</div>`;
}

function effect(id,w) {
  const e = w.recent[0], c = w.config;
  if (!e || Date.now()-e.at >= c.speed*1000) return "";
  const burst = id === "fireworks";
  const sparks = Array.from({length:c.intensity},(_,i) => {
    const angle = i*2*Math.PI/c.intensity;
    const x = burst ? Math.cos(angle)*38 : (i*7%69)-34;
    const y = burst ? Math.sin(angle)*38 : -25-(i*9%48);
    return `<span style="--x:${x}cqw;--y:${y}cqw;--h:${i*49};--delay:${i%5*.06}s">${burst ? "✦" : esc(e.icon)}</span>`;
  }).join("");
  return `<div class="bc-sparks ${burst ? "" : "bc-fountain"}" data-hide="${e.at+c.speed*1000}" style="--speed:${c.speed}s">
    ${sparks}<b>${c.names === false ? "" : esc(e.name)} ${esc(e.gift)} ${esc(e.icon)}</b></div>`;
}
function wheel(w) {
  const options = split(w.config.choices);
  const angle = 360/options.length;
  const gradient = options.map((_,i) => `hsl(${213+i*137} 60% 35%) ${i*angle}deg ${(i+1)*angle}deg`).join(",");
  const rotation = w.spin ? 1800 - (w.selected+.5)*angle : 0;
  const spin = w.spin && !w.quick && Date.now()-w.spin < w.config.duration*1000;
  return `<div class="bc-wheel ${spin ? "bc-spin" : ""}" data-spin="${w.spin || 0}" style="--duration:${w.config.duration}s">
    <div style="background:conic-gradient(${gradient});--turn:${rotation}deg">${options.map((s,i) =>
      `<span style="transform:rotate(${(i+.5)*angle}deg)">${esc(s)}</span>`).join("")}</div><b>${esc(w.winner)}</b></div>`;
}

export function markup(view,data) {
  if (view === "active" || /^slot[0-7]$/.test(view)) return roundBoard(data.slots[view === "active" ? data.active : +view.at(-1)]);
  if (["scene","menu","banner","badges"].includes(view) || /^badge[0-3]$/.test(view)) return scene(view,data);
  if (view === "totals" || view === "supporters") {
    const slot = data.slots[data.active], fans = view === "supporters";
    const list = fans ? slot.totals.fans.slice(0,10) : slot.totals.ranking;
    return card(slot.config.name + (fans ? " · Supporters" : " · Ranking"),
      list.map((m,i) => row((i+1)+". "+m.name,m.points)).join(""));
  }
  const w = data.widgets[view], c = w?.config;
  switch (view) {
    case "timer": return `<div class="bc-timer">${esc(c.title)} ${clock(w)}</div>`;
    case "goals": return card("Interaction goals",["gifters","likes","follows"].filter(k => c[k]).map(k =>
      row(k+" / "+number(c[k]),w[k],meter(w[k],c[k]))).join(""));
    case "counter": return card(c.coins ? "Gift coins" : "Gift counter",Object.entries(w.values).sort((a,b) => b[1]-a[1]).slice(0,c.limit)
      .map(([k,n]) => row(w.names[k],n,c.goal ? meter(n,c.goal) : "")).join(""));
    case "likers": return card("Top likers",w.ranking.map(m => row(m.name,m.points)).join(""));
    case "teams": {
      const teams = [...new Set(split(c.slots))].map(i => data.slots[+i-1]).sort((a,b) => b.totals.total-a.totals.total);
      const dancers = teams.flatMap(t => t.totals.rows).sort((a,b) => b.points-a.points);
      return card("Teams",teams.map(t => row(t.config.name,t.totals.total)).join("")) +
        (c.dancers ? card("Dancers", dancers.slice(0,c.limit).map(m => row(m.name,m.points)).join("")) : "");
    }
    case "vote": {
      const sum = Object.values(w.values).reduce((n,v) => n+v,0);
      return card(c.title,clock(w)+split(c.choices).map((s,i) => row((i+1)+". "+s+(c.method === "Chat" ? "" : " · "+split(c.gifts)[i]),
        w.values[i],meter(w.values[i] || 0,sum || 1))).join(""));
    }
    case "check": return card("Check-in · "+new Date().toLocaleDateString(),row("Checked in",w.entries)+
      w.recent.slice(0,c.limit).map(e => `<div>✓ ${esc(e.name)}</div>`).join(""));
    case "fans": return card("Lucky fans",row("Eligible viewers",w.entries)+`<strong>${esc(w.winner)}</strong>`);
    case "wheel": return wheel(w);
    case "label": {
      const e = w.recent[0];
      if (!e) return "";
      return `<div data-at="${e.at}" class="bc-label ${c.paper}">${esc(c.template.replace(/\{(name|gift|comment|count)\}/g,(_,k) => e[k] || ""))}</div>`;
    }
    case "fireworks": case "fountain": return effect(view,w);
    default: return "";
  }
}
export function mount(root,view,data) {
  const html = markup(view,data);
  if (root.lastMarkup !== html) {
    root.innerHTML = html;
    root.lastMarkup = html;
  }
  clocks(root);
}
