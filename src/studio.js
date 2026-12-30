import { createWidgets, interact, widgetCommand } from "./widgets.js";

export const modes = {
  pk: "Multi-player PK", creator: "Creator Battle", duel: "1 vs 1",
  freedom: "Freedom", kpi: "KPI", stage: "Stage", order: "Sticker menu · Order",
  mvp: "Sticker menu · MVP", vote: "Voting"
};
export const clean = (s, length = 50) => String(s ?? "").trim().slice(0, length);
const key = s => clean(s).toLowerCase();
export const solo = mode => ["freedom", "kpi", "stage"].includes(mode);
export const versus = mode => ["creator", "duel"].includes(mode);
export const seats = c => solo(c.mode) ? 1 : c.mode === "duel" ? 2 : c.mode === "pk" ? c.size : c.cast.length;
const defaults = [
  ["CENTER", "pk"], ["ORDERCENTER", "order"], ["MVP", "mvp"], ["ORDERMVP", "order"],
  ["VOTE", "vote"], ["BATTLE", "creator"], ["KPI", "kpi"], ["STAGE", "stage"]
];

export function configuration(input) {
  const mode = input.mode;
  const name = clean(input.name, 28);
  const seconds = Number(input.seconds);
  const size = Number(input.size);
  const goals = String(input.goals).split(",").map(Number);
  if (!name || !Object.hasOwn(modes, mode)) throw Error("Choose a mode and enter a configuration name.");
  if (!Number.isInteger(size) || size < 3 || size > 8) throw Error("Choose 3 to 8 PK seats.");
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) throw Error("Set a duration from 1 to 86,400 seconds.");
  if (goals.length > 10 || goals.some((n,i) => !Number.isSafeInteger(n) || n <= (goals[i-1] || 0))) {
    throw Error("Use up to 10 increasing positive whole numbers for goals.");
  }
  if (!Array.isArray(input.cast) || input.cast.length > 12) throw Error("Each configuration holds up to 12 dancers.");
  const cast = input.cast.map((m,i) => ({
    id: /^[a-f0-9-]{36}$/.test(m.id) ? m.id : crypto.randomUUID(),
    image: /^[a-f0-9-]{36}\.png$/.test(m.image) ? m.image : "",
    name: clean(m.name, 32), handle: clean(m.handle, 32).replace(/^@/, ""),
    tiktokUserId: clean(m.tiktokUserId, 24), gift: clean(m.gift), icon: clean(m.icon, 12),
    side: ["A","B"].includes(m.side) ? m.side : i % 2 ? "B" : "A"
  }));
  if (cast.some(m => !m.name)) throw Error("Enter a name for each dancer.");
  for (const field of ["id","name","handle","tiktokUserId","gift"]) {
    const values = cast.map(m => key(m[field])).filter(Boolean);
    if (values.length !== new Set(values).size) throw Error("Each dancer needs a unique " + field + ".");
  }
  return {
    name, mode, size, seconds, goals, cast,
    unit: ["count","coins","both","chat"].includes(input.unit) ? input.unit : "coins",
    timed: input.timed !== false, showScore: input.showScore !== false, showGift: input.showGift !== false,
    showFans: Boolean(input.showFans), showRank: input.showRank !== false, onlyMapped: Boolean(input.onlyMapped),
    horizontal: Boolean(input.horizontal), teamA: clean(input.teamA, 24) || "Red", teamB: clean(input.teamB, 24) || "Blue"
  };
}

function slot(config) {
  return { config, order: config.cast.map(m => m.id), collection: crypto.randomUUID(), round: null, number: 0 };
}
export function createStudio(previous) {
  return {
    active: previous?.active ?? 0, collecting: false,
    slots: defaults.map(([name, mode], index) => slot(previous?.slots[index].config ??
      configuration({ name, mode, unit: mode === "vote" ? "both" : "coins", seconds: solo(mode) ? 120 : 180, size: 3, cast: [], goals: [3000,6000,9000] }))),
    history: previous?.history ?? [], widgets: createWidgets(previous?.widgets)
  };
}

export function lineup(s) {
  return s.order.map(id => s.config.cast.find(m => m.id === id)).filter(Boolean);
}

function matchParticipant(show, m) {
  const guests = show.participants.filter(p => p.role === "guest");
  return (m.tiktokUserId && guests.find(p => p.tiktokUserId === m.tiktokUserId)) ||
    (m.handle && guests.find(p => key(p.handle) === key(m.handle) && (!m.tiktokUserId || !p.tiktokUserId))) ||
    guests.find(p => key(p.name) === key(m.name) && !(m.handle && p.handle) && !(m.tiktokUserId && p.tiktokUserId));
}

