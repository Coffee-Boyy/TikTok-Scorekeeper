const studioDialog = byId("studio-dialog");
const studioContent = byId("studio-content");
const studioStatus = byId("studio-notice");
const studioPreview = byId("studio-preview");
const previewFrame = byId("studio-preview-frame");
const widgetLibrary = byId("widget-library");
const studioNames = {
  standard: "Standard", sticker: "Sticker Dance", teams: "Team Sticker Dance", duel: "Duel Dance",
  multi: "Multi PK", freedom: "Freedom", solo: "Solo Stage"
};
let studioTab = "format";
let studioShowId;
let widgetRoom;
let selectedWidget = "";
let widgetType = "ranking";
let studioBusy = false;
let sessions = [];
let selectedReport = "";
let reportDetail;
let reportFilter = "";
let reportMode = "";
let reportFrom = "";
let reportThrough = "";
let reportCreator = "";
let reportRound = "";
let reportDimension = "creators";
let aggregateDimension = "modes";
let reportMethod = "timing";
let showingPreview = false;
let selectedViewerGift = "";

const e = escapeHtml;
const num = value => Number(value || 0).toLocaleString(scorekeeperLanguage);
const options = (values, selected) => Object.entries(values).map(([key, title]) => `<option value="${e(key)}"${key === selected ? " selected" : ""}>${e(tr(title))}</option>`).join("");
const field = (name, title, value = "", type = "text", attrs = "") => `<label class="settings-stack">${e(tr(title))}<input type="${type}" name="${name}" value="${e(value)}" ${attrs}></label>`;
const pick = (name, title, values, selected) => `<label class="settings-stack">${e(tr(title))}<select name="${name}">${options(values, selected)}</select></label>`;
const flag = (name, title, checked) => `<label class="settings-check"><input type="checkbox" name="${name}" ${checked ? "checked" : ""}>${e(title)}</label>`;
const area = (name, title, value = "", placeholder = "") => `<label class="settings-stack">${e(title)}<textarea name="${name}" placeholder="${e(placeholder)}">${e(value)}</textarea></label>`;
const button = (action, title, style = "ghost") => `<button type="button" data-action="${action}" class="button ${style}">${e(tr(title))}</button>`;
const submit = title => `<button type="submit" class="button success">${e(tr(title))}</button>`;

function studioNotice(message, error = false) {
  studioStatus.textContent = message;
  studioStatus.classList.toggle("error", error);
}

async function studioAction(action, message = "", after = null) {
  if (studioBusy) return;
  studioBusy = true;
  studioNotice("");
  try {
    const result = await action();
    if (result?.show) render(result);
    if (after) await after(result);
    if (message) studioNotice(message);
  } catch (error) {
    studioNotice(error.message || String(error), true);
  } finally {
    studioBusy = false;
  }
}

function fields(form) {
  const values = Object.fromEntries(new FormData(form));
  for (const input of form.querySelectorAll('input[type="checkbox"][name]')) if (input.name !== "member") values[input.name] = input.checked;
  return values;
}

function setStudioTab(tab) {
  studioTab = tab;
  studioNotice("");
  for (const item of byId("studio-tabs").querySelectorAll("[data-tab]")) {
    const selected = item.dataset.tab === tab;
    item.setAttribute("aria-selected", String(selected));
    item.tabIndex = selected ? 0 : -1;
  }
  byId("studio-workspace").setAttribute("aria-labelledby", "studio-tab-" + tab);
  drawStudio();
  if (tab === "reports" || tab === "sharing") void studioAction(() => window.scorekeeper.sessions(), "", result => {
    sessions = result;
    if (studioDialog.open && studioTab === tab) drawStudio();
  });
}

function drawStudio() {
  widgetLibrary.hidden = studioTab !== "widgets";
  if (widgetLibrary.hidden) updateStudioPreview();
  const view = { format: drawFormat, widgets: drawWidgets, reports: drawReports, sharing: drawSharing, language: drawLanguage };
  view[studioTab]();
}

