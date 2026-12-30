// One schema drives the editor, persisted defaults and main-process validation.
export const tools = {
  scene: "Crew & gifts", banner: "Crew banner", badges: "Profile border", menu: "Gift menu",
  vote: "Voting tool", wheel: "Lucky game", fans: "Lucky fans", check: "Check-in",
  goals: "Interaction goals", fountain: "Interactive fountain", fireworks: "Gift fireworks",
  likers: "Top liker", counter: "Gift counter", teams: "Multi-team rank", timer: "Timer", label: "Label printer"
};
const field = (label, value, options) => ({ label, value, options });
const limit = field("Rows", 5, [1,20]);
const duration = field("Seconds", 180, [1,86400]);
const list = field("Gift names, separated by commas (blank for all)", "");
const effects = {
  intensity: field("Particles", 20, [4,80]), speed: field("Duration in seconds", 3, [1,8]),
  min: field("Minimum gift coins", 0, [0,1000000])
};
export const fields = {
  scene: { showBanner: field("Crew banner", true), showBadges: field("Profile borders", true),
    showMenu: field("Gift menu", true), showTime: field("RT timer", true) },
  banner: { name: field("Crew name", "YOUR CREW"), logo: field("Crew logo", "", "image") },
  badges: {},
  menu: { showCounts: field("Show counts", true), highlight: field("Highlight leading gift", true),
    scroll: field("Scroll long actions", true), opacity: field("Tile opacity %", 50, [0,100]) },
  vote: { title: field("Poll title", "Choose the next dance"), choices: field("Options, separated by commas", "Solo, Duo, Group"),
    method: field("Vote by", "Chat", ["Chat","Gift","Both"]), gifts: field("Gifts in option order", "Rose, Team Heart, Perfume"),
    once: field("One chat vote per viewer", true), duration },
  wheel: { choices: field("Wheel segments, separated by commas", "Freestyle, Duo, K-pop, Encore"), duration: field("Spin seconds", 4, [1,12]) },
  fans: { winners: field("Winners per draw", 1, [1,5]), source: field("Eligible fans", "Chat", ["Chat","Gift","Follow","Like","Join"]), keyword: field("Required comment or gift (optional)", "") },
  check: { source: field("Check in by", "Join", ["Join","Chat","Gift","Follow","Like"]), keyword: field("Required comment or gift (optional)", ""), limit },
  goals: { gifters: field("Unique gifters", 20, [0,1000000]), likes: field("Likes", 10000, [0,100000000]), follows: field("Follows", 20, [0,1000000]) },
  fountain: { likes: field("Likes", true), gifts: field("Gifts", true), ...effects },
  fireworks: { ...effects, names: field("Show supporter names", true), list },
  likers: { limit },
  counter: { list, limit, coins: field("Count coins instead of gifts", false), goal: field("Goal per gift (0 hides)", 0, [0,1000000]) },
  teams: { slots: field("Local configuration numbers, separated by commas", "1, 2, 3, 4"), limit, dancers: field("Show dancer rankings", true) },
  timer: { title: field("Timer label", "RT"), duration: { ...duration, value: 480 }, done: field("End text", "TIME UP"), up: field("Count up", false) },
  label: { source: field("Print labels for", "Gift", ["Gift","Chat","Follow","Join"]), min: field("Minimum gift coins", 1, [0,1000000]),
    template: field("Label text", "{name} · {gift} ×{count}"), paper: field("Paper", "White", ["White","Gold","Pink"]) }
};