function bindCast(show, config) {
  const bound = config.cast.map(m => matchParticipant(show,m)).filter(Boolean);
  if (new Set(bound).size !== bound.length) throw Error("Two cast members refer to the same guest. Check their IDs and handles.");
  for (const m of config.cast) {
    if (matchParticipant(show, m)) continue;
    show.participants.push({ id: crypto.randomUUID(), name: m.name, handle: m.handle,
      tiktokUserId: m.tiktokUserId, role: "guest", source: "studio" });
  }
}

export function running(r, now) {
  return r?.status === "running" && (!r.deadline || now < r.deadline);
}

// Only final gifts acquire collection membership. A replay keeps the original membership,
// including gifts received before collection. Manual corrections stay in the main ledger.
export function captureGift(show, event, existing, now = Date.now()) {
  const studio = show.studio;
  if (!studio || !event.scoreable) return;
  if (existing?.scoreable) {
    event.studio = existing.studio;
    if (existing.assignmentMethod === "studio") {
      event.assignmentMethod = "studio";
      event.participantId = existing.participantId;
    }
    return;
  }
  interact(studio.widgets, "gift", event, now);
  if (!studio.collecting) return;
  const s = studio.slots[studio.active], c = s.config;
  const mapped = c.cast.find(m => m.gift && key(m.gift) === key(event.gift.name));
  const fallback = solo(c.mode) && !c.onlyMapped && (!event.participantId || event.assignmentMethod === "active-dancer") && lineup(s)[0];
  const target = mapped || fallback;
  if (target && event.assignmentMethod !== "manual" && c.unit !== "chat") {
    const participant = matchParticipant(show, target);
    if (participant) {
      event.participantId = participant.id;
      event.assignmentMethod = "studio";
    }
  }
  if (c.unit === "chat" || (c.onlyMapped && !mapped)) return;
  event.studio = {
    collection: s.collection, round: running(s.round, now) ? s.round.id : null,
    points: c.unit === "count" ? event.gift.repeatCount : event.gift.totalValue || event.gift.repeatCount
  };
}

export function audience(show, type, data, now = Date.now()) {
  const studio = show.studio;
  const changed = interact(studio.widgets, type, data, now);
  const s = studio.slots[studio.active];
  if (type !== "chat" || !studio.collecting || !running(s.round, now) || !["both","chat"].includes(s.config.unit)) return changed;
  const voter = key(data.user?.userId || data.user?.uniqueId);
  const text = key(data.comment);
  const member = lineup(s).slice(0, seats(s.config)).find((m,i) => text === String(i+1) || text === key(m.name));
  if (!member || !voter || Object.hasOwn(s.round.votes, "v"+voter)) return changed;
  s.round.votes["v"+voter] = member.id;
  s.votes ??= {};
  s.votes[member.id] = (s.votes[member.id] || 0) + 1;
  return true;
}

export function standings(show, index, cumulative = false) {
  const s = show.studio.slots[index], c = s.config;
  if (!cumulative && s.round?.result) return s.round.result;
  const all = lineup(s);
  const rows = (cumulative ? all : all.slice(0, seats(c))).map((m,i) =>
    ({ id: m.id, position: i+1, name: m.name, gift: m.gift, icon: m.icon, image: m.image,
      side: c.mode === "duel" ? (i ? "B" : "A") : m.side, points: cumulative ? s.votes?.[m.id] || 0 : 0, count: 0 }));
  const participants = new Map(rows.map(row => [matchParticipant(show, all[row.position-1])?.id, row]));
  const fans = new Map();
  if (!cumulative) for (const id of Object.values(s.round?.votes || {})) {
    const row = rows.find(m => m.id === id);
    if (row) row.points++;
  }
  if (rows.length && (cumulative || s.round)) for (const event of show.gifts) {
    if (!event.scoreable || event.studio?.collection !== s.collection ||
      (!cumulative && event.studio.round !== s.round.id)) continue;
    const row = event.participantId && participants.get(event.participantId);
    if (!row) continue;
    row.points += event.studio.points;
    row.count += event.gift.repeatCount;
    const sender = event.sender || {};
    const id = sender.userId || sender.handle || sender.name;
    const fan = fans.get(id) || { name: sender.name || sender.handle || "Viewer", points: 0, count: 0, support: {} };
    fan.points += event.gift.totalValue;
    fan.count += event.gift.repeatCount;
    fan.support[row.id] = (fan.support[row.id] || 0) + event.gift.totalValue;
    fans.set(id, fan);
  }
  const byPoints = (a,b) => b.points - a.points;
  const sides = ["A","B"].map(side => ({ name: c["team"+side], side,
    points: rows.reduce((n,m) => n + (m.side === side ? m.points : 0), 0) }));
  return { rows, fanCoins: [...fans.values()].reduce((n,f) => n+f.points,0), ranking: [...rows].sort(byPoints), fans: [...fans.values()].sort(byPoints).slice(0,100), sides,
    total: rows.reduce((n,m) => n + m.points, 0) };
}