function drawFormat() {
  const config = state.format || { mode: "standard", members: [], teams: [], stages: [] };
  const original = config.members || [];
  const guests = state.show.participants.filter(item => item.role === "guest");
  const selectedIndex = guest => original.findIndex(item => item.tiktokUserId && item.tiktokUserId === guest.tiktokUserId ||
    item.handle && item.handle.toLowerCase() === guest.handle?.toLowerCase() || !item.handle && item.name === guest.name);
  const lineup = guests.map(guest => {
    const index = selectedIndex(guest);
    return `<div class="studio-member" data-guest="${e(guest.id)}">
      <label class="settings-check"><input type="checkbox" name="member" value="${e(guest.id)}" ${index >= 0 || !original.length ? "checked" : ""}>${e(guest.name)}</label>
      <input name="sticker" placeholder="Sticker / dance" aria-label="Dance label for ${e(guest.name)}" value="${e(config.stickers?.[index])}" maxlength="32">
      <input name="keyword" placeholder="Vote keyword" aria-label="Vote keyword for ${e(guest.name)}" value="${e(config.keywords?.[index])}" maxlength="48">
      <input name="team" type="number" min="1" max="4" placeholder="Team #" aria-label="Team for ${e(guest.name)}" value="${index >= 0 && config.teamByMember?.[index] != null ? config.teamByMember[index] + 1 : ""}">
      <input name="order" type="number" min="1" placeholder="Order" aria-label="Stage order for ${e(guest.name)}" value="${index < 0 ? "" : index + 1}">
    </div>`;
  }).join("") || '<p class="settings-help">Discover guests or add them in Room presets.</p>';
  const presets = state.roomPresets;
  studioContent.innerHTML = `${presets?.saved.length ? `<form class="studio-form studio-preset-actions" data-form="format-preset">
    <div class="studio-actions">${pick("formatPreset", "Room preset",
      { "": "Automatic lineup", ...Object.fromEntries(presets.saved.map(item => [item.id, item.name])) }, presets.activeId || "")}
      ${submit("Apply preset")}</div></form>` : ""}<form class="studio-form" data-form="format">
    <div class="studio-grid">${pick("mode", "Show format", studioNames, config.mode)}
    ${field("positions", "Multi PK positions", config.positions || 3, "number", 'min="3" max="5"')}
    ${field("teams", "Team names", config.teams.join(", "), "text", 'placeholder="Blue, Pink"')}
    ${field("stages", "Stage targets", config.stages.join(", "), "text", 'placeholder="100, 250, 500"')}
    ${pick("freedomTargetMode", "Freedom target", { fixed: "Fixed points", chase: "Overtake a session rank" }, config.freedomTargetMode || "fixed")}
    ${field("chaseRank", "Rank to overtake", config.chaseRank ?? 1, "number", 'min="1" max="100"')}
    ${flag("autoEndOnTarget", "End the round at the target", config.autoEndOnTarget)}
    ${flag("holdAtZero", "Keep scoring when the timer hits zero", config.holdAtZero)}
    ${field("roundSeconds", "Default round seconds (0 = use app default)", config.roundSeconds ?? 0, "number", 'min="0" max="7200"')}</div>
    <h3>Round lineup</h3><div class="studio-list">${lineup}</div>
    <div class="studio-grid">
    ${pick("tie", "Duel tie rule", { draw: "Draw", left: "Defender wins", right: "Challenger wins" }, config.tie)}
    ${pick("settlement", "Duel settlement", { own: "Each side keeps points", split: "Split points", left: "Defender gets all" }, config.settlement)}
    ${field("overtimeSeconds", "Overtime / Fever seconds", config.overtimeSeconds || 0, "number", 'min="0" max="7200"')}
    ${field("revivalSeconds", "Revival seconds", config.revivalSeconds || 0, "number", 'min="0" max="7200"')}
    ${field("revivalStreak", "Defender wins needed for revival", config.revivalStreak ?? 0, "number", 'min="0" max="100"')}
    ${area("defenderGifts", "Defender gifts", config.defenderGifts?.join("\n"), "Gift names, one per line")}
    ${area("challengerGifts", "Challenger gifts", config.challengerGifts?.join("\n"), "Gift names, one per line")}
    ${field("commentVotes", "Points per matching comment", config.commentVotes || 0, "number", 'min="0"')}
    ${field("commentCooldown", "Comment cooldown (seconds)", config.commentCooldown ?? 5, "number", 'min="0"')}
    ${field("likeVotes", "Likes per point", config.likeVotes || 0, "number", 'min="0"')}
    ${flag("voteBubbles", "Show on-air vote callouts", config.voteBubbles)}
    ${field("voteBubbleSeconds", "Vote callout seconds", config.voteBubbleSeconds ?? 3, "number", 'min="1" max="12"')}
    ${field("decayPoints", "Points lost per idle interval", config.decayPoints || 0, "number", 'min="0"')}
    ${field("decaySeconds", "Idle interval (seconds)", config.decaySeconds || 0, "number", 'min="0"')}</div>
    <div class="studio-grid">${flag("bindGifts", "Bind viewers when they send a routed gift", config.bindGifts)}
    ${flag("rotate", "Rotate performers after each round", config.rotate)}
    ${flag("stickerDisplayOnly", "Show stickers without vote totals", config.stickerDisplayOnly)}
    ${flag("hideScores", "Hide scores in the broadcast until the round ends", config.hideScores)}</div>
    <div class="studio-actions">${submit("Save format")}</div>
  </form>
  ${state.recentRooms?.length ? `<details class="studio-recents"><summary>Recent rooms</summary>${state.recentRooms.map(room => `
    <div class="studio-actions"><button type="button" class="viewer-bind" data-use-room="${e(room)}">@${e(room)}</button>
      <button type="button" class="button ghost" data-hide-room="${e(room)}">Hide from recents</button></div>`).join("")}</details>` : ""}`;
  showFormatFields(config.mode);
}

function showFormatFields(mode) {
  const visibility = {
    positions: ["multi"], teams: ["teams"], stages: ["freedom", "solo"],
    tie: ["duel"], settlement: ["duel"], overtimeSeconds: ["duel", "multi", "teams", "solo"],
    revivalSeconds: ["duel"], revivalStreak: ["duel"], defenderGifts: ["duel"], challengerGifts: ["duel"],
    freedomTargetMode: ["freedom"], chaseRank: ["freedom"], autoEndOnTarget: ["freedom", "solo"], holdAtZero: ["freedom", "solo"],
    rotate: ["duel", "multi", "freedom", "solo"],
    decayPoints: ["sticker", "teams"], decaySeconds: ["sticker", "teams"], stickerDisplayOnly: ["sticker"],
    hideScores: ["sticker", "teams", "duel", "multi", "freedom", "solo"]
  };
  for (const [name, modes] of Object.entries(visibility)) {
    const element = studioContent.querySelector('[name="' + name + '"]');
    if (element) {
      const chase = studioContent.querySelector('[name="freedomTargetMode"]')?.value === "chase";
      element.disabled = !modes.includes(mode) || name === "chaseRank" && !chase || name === "stages" && mode === "freedom" && chase;
      element.closest("label").hidden = element.disabled;
    }
  }
  for (const row of studioContent.querySelectorAll(".studio-member")) {
    row.querySelector('[name="team"]').hidden = mode !== "teams";
    row.querySelector('[name="sticker"]').hidden = !["sticker", "teams"].includes(mode);
  }
}