export const frames = ["Silver","Evergreen","Holly","Star","Gold","Neon"];
const actions = [
  ["🎟️","Solo dance","TikTok"],["🧡","Check in","Team Heart"],["🍀","Fresh","Clover"],
  ["🐌","Kpop","Snail"],["🧪","Crush","Perfume"],["🌹","Cute","Rose"],["💐","Duo dance","Bouquet"],
  ["🚕","Speed dance","Sports Car"],["👩‍🚀","Group","Astronaut"],["💫","Aerobic","Shooting Star"],
  ["💞","Shy dance","Heart"],["📣","Special","Megaphone"],["🎓","Light rain","Graduation"]
];
function initialConfig(id) {
  const config = Object.fromEntries(Object.entries(fields[id]).map(([k,f]) => [k, f.value]));
  if (id === "menu") config.items = actions.map(([icon, label, gift],i) =>
    ({ icon, label, gift, image: "", count: i < 7 && i > 0 && i < 6, enabled: true }));
  if (id === "badges") config.items = ["MVP","XMAS QUEEN","XMAS KING","PK STAR"].map((title,i) =>
    ({ title, name: "", image: "", frame: frames[i], enabled: true, source: "Manual" }));
  return config;
}
const automatic = ["menu","fireworks","fountain","goals","counter","likers","fans","check","label"];
function fresh(id, config) {
  return { config, active: automatic.includes(id), values: {}, people: {}, recent: [], likes: 0, follows: 0, gifters: 0 };
}
export function createWidgets(previous) {
  return Object.fromEntries(Object.keys(tools).map(id => [id,fresh(id,previous?.[id].config || initialConfig(id))]));
}
export const split = s => String(s || "").split(",").map(t => t.trim()).filter(Boolean);
const text = (v, length = 160) => String(v ?? "").trim().slice(0, length);
const lower = v => text(v).toLowerCase();
const asset = v => /^[a-f0-9-]{36}\.png$/.test(v) ? v : "";
const sources = ["Manual","Round leader","Top supporter","Top liker"];
export { sources };
function validate(id, input) {
  const out = {};
  for (const [k, f] of Object.entries(fields[id])) {
    const value = input[k] ?? f.value;
    if (f.options === "image") out[k] = asset(value);
    else if (typeof f.value === "boolean") out[k] = Boolean(value);
    else if (typeof f.value === "number") {
      const n = Number(value);
      if (!Number.isInteger(n) || n < f.options[0] || n > f.options[1]) throw Error(f.label + " must be between " + f.options.join(" and ") + ".");
      out[k] = n;
    } else if (f.options && !f.options.includes(value)) throw Error("Select a valid " + f.label + ".");
    else out[k] = text(value);
  }
  if (out.choices !== undefined) {
    const choices = split(out.choices);
    if (choices.length < 2 || choices.length > 16 || new Set(choices.map(lower)).size !== choices.length) throw Error("Enter 2 to 16 different options.");
    const gifts = split(out.gifts);
    if (id === "vote" && out.method !== "Chat" && (gifts.length !== choices.length || new Set(gifts.map(lower)).size !== choices.length)) {
      throw Error("Enter one unique gift per option.");
    }
  }
  if (id === "teams" && (!split(out.slots).length || split(out.slots).some(x => !/^[1-8]$/.test(x)))) throw Error("Choose configuration numbers 1 to 8.");
  if (id === "badges" || id === "menu") {
    const count = id === "badges" ? 4 : 13;
    if (input.items?.length !== count) throw Error("Invalid overlay slots.");
    out.items = input.items.map(m => ({
      enabled: Boolean(m.enabled), image: asset(m.image),
      ...id === "badges" ? { title: text(m.title,24), name: text(m.name,32),
        frame: frames.includes(m.frame) ? m.frame : frames[0], source: sources.includes(m.source) ? m.source : "Manual" }
        : { label: text(m.label,36), gift: text(m.gift,50), icon: text(m.icon,12), count: Boolean(m.count) }
    }));
  }
  return out;
}
const pick = entries => Math.floor(Math.random()*entries.length);
export function widgetCommand(widgets, { id, op, config, index, delta }, now) {
  if (!Object.hasOwn(tools,id)) throw Error("Unknown widget.");
  const w = widgets[id], c = w.config;
  switch (op) {
    case "save": {
      const next = validate(id,config);
      const newPool = ["check","fans"].includes(id) && (next.source !== c.source || next.keyword !== c.keyword);
      if (newPool || (id === "counter" && next.coins !== c.coins) || (id === "vote" && (c.choices !== next.choices || c.gifts !== next.gifts)) ||
          (id === "timer" && c.duration !== next.duration) || id === "wheel") widgets[id] = fresh(id,next);
      else w.config = next;
      break;
    }
    case "reset": widgets[id] = fresh(id,c); widgets[id].active = false; break;
    case "start":
      if (id === "vote" || id === "timer") {
        if (w.deadline && w.deadline <= now) widgets[id] = fresh(id,c);
        const clock = widgets[id];
        clock.deadline = now + (clock.remaining || c.duration*1000);
        clock.remaining = null;
      }
      widgets[id].active = true;
      break;
    case "pause":
      if (w.deadline) w.remaining = Math.max(0, w.deadline-now);
      w.deadline = null;
      w.active = false;
      break;
    case "spin":
    case "quick": {
      const entries = id === "wheel" ? split(c.choices) : Object.values(w.people).map(p => p.name);
      if (!entries.length) throw Error("No eligible fans yet.");
      w.selected = pick(entries);
      w.winner = entries[w.selected];
      if (id === "fans") {
        const winners = entries.splice(w.selected,1);
        while (entries.length && winners.length < c.winners) winners.push(...entries.splice(pick(entries),1));
        w.winner = winners.join(" · ");
        w.recent.unshift({ name: w.winner, at: now });
        w.recent.length = Math.min(w.recent.length,10);
      }
      w.spin = now;
      w.quick = op === "quick";
      break;
    }
    case "adjust": {
      if (id !== "menu" || !c.items[index] || ![-1,1].includes(delta)) throw Error("Invalid adjustment.");
      const k = "g"+lower(c.items[index].gift);
      w.values[k] = Math.max(0,(w.values[k] || 0) + delta);
      break;
    }
    case "test":
      w.recent.unshift({ name: "Preview", gift: "Rose", icon: "🌹", count: 1, at: now });
      w.recent.length = Math.min(10,w.recent.length);
      break;
    default: throw Error("Unknown widget operation.");
  }
}