function finish(show, now) {
  const st = show.studio, s = st.slots[st.active], r = s.round;
  const result = standings(show, st.active);
  const competitors = versus(s.config.mode) ? result.sides : result.rows;
  const max = Math.max(...competitors.map(row => row.points));
  const winner = max ? competitors.filter(m => m.points === max).map(m => m.name).join(" · ") : "No points";
  st.history.unshift({ show: show.title, name: s.config.name, mode: s.config.mode, number: r.number,
    ended: now, winner, rows: result.ranking, fans: result.fans.slice(0,10), sides: result.sides });
  st.history.length = Math.min(st.history.length, 100);
  s.round = { status: "ended", result, number: r.number, remaining: 0, winner };
}

export function expire(show, now = Date.now()) {
  const st = show.studio, r = st.slots[st.active].round;
  if (r?.status !== "running" || !r.deadline || now < r.deadline) return false;
  finish(show, r.deadline);
  return true;
}

export function command(show, action, input = {}, now = Date.now()) {
  const st = show.studio;
  if (action === "widget") return widgetCommand(st.widgets, input, now);
  const s = st.slots[st.active], r = s.round;
  const locked = r && r.status !== "ended";
  const selected = Number.isInteger(input.index) && st.slots[input.index];
  if (["save","activate","rotate","promote","clear","restore"].includes(action) && locked) throw Error("End or reset the round first.");
  switch (action) {
    case "restore": {
      if (st.collecting || input.slots?.length !== 8) throw Error("Stop collection and select an eight-slot backup.");
      const configs = input.slots.map(configuration);
      st.slots = configs.map(slot);
      break;
    }
    case "save": {
      if (!selected) throw Error("Unknown configuration.");
      const c = configuration(input.config);
      if (selected === s && st.collecting) throw Error("Stop collection before editing the active configuration.");
      selected.config = c;
      selected.order = c.cast.map(m => m.id);
      selected.round = null;
      break;
    }
    case "activate":
      if (!selected) throw Error("Unknown configuration.");
      if (st.collecting) {
        if (!selected.order.length) throw Error("Stop collection or add dancers to the selected team first.");
        bindCast(show, selected.config);
      }
      st.active = input.index;
      break;
    case "collect":
      if (locked) throw Error("End or reset the round before stopping collection.");
      if (!st.collecting && !s.order.length) throw Error("Add dancers in Team settings first.");
      if (!st.collecting) bindCast(show, s.config);
      st.collecting = !st.collecting;
      break;
    case "clear":
      if (st.collecting) throw Error("Stop collection before clearing totals.");
      st.slots[st.active] = slot(s.config);
      break;
    case "rotate":
    case "promote": {
      const i = action === "rotate" ? seats(s.config) : s.order.indexOf(input.id);
      if (i < 0) throw Error("Unknown dancer.");
      if (action === "promote") s.order.unshift(...s.order.splice(i,1));
      else s.order.push(...s.order.splice(0,i));
      s.round = null;
      break;
    }
    case "start": {
      if (locked) throw Error("A round is already in progress.");
      if (!s.order.length || s.order.length < seats(s.config)) throw Error("Add enough dancers for this mode in Team settings.");
      if (s.config.mode === "creator" && new Set(s.config.cast.map(m => m.side)).size !== 2) throw Error("Assign dancers to both teams.");
      bindCast(show, s.config);
      st.collecting = true;
      s.round = { id: crypto.randomUUID(), number: ++s.number, votes: {}, status: "running",
        deadline: s.config.timed ? now + s.config.seconds*1000 : null };
      break;
    }
    case "pause":
      if (!running(r, now)) throw Error("No running round.");
      r.remaining = r.deadline ? r.deadline-now : null;
      r.deadline = null;
      r.status = "paused";
      break;
    case "resume":
      if (r?.status !== "paused") throw Error("No paused round.");
      r.deadline = r.remaining ? now+r.remaining : null;
      r.status = "running";
      break;
    case "end":
      if (!locked) throw Error("No active round.");
      finish(show, now);
      break;
    case "reset": s.round = null; break;
    default: throw Error("Unknown studio operation.");
  }
}

// Browser sources receive display data only. Leave the ledger, voter IDs and backups in the app.
export function displayData(show) {
  const st = show.studio;
  const slots = st.slots.map(({ config, round, number }, index) => {
    const { cast, ...style } = config;
    return { config: style, round: round && { status: round.status, deadline: round.deadline, remaining: round.remaining,
      winner: round.winner }, number, scores: standings(show,index), totals: standings(show,index,true) };
  });
  const widgets = {};
  for (const [id, widget] of Object.entries(st.widgets)) {
    const { people, ...view } = widget;
    if (id === "likers") view.ranking = Object.values(people).sort((a,b) => b.points-a.points).slice(0,widget.config.limit);
    if (id === "fans" || id === "check") view.entries = Object.keys(people).length;
    widgets[id] = view;
  }
  return { active: st.active, slots, widgets };
}