function widgetFields(type, widget) {
  const settings = [];
  if (["poll", "counter", "checkin", "raffle", "wheel"].includes(type)) {
    const meanings = { poll: "Vote options, one per line", counter: "Gift names, one per line. Use Gift | Target to set individual targets.", checkin: "Eligible gift names (optional)", raffle: "Manual entrants, one per line", wheel: "Options, one per line. Add |weight for weighted draws." };
    const names = widget.options?.map((name, index) =>
      type === "counter" && widget.counterTargets?.[index] ? name + " | " + widget.counterTargets[index] : name);
    settings.push(area("options", meanings[type], names?.join("\n")));
  }
  if (type === "ranking") {
    settings.push(pick("metric", "Rank by", { creators: "Guest ranking", viewers: "Top gifters", "round-viewers": "Round gifters", likes: "Likes", checkins: "Check-in points", streaks: "Check-in streaks", combined: "Cross-room creators", "combined-viewers": "Cross-room gifters", teams: "Room totals" }, widget.metric || "creators"));
    settings.push(field("startRank", "First rank", widget.startRank || 1, "number", 'min="1"'), field("limit", "Rows", widget.limit || 10, "number", 'min="1" max="100"'),
      field("cutoff", "Elimination threshold (0 = off)", widget.cutoff || 0, "number", 'min="0"'));
  }
  if (["timer", "poll", "counter"].includes(type)) settings.push(field("duration", "Duration (seconds)", widget.duration ?? (type === "timer" ? 300 : 0), "number", 'min="0" max="604800"'));
  if (type === "timer") {
    settings.push(pick("timerMode", "Timer type", { countdown: "Countdown", marathon: "Marathon", stopwatch: "Stopwatch", clock: "Clock" }, widget.timerMode || "countdown"),
      field("extension", "Seconds added per coin", widget.extension || 0, "number", 'min="0"'),
      field("likeExtension", "Seconds added per like", widget.likeExtension || 0, "number", 'min="0"'),
      field("followExtension", "Seconds added per follow", widget.followExtension || 0, "number", 'min="0"'));
  }
  if (type === "goal") settings.push(pick("metric", "Count", { senders: "Gift senders", likes: "Likes", follows: "New followers" }, widget.metric || "senders"));
  if (["goal", "counter"].includes(type)) {
    settings.push(field("target", "Target", widget.target || 10, "number", 'min="1"'),
      pick("action", "When target is reached", type === "goal" ? { continue: "Keep counting", stop: "Stop" }
        : { continue: "Keep counting", stop: "Stop", reset: "Reset", increase: "Increase target", double: "Double target", hide: "Hide gift" }, widget.action || "continue"));
  }
  if (type === "poll") settings.push(flag("repeat", "Allow repeat votes", widget.repeat), flag("sort", "Sort by result", widget.sort));
  if (type === "checkin") settings.push(pick("metric", "Rank by", { streaks: "Consecutive days", checkins: "Check-in points" }, widget.metric || "streaks"));
  if (type === "checkin" || type === "ranking") {
    const periods = Object.fromEntries((widget.periods || []).map(at => [at, "Ended " + new Date(Number(at)).toLocaleString()]));
    if (Object.keys(periods).length) settings.push(pick("period", "Check-in period", { "": "Current period", ...periods }, widget.period || ""));
  }
  if (type === "raffle") {
    settings.push(pick("source", "Entries", { manual: "Manual list", gifters: "Gifters", checkins: "Check-in streaks" }, widget.source || "manual"),
      field("minimum", "Minimum coins / days", widget.minimum || 1, "number", 'min="1"'),
      field("winners", "Winners per draw", widget.winners || 1, "number", 'min="1" max="100"'),
      flag("repeat", "Allow previous winners", widget.repeat), area("blocked", "Blocked entries, one per line", widget.blocked),
      area("priority", "Priority entries, one per line", widget.priority));
  }
  if (type === "profile") settings.push(field("subtitle", "Caption", widget.subtitle), field("avatar", "Initials", widget.avatar, "text", 'maxlength="2"'),
    '<label class="settings-stack">Avatar image<input name="avatarFile" type="file" accept="image/png,image/jpeg,image/webp"></label>',
    '<label class="settings-stack">Transparent frame image<input name="frameFile" type="file" accept="image/png,image/webp"></label>');
  return settings.join("") + widgetDisplayFields(type, widget);
}

function triggerFields(prefix, selected, types) {
  return types.map(([value, name]) => flag(prefix + "_" + value, name, selected.includes(value))).join("");
}

function widgetDisplayFields(type, widget) {
  const bounds = (name, title, fallback, min, max) => field(name, title, widget[name] ?? fallback, "number", 'min="' + min + '" max="' + max + '"');
  const choose = (name, title, labels, fallback) => pick(name, title, labels, widget[name] || fallback);
  const check = (name, title) => flag(name, title, widget[name]);
  if (type === "ranking") return [
    bounds("rankColumns", "Maximum columns", widget.compact ? 2 : 1, 1, 4),
    bounds("rankRowsPerColumn", "Rows per column (0 = auto)", 0, 0, 25),
    choose("rankLayout", "Fill columns", { vertical: "Top to bottom", horizontal: "Left to right" }, widget.compact ? "horizontal" : "vertical"),
    choose("rankAvatar", "Avatar size", { none: "None", small: "Small", large: "Large" }, "none"),
    choose("cutoffType", "Eliminate by", { place: "Rank", score: "Score" }, "place"),
    check("hideRankNames", "Hide display names"), check("hideRankValues", "Hide scores")
  ].join("");
  if (type === "poll") return choose("pollDisplay", "Show results as", { both: "Votes and percentages", count: "Votes", percent: "Percentages" }, "both");
  if (type === "counter") return choose("counterDisplay", "Progress display", { both: "Bar and count", count: "Count only", bar: "Bar only" }, "both") +
    check("hideGiftName", "Hide gift names") + check("showGiftValue", "Show coin totals") + check("showContributors", "Show contributors");
  if (type === "timer") return bounds("warningSeconds", "Warning seconds (0 = off)", 10, 0, 86400) +
    field("finishText", "End message", widget.finishText ?? "Time’s up", "text", 'maxlength="80"') +
    check("finishSound", "Play a sound at zero") + bounds("finishVolume", "Finish volume (%)", 60, 0, 100);
  if (type === "goal") return [
    choose("goalMode", "Goal layout", { single: "Single goal", board: "Multiple goals" }, "single"),
    choose("goalLayout", "Arrange goals", { stacked: "Stack", horizontal: "Side by side" }, "stacked"),
    bounds("opacity", "Opacity (%)", 100, 20, 100),
    ...[["Senders", "Gift senders", 20], ["Likes", "Likes", 10000], ["Follows", "New followers", 20]].flatMap(([key, name, target]) => [
      bounds("goal" + key, name + " target (0 = off)", target, 0, 1000000000),
      field("goal" + key + "Label", name + " label", widget["goal" + key + "Label"], "text", 'maxlength="80"')
    ])
  ].join("");
  if (type === "checkin") return triggerFields("checkin", widget.checkinTriggers || (widget.trigger && widget.trigger !== "any" ? [widget.trigger] : ["chat", "gift", "share"]),
    [["chat", "Check in on comments"], ["gift", "Check in on gifts"], ["share", "Check in on shares"]]) +
    choose("checkinStyle", "Calendar card", { daily: "Day", weekly: "Week" }, "daily") +
    bounds("checkinDisplaySeconds", "Show check-in card for (seconds)", 3, 1, 30) +
    check("checkinSound", "Play a check-in sound") + bounds("checkinVolume", "Check-in volume (%)", 50, 0, 100);
  if (type === "profile") return [
    choose("profileLayout", "Layout", { horizontal: "Name beside avatar", vertical: "Name beneath avatar" }, "horizontal"),
    choose("profileFrame", "Frame", { halo: "Halo", prism: "Prism", laurel: "Laurel" }, "halo"),
    check("clearFrame", "Remove uploaded frame"), check("clearPicture", "Remove uploaded avatar")
  ].join("");
  if (type === "wheel") return choose("wheelPointer", "Pointer", { top: "Top", right: "Right", bottom: "Bottom", left: "Left" }, "top") +
    choose("wheelSkin", "Wheel design", { aurora: "Aurora", solar: "Solar", velvet: "Velvet" }, "aurora");
  if (type === "raffle") return choose("raffleSkin", "Draw scene", { chest: "Treasure chest", cards: "Cards", tickets: "Tickets" }, "chest");
  if (type === "effects") return [
    choose("effectSource", "React to", { both: "Likes and gifts", gift: "Gifts", like: "Likes" }, "both"),
    choose("effectPalette", "Color palette", { neon: "Neon", pastel: "Pastel", accent: "Match accent" }, "neon"),
    choose("effectStyle", "Particle motion", { burst: "Burst", fountain: "Fountain" }, "burst"),
    bounds("effectHeight", "Particle height (%)", 100, 30, 200)
  ].join("");
  if (type === "board") return [
    area("boardTiles", "Gift tiles", Array.isArray(widget.boardTiles)
      ? widget.boardTiles.map(tile => [tile.gift, tile.label, tile.page, tile.icon].join(" | ")).join("\n") : widget.boardTiles,
    "Gift name | On-air label | Page | Optional icon | Optional @performer"),
    bounds("boardColumns", "Columns", 4, 2, 8), bounds("boardRows", "Rows per page", 3, 1, 6),
    choose("boardMetric", "Show", { gifts: "Gift count", coins: "Coin value", "round-points": "Current round coins" }, "gifts"),
    bounds("boardCycle", "Advance page after (seconds, 0 = manual)", 0, 0, 3600),
    bounds("duration", "Duration (seconds, 0 = unlimited)", 0, 0, 604800)
  ].join("");
  if (type === "printer") return [
    triggerFields("printer", widget.printerEvents || ["gift", "follow"], [["gift", "Print gifts"], ["follow", "Print follows"], ["chat", "Print chat"]]),
    choose("printerStyle", "Paper", { mono: "Monochrome", color: "Color" }, "mono"),
    bounds("printerHeight", "Height (% of source)", 70, 25, 100), bounds("printerTape", "Labels on paper", 8, 2, 25),
    bounds("printerMinCoins", "Minimum gift coins", 0, 0, 1000000)
  ].join("");
  return "";
}