const types = { member: "Join", chat: "Chat", follow: "Follow", like: "Like", gift: "Gift" };
export function interact(widgets, type, data, now) {
  const user = data.sender || data.user || data;
  const name = text(user.name || user.nickname || user.uniqueId || user.handle || "Viewer", 48);
  const uid = "u"+text(user.userId || user.uniqueId || user.handle || name);
  const gift = text(data.gift?.name,50);
  const amount = Number(data.gift?.repeatCount) || 1;
  const coins = Number(data.gift?.totalValue) || 0;
  const likes = Math.max(1,Number(data.likeCount) || 1);
  const entry = { name, gift, count: amount, at: now };
  let changed = false;
  for (const [id,w] of Object.entries(widgets)) {
    if (!w.active || (w.deadline && now >= w.deadline)) continue;
    const c = w.config, people = w.people;
    if (c.list && !split(c.list).some(s => lower(s) === lower(gift))) continue;
    switch (id) {
      case "fans":
      case "check":
        if (types[type] !== c.source || (c.keyword && lower(c.keyword) !== lower(gift || data.comment)) || people[uid]) continue;
        people[uid] = { name };
        if (id === "check") w.recent.unshift(entry);
        break;
      case "goals":
        if (type === "like") w.likes += likes;
        else if (type === "follow" && !people["f"+uid]) { w.follows++; people["f"+uid] = true; }
        else if (type === "gift" && !people[uid]) { w.gifters++; people[uid] = true; }
        else continue;
        break;
      case "likers":
        if (type !== "like") continue;
        people[uid] ??= { name, points: 0 };
        people[uid].points += likes;
        break;
      case "menu":
      case "counter": {
        if (type !== "gift" || (id === "menu" && !c.items.some(m => m.enabled && lower(m.gift) === lower(gift)))) continue;
        const k = "g"+lower(gift);
        w.values[k] = (w.values[k] || 0) + (c.coins ? coins : amount);
        w.names ??= {};
        w.names[k] = gift;
        break;
      }
      case "vote": {
        let i = -1;
        if (type === "chat" && c.method !== "Gift" && !(c.once && people[uid])) {
          i = split(c.choices).findIndex((s,n) => [lower(s),String(n+1)].includes(lower(data.comment)));
        } else if (type === "gift" && c.method !== "Chat") i = split(c.gifts).findIndex(s => lower(s) === lower(gift));
        if (i < 0) continue;
        if (type === "chat") people[uid] = true;
        w.values[i] = (w.values[i] || 0) + amount;
        break;
      }
      case "fireworks":
      case "fountain":
        if (!(type === "gift" && coins >= c.min && c.gifts !== false) && !(type === "like" && c.likes)) continue;
        w.recent.unshift({ ...entry, icon: type === "like" ? "♥" : "🎁" });
        break;
      case "label":
        if (types[type] !== c.source || (type === "gift" && coins < c.min)) continue;
        w.recent.unshift({ ...entry, comment: text(data.comment,80) });
        break;
      default: continue;
    }
    w.recent.length = Math.min(20,w.recent.length);
    changed = true;
  }
  return changed;
}