function updateWidgetLibrary() {
  const counts = new Map();
  for (const widget of state.widgets) counts.set(widget.type, (counts.get(widget.type) || 0) + 1);
  widgetLibrary.innerHTML = Object.entries(state.widgetTypes).map(([type, name]) => {
    const count = counts.get(type);
    return `<button type="button" class="widget-library-item" data-widget-type="${e(type)}" aria-pressed="${type === widgetType}">
      <span>${e(tr(name))}</span>${count ? `<small aria-label="${num(count)} saved">${num(count)}</small>` : ""}</button>`;
  }).join("");
}

function drawWidgets() {
  const title = state.widgetTypes[widgetType];
  updateWidgetLibrary();
  if (!state.show.hostUsername) {
    studioContent.innerHTML = `<h3>${e(tr(title))}</h3><p class="settings-help">Connect to a room to create and save widgets for it.</p>`;
    updateStudioPreview();
    return;
  }
  const saved = state.widgets.filter(item => item.type === widgetType);
  const widget = saved.find(item => item.id === selectedWidget);
  selectedWidget = widget?.id || "";
  const type = widgetType;
  const adjustment = type === "goal" && widget?.goalMode === "board"
    ? pick("adjustMetric", "Adjust goal", Object.fromEntries(widget.rows.map(row => [row.metric, row.name])), widget.rows[0]?.metric) : "";
  studioContent.innerHTML = `<section class="studio-section">
    <h3 class="widget-editor-title">${e(tr(title))}</h3>
    ${saved.length ? `<div class="studio-actions widget-picker">${pick("widgetChoice", "Saved in this room", { "": "New widget", ...Object.fromEntries(saved.map(item => [item.id, item.title])) }, selectedWidget)}
    ${widget ? button("copy-widget", "Copy OBS link") : ""}</div>` : ""}
    <div id="widget-live"></div>
    ${widget ? `<div class="studio-actions widget-controls">${["profile", "raffle", "wheel"].includes(type) ? "" : button("start", "Start", "success") + button("pause", "Pause")}${type === "profile" ? "" : button("reset", "Reset")}
      ${["raffle", "wheel"].includes(type) ? button("draw", type === "wheel" ? "Spin" : "Draw") : ""}
      ${type === "wheel" ? button("draw-fast", "Quick spin") : ""}
      ${type === "board" ? button("board-previous", "Previous page") + button("board-next", "Next page") : ""}
      ${type === "printer" ? button("print-next", "Print next label") + button("print-continuous", "Toggle continuous") + button("printer-clear", "Clear paper") : ""}
      ${["timer", "goal", "counter"].includes(type) ? adjustment + field("adjustment", "Adjust by", 0, "number") + button("adjust", "Adjust") : ""}
      ${["ranking", "checkin", "raffle", "wheel", "poll", "goal", "counter"].includes(type) ? button("export-widget", "Export results") : ""}
      ${button("remove-widget", "Remove widget")}</div>` : ""}
    <form class="studio-form" data-form="widget">
      <div class="studio-grid">${field("title", "Widget title", widget?.title || title, "text", 'maxlength="80" required')}
       ${field("theme", "Accent", widget?.theme || "#25f4ee", "color")}${widgetFields(type, widget || {})}</div>
      <div class="studio-actions">${submit(widget ? "Save widget" : "Create widget")}</div>
    </form>
    ${widget?.history?.length ? `<div><h3>Draw history</h3><ul>${widget.history.slice(-30).reverse().map(row => `<li>${e(new Date(row.at).toLocaleString())} · ${e(row.result.join(", "))}</li>`).join("")}</ul></div>` : ""}
  </section>`;
  showWidgetFields();
  updateStudioPreview(widget);
  updateWidgetLive();
}

function updateStudioPreview(widget) {
  studioPreview.hidden = !widget;
  if (!widget) {
    previewFrame.removeAttribute("src");
    return;
  }
  const url = new URL("/widget", state.overlayUrl);
  url.search = new URLSearchParams({ id: widget.id, room: state.show.hostUsername, preview: "1" });
  if (previewFrame.getAttribute("src") !== url.href) previewFrame.src = url.href;
}

function showWidgetFields() {
  const form = studioContent.querySelector('[data-form="widget"]');
  if (!form) return;
  const board = form.elements.goalMode?.value === "board";
  const timerMode = form.elements.timerMode?.value;
  const show = (names, visible) => {
    for (const name of names) {
      const input = form.elements[name];
      if (input) {
        input.closest("label").hidden = !visible;
        input.disabled = !visible;
      }
    }
  };
  if (form.elements.goalMode) {
    show(["metric", "target"], !board);
    show(["goalLayout", "goalSenders", "goalSendersLabel", "goalLikes", "goalLikesLabel", "goalFollows", "goalFollowsLabel"], board);
  }
  if (timerMode) {
    show(["duration", "warningSeconds", "finishText", "finishSound", "finishVolume"], ["marathon", "countdown"].includes(timerMode));
    show(["extension", "likeExtension", "followExtension"], timerMode === "marathon");
  }
}

function updateWidgetLive() {
  const target = byId("widget-live");
  const widget = state.widgets?.find(item => item.id === selectedWidget);
  if (!target || !widget) return;
  const now = Date.now();
  let status = widget.running && (!widget.deadline || widget.deadline > now) ? "Running" : "Stopped";
  if (widget.type === "timer") {
    const ms = widget.timerMode === "stopwatch" ? widget.elapsed + (widget.running ? now - widget.startedAt : 0) :
      widget.running && widget.deadline ? Math.max(0, widget.deadline - now) : widget.remaining ?? (widget.deadline && !widget.endedAt ? 0 : widget.duration * 1000);
    status += " · " + (widget.timerMode === "clock" ? new Date(now).toLocaleTimeString() : Math.ceil(ms / 1000) + " s");
  }
  if (widget.board) status += " · Page " + widget.board.page + " / " + widget.board.pages;
  if (widget.printer) status += " · " + num(widget.printer.queued) + " queued · " + (widget.printer.continuous ? "Continuous" : "Manual");
  const rows = widget.rows.slice(0, 5);
  const summary = widget.result.length ? widget.result.join(", ") : rows.map(row => row.name + " " + num(row.points) + (row.target ? " / " + num(row.target) : "")).join(" · ");
  target.textContent = status + (summary ? " · " + summary : "");
  target.className = "studio-tool-state";
}

function matchesReport(item) {
  const date = item.startedAt?.slice(0, 10);
  return (!reportFilter || item.host === reportFilter) && (!reportMode || item.modes?.some(mode => mode.id === reportMode || mode.name === reportMode)) &&
    (!reportFrom || date >= reportFrom) && (!reportThrough || date <= reportThrough);
}

function metric(title, value) {
  return `<div class="studio-metric"><span>${e(title)}</span><strong>${e(num(value))}</strong></div>`;
}

function drawReports() {
  const matching = sessions.filter(matchesReport);
  const included = matching.filter(item => !item.excluded);
  const roomList = Object.fromEntries(sessions.map(item => [item.host, "@" + item.host]));
  const totals = included.reduce((sum, item) => ({ points: sum.points + item.total, gifts: sum.gifts + item.count, coins: sum.coins + item.coins }), { points: 0, gifts: 0, coins: 0 });
  const timeline = new Map();
  for (const item of included) {
    const day = item.startedAt.slice(0, 10);
    timeline.set(day, (timeline.get(day) || 0) + item.total);
  }
  let cumulative = 0;
  const runningTotal = [...timeline].sort().map(([day, points]) => ({ day, points, cumulative: cumulative += points }));
  const aggregate = new Map();
  for (const item of included) for (const row of item[aggregateDimension] || []) {
    aggregate.set(row.name, (aggregate.get(row.name) || 0) + row.points);
  }
  studioContent.innerHTML = `<div class="studio-section">
    <div class="studio-grid studio-form">${pick("reportRoom", "Room", { "": "All rooms", ...roomList }, reportFilter)}
      ${pick("reportMode", "Show format", { "": "All formats", ...studioNames }, reportMode)}
      ${field("reportFrom", "From (UTC)", reportFrom, "date")}${field("reportThrough", "Through (UTC)", reportThrough, "date")}</div>
    <div class="studio-metrics">${metric("Sessions", included.length)}${metric("Gift events", totals.gifts)}${metric("Points", totals.points)}${metric("Gift coins", totals.coins)}</div>
    <div class="studio-actions">${button("import-report", "Import session")}${button("refresh-reports", "Refresh")}</div>
    ${timeline.size ? `<div><h3>Daily points (UTC)</h3><div class="studio-list"><table class="studio-table"><thead><tr><th>Date</th><th>Daily</th><th>Points</th><th>Cumulative</th></tr></thead><tbody>${runningTotal.map(row =>
      `<tr><td>${e(row.day)}</td><td><div class="studio-bar" data-amount="${row.points}"></div></td><td>${num(row.points)}</td><td>${num(row.cumulative)}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
    ${aggregate.size ? `<div class="studio-actions studio-form">${pick("aggregateDimension", "Across filtered sessions", { modes: "Modes", creators: "Creators", viewers: "Top gifters", gifts: "Gift types" }, aggregateDimension)}</div>
      <div class="studio-list"><table class="studio-table"><tbody>${[...aggregate].sort((a,b) => b[1] - a[1]).map(([name, points]) =>
        `<tr><td>${e(studioNames[name] || name)}</td><td>${num(points)}</td></tr>`).join("")}</tbody></table></div>` : ""}
    <div class="studio-list studio-history"><table class="studio-table"><thead><tr><th>Session</th><th>Formats</th><th>Started</th><th>Gift events</th><th>Coins</th></tr></thead><tbody>
      ${matching.map(item => `<tr><td><button type="button" class="viewer-bind" data-report="${e(item.id)}">${e(item.title)}${item.duplicate ? " · Duplicate" : ""}${item.excluded ? " · Excluded" : ""}</button><br><small>${e(item.device)}</small></td>
        <td>${e((item.modes || []).map(mode => studioNames[mode.id || mode.name] || mode.name).join(", "))}</td><td>${e(new Date(item.startedAt).toLocaleString())}</td><td>${num(item.count)}</td><td>${num(item.coins)}</td></tr>`).join("") ||
        '<tr><td colspan="5" class="settings-help">No matching sessions.</td></tr>'}</tbody></table></div>
    <div id="report-detail"></div>
  </div>`;
  const max = Math.max(1, ...timeline.values());
  for (const bar of studioContent.querySelectorAll("[data-amount]")) bar.style.width = 100 * Number(bar.dataset.amount) / max + "%";
  drawReportDetail();
}

function drawReportDetail() {
  const element = byId("report-detail");
  const data = reportDetail && (sessions.find(item => item.id === selectedReport) && matchesReport(sessions.find(item => item.id === selectedReport))) ? reportDetail : null;
  if (!element || !data) return;
  const detailRows = data.details.filter(row => (!reportCreator || row[9] === reportCreator) && (!reportRound || row[10] === reportRound));
  const summaryRows = (reportDimension !== "viewers" ? data[reportDimension] : reportRound ?
    (reportCreator ? data.roundCreatorViewers?.[reportRound]?.[reportCreator] : data.roundViewers?.[reportRound])
    : reportCreator ? data.creatorViewers?.[reportCreator] : data.viewers) || [];
  element.innerHTML = `<div class="studio-section">
    <h3>${e(data.title)}</h3>
    <div class="studio-metrics">${metric("Unassigned", data.unassigned)}${metric(showingPreview ? "Preview allocation" : "Adjusted", data.adjusted)}</div>
    <div class="studio-actions studio-form">
      ${pick("reportDimension", "Breakdown", { creators: "Creators", viewers: "Top gifters", gifts: "Gift types", rounds: "Rounds", modes: "Modes" }, reportDimension)}
      ${pick("reportCreator", "Gift detail for", { "": "Everyone", ...Object.fromEntries(data.creators.map(item => [item.id, item.name])) }, reportCreator)}
      ${pick("reportRound", "Gift detail by round", { "": "All rounds", ...Object.fromEntries(data.rounds.map(item => [item.id, item.name])) }, reportRound)}
      ${button("workbook", "Export Excel")}${button("export-bundle", "Export session")}${button(data.excluded ? "include" : "exclude", data.excluded ? "Include session" : "Exclude session")}
    </div>
    <div class="studio-list"><table class="studio-table"><thead><tr><th>Name</th><th>Events</th><th>Points</th></tr></thead><tbody>
      ${summaryRows.map(item => `<tr><td>${e(item.name)}</td><td>${num(item.events)}</td><td>${num(item.points)}</td></tr>`).join("")}</tbody></table></div>
    <div class="studio-actions studio-form">
      ${pick("reportMethod", "Reconciliation", { timing: "Nearby gift from same viewer", relationship: "Viewer's main creator", combined: "Timing, then relationship", equal: "Split equally", proportional: "Split by earned points" }, reportMethod)}
      ${button("preview-report", "Preview")}${showingPreview ? button("apply-report", "Apply adjustments", "success") : ""}${button("clear-report", "Clear adjustments")}
    </div>
    ${data.adjustments.length ? `<div class="studio-list"><table class="studio-table"><thead><tr><th>Guest</th><th>Method</th><th>Points</th></tr></thead><tbody>${data.adjustments.slice(0, 300).map(item => `<tr><td>${e(item.guest)}</td><td>${e(item.method)}</td><td>${num(item.points)}</td></tr>`).join("")}</tbody></table></div>` : ""}
    <div class="studio-list"><table class="studio-table"><thead><tr><th>Time UTC</th><th>Viewer</th><th>Gift</th><th>Guest</th><th>Round</th><th>Points</th></tr></thead><tbody>
      ${detailRows.slice(0, 300).map(row => `<tr><td>${e(row[0])}</td><td>${e(row[1])}</td><td>${e(row[2])}</td><td>${e(row[4])}</td><td>${e(row[5])}</td><td>${num(row[3])}</td></tr>`).join("")}</tbody></table></div>
    ${detailRows.length > 300 ? '<p class="settings-help">Export Excel for all gift rows.</p>' : ""}
  </div>`;
}

function drawSharing() {
  const sharing = state.sharing || { name: "", addresses: [], invites: [], peers: [] };
  const rooms = [...new Set([state.show.hostUsername, ...sessions.map(item => item.host)].filter(Boolean))];
  studioContent.innerHTML = `<div class="studio-section">
    <h3>Local network sharing</h3>
    <p class="settings-help">Give another computer on your network read-only access to a room. Invite links can be revoked.</p>
    ${sharing.listening ? `<div class="studio-actions"><span>${e(sharing.name)} · ${e(sharing.listening.address)}:${sharing.listening.port}</span>${button("stop-sharing", "Stop sharing")}</div>` :
      `<form class="studio-form" data-form="share-start"><div class="studio-grid">
        ${field("name", "Device label", sharing.name, "text", 'maxlength="64"')}
        ${pick("address", "Network address", Object.fromEntries(sharing.addresses.map(address => [address, address])), sharing.addresses.find(address => address !== "127.0.0.1") || "127.0.0.1")}
        ${field("port", "Port", 17343, "number", 'min="1024" max="65535" required')}</div><div>${submit("Start sharing")}</div></form>`}
    ${sharing.listening && rooms.length ? `<form class="studio-form" data-form="share-invite"><div class="studio-grid">
      ${pick("room", "Room", Object.fromEntries(rooms.map(room => [room, "@" + room])), state.show.hostUsername)}
      ${pick("scope", "Access", { rankings: "Live rankings", reports: "Live rankings and session reports" }, "rankings")}
      ${field("name", "Invitation label")}</div><div>${submit("Copy invitation")}</div></form>` : ""}
    ${sharing.invites.map(item => `<div class="studio-actions"><span>${e(item.name)} · @${e(item.room)} · ${e(item.scope)}</span>
      <button type="button" class="button ghost" data-revoke="${e(item.id)}">Revoke</button></div>`).join("")}
  </div><div class="studio-section"><h3>Connected rooms</h3>
    <form class="studio-form" data-form="share-join"><div class="studio-grid">${field("url", "Room invitation", "", "url", "required")}
      ${field("color", "Room color", "#91a5ff", "color")}</div><div>${submit("Connect room")}</div></form>
    <div id="peer-rows"></div></div>`;
  updatePeerRows();
}

function updatePeerRows() {
  const target = byId("peer-rows");
  if (!target) return;
  const peers = state.sharing?.peers || [];
  const signature = JSON.stringify(peers);
  if (target.dataset.peers === signature) return;
  target.dataset.peers = signature;
  target.innerHTML = peers.map(item => `<div class="studio-peer"><span>@${e(item.room || "")} · ${e(item.device || "")} · ${e(item.status)}</span>
    <input type="color" value="${e(item.color || "#91a5ff")}" data-peer-color="${e(item.id)}" aria-label="Color for @${e(item.room || "")}">
    <button type="button" class="button ghost" data-leave="${e(item.id)}">Disconnect room</button></div>`).join("");
}

function drawLanguage() {
  studioContent.innerHTML = `<form class="studio-form" data-form="language">${pick("language", "Language", SCOREKEEPER_LANGUAGES, scorekeeperLanguage)}
    <p class="settings-help">Main controls use the selected language. Some detailed settings and status messages appear in English.</p><div>${submit("Apply")}</div></form>`;
}

function refreshStudio() {
  if (!studioDialog.open) return;
  if (studioShowId !== state.show.id) {
    studioDialog.close();
    return;
  }
  byId("studio-room").textContent = state.show.hostUsername ? "@" + state.show.hostUsername : "";
  if (studioTab === "widgets") updateWidgetLive();
  if (studioTab === "sharing") updatePeerRows();
}

function openStudio(tab) {
  if (!state) return;
  studioShowId = state.show.id;
  if (widgetRoom !== state.show.hostUsername) {
    widgetRoom = state.show.hostUsername;
    selectedWidget = state.widgets.find(item => item.type === widgetType)?.id || "";
  }
  byId("studio-room").textContent = state.show.hostUsername ? "@" + state.show.hostUsername : "";
  studioDialog.showModal();
  setStudioTab(tab);
  byId("studio-tab-" + tab).focus();
}

byId("open-studio").addEventListener("click", () => openStudio(studioTab));
byId("open-widgets").addEventListener("click", () => openStudio("widgets"));
widgetLibrary.addEventListener("click", event => {
  const control = event.target.closest("[data-widget-type]");
  if (!control || widgetType === control.dataset.widgetType) return;
  widgetType = control.dataset.widgetType;
  selectedWidget = state.widgets.find(item => item.type === widgetType)?.id || "";
  drawWidgets();
  studioContent.scrollTop = 0;
  widgetLibrary.querySelector('[aria-pressed="true"]').focus();
});
byId("studio-done").addEventListener("click", () => studioDialog.close());
studioDialog.addEventListener("close", () => {
  if (!studioDialog.open) updateStudioPreview();
});
byId("studio-popout").addEventListener("click", () => void studioAction(() => window.scorekeeper.widgetUrl(selectedWidget, true)));
byId("studio-tabs").addEventListener("click", event => {
  if (event.target.dataset.tab) setStudioTab(event.target.dataset.tab);
});
byId("studio-tabs").addEventListener("keydown", event => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const tabs = [...byId("studio-tabs").querySelectorAll("[data-tab]")];
  const index = tabs.findIndex(tab => tab.dataset.tab === studioTab);
  const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
  event.preventDefault();
  setStudioTab(next.dataset.tab);
  next.focus();
});

studioContent.addEventListener("change", event => {
  const { name, value } = event.target;
  if (event.target.dataset.peerColor) {
    const id = event.target.dataset.peerColor;
    void studioAction(() => window.scorekeeper.sharingAction("color", { id, color: value }));
  }
  if (name === "mode") showFormatFields(value);
  if (name === "freedomTargetMode") showFormatFields(studioContent.querySelector('[name="mode"]').value);
  if (name === "widgetChoice") {
    selectedWidget = value;
    drawWidgets();
    studioContent.querySelector('[name="widgetChoice"]').focus();
  }
  if (name === "goalMode" || name === "timerMode") showWidgetFields();
  if (name === "reportRoom") { reportFilter = value; drawReports(); }
  if (name === "reportMode") { reportMode = value; drawReports(); }
  if (name === "reportFrom") { reportFrom = value; drawReports(); }
  if (name === "reportThrough") { reportThrough = value; drawReports(); }
  if (name === "reportDimension") { reportDimension = value; drawReportDetail(); }
  if (name === "aggregateDimension") { aggregateDimension = value; drawReports(); }
  if (name === "reportCreator") { reportCreator = value; drawReportDetail(); }
  if (name === "reportRound") { reportRound = value; drawReportDetail(); }
  if (name === "reportMethod") {
    reportMethod = value;
    if (showingPreview) {
      showingPreview = false;
      void studioAction(() => window.scorekeeper.sessionReport(selectedReport), "", result => { reportDetail = result; drawReportDetail(); });
    }
  }
});

studioContent.addEventListener("submit", event => {
  event.preventDefault();
  const form = event.target;
  const values = fields(form);
  if (form.dataset.form === "format-preset") void studioAction(() => window.scorekeeper.applyRoomPreset(studioShowId, values.formatPreset), "Preset applied.", drawFormat);
  if (form.dataset.form === "format") {
    const checked = new Set(new FormData(form).getAll("member"));
    const lineup = [...form.querySelectorAll("[data-guest]")].filter(row => checked.has(row.dataset.guest));
    lineup.sort((a, b) => (Number(a.querySelector('[name="order"]').value) || Infinity) - (Number(b.querySelector('[name="order"]').value) || Infinity));
    values.members = lineup.map(row => row.dataset.guest);
    values.stickers = {};
    values.keywords = {};
    values.teamByMember = {};
    for (const row of form.querySelectorAll("[data-guest]")) {
      values.stickers[row.dataset.guest] = row.querySelector('[name="sticker"]').value;
      values.keywords[row.dataset.guest] = row.querySelector('[name="keyword"]').value;
      const team = row.querySelector('[name="team"]').value;
      if (team) values.teamByMember[row.dataset.guest] = Number(team) - 1;
    }
    values.teams = (values.teams || "").split(",");
    values.stages = (values.stages || "").split(",");
    void studioAction(() => window.scorekeeper.setFormat(studioShowId, values), "Format saved for this room.");
  }
  if (form.dataset.form === "widget") {
    values.id = selectedWidget;
    values.type = widgetType;
    if (values.type === "checkin") values.checkinTriggers = ["chat", "gift", "share"].filter(type => values["checkin_" + type]);
    if (values.type === "printer") values.printerEvents = ["gift", "follow", "chat"].filter(type => values["printer_" + type]);
    const existing = new Set(state.widgets?.map(item => item.id));
    void studioAction(async () => {
      for (const [fieldName, property] of [["avatarFile", "picture"], ["frameFile", "frame"]]) {
        const file = form.querySelector('[name="' + fieldName + '"]')?.files?.[0];
        delete values[fieldName];
        if (!file) continue;
        if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 250000) throw new Error("Choose a PNG, JPEG, or WebP under 250 KB.");
        values[property] = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
      }
      return window.scorekeeper.saveWidget(studioShowId, values);
    }, "Widget saved.", result => {
      if (!values.id && widgetType === values.type && !selectedWidget) {
        selectedWidget = result.widgets.find(item => !existing.has(item.id))?.id || "";
      }
      if (studioDialog.open && studioTab === "widgets") drawWidgets();
    });
  }
  if (form.dataset.form === "language") {
    applyScorekeeperLanguage(values.language);
    render(state);
    drawLanguage();
  }
  const actions = { "share-start": "start", "share-invite": "invite", "share-join": "join" };
  if (actions[form.dataset.form]) {
    values.port = Number(values.port) || undefined;
    const action = actions[form.dataset.form];
    void studioAction(() => window.scorekeeper.sharingAction(action, values), action === "invite" ? "Invitation copied." : "", drawSharing);
  }
});

studioContent.addEventListener("click", event => {
  const control = event.target.closest("button");
  if (!control) return;
  const { action, report, revoke, leave, useRoom, hideRoom } = control.dataset;
  if (useRoom) {
    usernameInput.value = "@" + useRoom;
    usernameInput.dispatchEvent(new Event("input"));
    studioDialog.close();
    usernameInput.focus();
  }
  if (hideRoom) void studioAction(() => window.scorekeeper.hideRecentRoom(hideRoom), "Room hidden from suggestions.", drawFormat);
  if (report) {
    selectedReport = report;
    reportCreator = "";
    reportRound = "";
    showingPreview = false;
    void studioAction(() => window.scorekeeper.sessionReport(report), "", result => { reportDetail = result; drawReportDetail(); });
  }
  if (action === "copy-widget") void studioAction(() => window.scorekeeper.widgetUrl(selectedWidget, false), "Widget link copied.");
  if (action === "export-widget") void studioAction(() => window.scorekeeper.exportWidget(selectedWidget), "", file => { if (file) studioNotice("Widget results exported."); });
  if (["start", "pause", "reset", "draw", "draw-fast", "adjust", "remove-widget",
    "board-previous", "board-next", "print-next", "print-continuous", "printer-clear"].includes(action)) {
    if (action === "remove-widget" && !window.confirm("Remove this widget and its settings?")) return;
    const adjustment = Number(studioContent.querySelector('[name="adjustment"]')?.value);
    const adjustMetric = studioContent.querySelector('[name="adjustMetric"]')?.value;
    const verb = action === "remove-widget" ? "remove" : action === "adjust" && adjustMetric ? "adjust-" + adjustMetric : action;
    const widgetId = selectedWidget;
    void studioAction(() => window.scorekeeper.widgetAction(studioShowId, widgetId, verb, adjustment), "", () => {
      if (action === "remove-widget" && selectedWidget === widgetId) selectedWidget = "";
      if (studioDialog.open && studioTab === "widgets") drawWidgets();
    });
  }
  if (action === "workbook") void studioAction(() => window.scorekeeper.exportWorkbook(selectedReport), "", file => { if (file) studioNotice("Workbook exported."); });
  if (action === "export-bundle") void studioAction(() => window.scorekeeper.reportBundle(selectedReport), "", file => { if (file) studioNotice("Session exported."); });
  if (action === "import-report") void studioAction(() => window.scorekeeper.reportBundle(), "", async id => {
    if (!id) return;
    sessions = await window.scorekeeper.sessions();
    selectedReport = id; reportCreator = ""; reportRound = ""; showingPreview = false;
    reportDetail = await window.scorekeeper.sessionReport(id);
    drawReports();
  });
  if (action === "refresh-reports") void studioAction(() => window.scorekeeper.sessions(), "", async rows => {
    sessions = rows;
    showingPreview = false;
    if (selectedReport) reportDetail = await window.scorekeeper.sessionReport(selectedReport);
    drawReports();
  });
  if (action === "preview-report") void studioAction(() => window.scorekeeper.sessionReport(selectedReport, reportMethod), "", result => {
    reportDetail = result; showingPreview = true; drawReportDetail();
  });
  const reportActions = { "apply-report": "apply", "clear-report": "clear", include: "include", exclude: "exclude" };
  if (reportActions[action]) void studioAction(() => window.scorekeeper.reportAction(selectedReport, reportActions[action], reportMethod), "Report updated.", async result => {
    reportDetail = result; showingPreview = false; sessions = await window.scorekeeper.sessions(); drawReports();
  });
  if (revoke || leave || action === "stop-sharing") {
    const verb = revoke ? "revoke" : leave ? "leave" : "stop";
    void studioAction(() => window.scorekeeper.sharingAction(verb, { id: revoke || leave }), "", drawSharing);
  }
});

function openViewerBinding(giftId) {
  const gift = state.show.gifts.find(item => item.id === giftId);
  if (!gift) return;
  selectedViewerGift = giftId;
  byId("viewer-name").textContent = gift.sender.name;
  byId("viewer-error").textContent = "";
  const picker = byId("viewer-guest");
  picker.replaceChildren(new Option("Choose a guest", ""), ...state.show.participants.filter(item => item.role === "guest")
    .map(item => new Option(item.name, item.id)));
  picker.value = gift.participantId || "";
  byId("viewer-scope").value = "single";
  byId("viewer-dialog").showModal();
}

byId("viewer-cancel").addEventListener("click", () => byId("viewer-dialog").close());
byId("viewer-form").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    render(await window.scorekeeper.bindViewer(selectedViewerGift, byId("viewer-guest").value, byId("viewer-scope").value));
    byId("viewer-dialog").close();
  } catch (error) {
    byId("viewer-error").textContent = error.message;
  }
});

function renderFormatSummary() {
  const summary = byId("format-summary");
  const round = state.show.rounds?.find(item => item.id === scoreboardRoundId);
  const format = round?.format || state.format;
  const result = round && state.roundResults?.[round.id];
  summary.hidden = !format || format.mode === "standard" && !format.bindGifts;
  const parts = [];
  if (format && !summary.hidden) parts.push(`<strong>${e(studioNames[format.mode])}${format.phase ? " · " + e(format.phase) : ""}</strong>`);
  if (state.show.readyLineup) parts.push(e("Lineup ready"));
  if (result?.teams.length) parts.push(e(result.teams.map(team => team.name + " " + num(team.points)).join(" · ")));
  if (result?.target) {
    const label = result.targetRank ? "Overtake #" + result.targetRank : "Target";
    parts.push(e(label + " " + num(result.target) + " · " + (result.targetReached ? "Reached" : num(result.remainingPoints) + " to go")));
  }
  if (result?.defenderStreak > 0) parts.push(e("Defender streak " + num(result.defenderStreak)));
  if (round?.endedAt && result?.winnerId && ["duel", "multi"].includes(format.mode)) {
    const guest = state.show.participants.find(item => item.id === result.winnerId);
    if (guest) parts.push(e("Winner " + guest.name));
  }
  summary.innerHTML = parts.join("<span>·</span>");

  const latest = state.show.rounds?.at(-1);
  const lastFormat = latest?.format;
  const lastResult = state.roundResults?.[latest?.id];
  const canExtend = latest?.endedAt && !lastFormat?.phase && state.connection.state === "connected";
  const phase = !canExtend ? "" : lastFormat?.mode === "duel" && lastFormat.revivalSeconds && lastResult?.mayRevive ? "revival"
    : lastFormat?.mode === "solo" && lastFormat.overtimeSeconds && lastFormat.stages.length && lastResult?.completedStages === lastFormat.stages.length ? "fever"
      : lastFormat?.overtimeSeconds && !lastResult?.winnerId && ["duel", "multi", "teams"].includes(lastFormat.mode) ? "overtime" : "";
  const extra = byId("extend-round");
  extra.hidden = !phase;
  extra.dataset.phase = phase;
  extra.textContent = { revival: "Revival", fever: "Fever time", overtime: "Overtime" }[phase] || "";
  const ready = byId("ready-round");
  ready.hidden = !state.format || state.format.mode === "standard" || Boolean(activeRound()) || state.connection.state !== "connected";
  ready.textContent = state.show.readyLineup ? "Clear ready" : "Ready lineup";
}

byId("extend-round").addEventListener("click", event => {
  if (event.target.dataset.phase) void changeRound(() => window.scorekeeper.extendRound(state.show.id, event.target.dataset.phase));
});
byId("ready-round").addEventListener("click", () => {
  const stageIds = typeof selectedStageIds === "function" ? selectedStageIds() : undefined;
  void changeRound(() => window.scorekeeper.setRoundReady(state.show.id, !state.show.readyLineup, stageIds));
});
setInterval(() => { if (studioDialog.open && studioTab === "widgets") updateWidgetLive(); }, 500);
