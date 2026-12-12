import { randomInt } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { integer, label, viewerIdentity } from "./formats.js";
import { validateSupplement, controlSupplement, recordSupplement, supplementSnapshot } from "./audience-supplements.js";

export const WIDGETS = {
  ranking: "Ranking", poll: "Comment poll", goal: "Interaction goal",
  counter: "Gift counter", timer: "Timer", checkin: "Check-in",
  raffle: "Lucky fans", wheel: "Prize wheel", effects: "Live effects",
  profile: "Profile card", board: "Gift board", printer: "Label printer"
};

const list = text => String(text ?? "").split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 200);
const dayOf = time => new Date(time).toISOString().slice(0, 10);
const metrics = ["creators", "viewers", "round-viewers", "likes", "checkins", "streaks", "combined", "combined-viewers", "teams", "gifts", "senders", "follows"];
const goalNames = { senders: "Gift senders", likes: "Likes", follows: "New followers" };
const checkinTriggers = ["chat", "gift", "share"];
const allowed = (value, options) => options.includes(value) ? value : options[0];

function goalRows(widget) {
  if (widget.goalMode !== "board") {
    return [{ metric: widget.metric, name: goalNames[widget.metric] || "Progress", target: widget.target, key: "goal" }];
  }
  return Object.entries(goalNames).map(([metric, name]) => {
    const field = "goal" + metric[0].toUpperCase() + metric.slice(1);
    return { metric, name: widget[field + "Label"] || name, target: widget[field], key: metric };
  }).filter(row => row.target > 0);
}

function counterTarget(widget, index) {
  return widget.counterTargets?.[index] || widget.target;
}

export function rankViewers(gifts, roundId) {
  const viewers = new Map();
  for (const gift of gifts) {
    if (!gift.scoreable || roundId && gift.roundId !== roundId) continue;
    const viewer = viewerIdentity(gift.sender);
    const key = viewer.key || "name:" + viewer.name.toLowerCase();
    const entry = viewers.get(key) ?? { name: viewer.name, points: 0, key };
    entry.points += gift.gift.totalValue || gift.gift.repeatCount || 0;
    viewers.set(key, entry);
  }
  return ranked([...viewers.values()]);
}

export function rankCreators(scores) {
  return scores.filter(row => row.participant.id).map(({ participant, points }) => ({
    name: participant.name, points, key: viewerIdentity({ userId: participant.tiktokUserId, handle: participant.handle }).key
  }));
}

function mergeRanks(rows) {
  const merged = new Map();
  for (const row of rows) {
    const key = row.key?.startsWith("id:") || row.key?.startsWith("handle:") ? row.key : Symbol();
    const entry = merged.get(key) ?? { name: row.name, points: 0, key: row.key, color: row.color };
    entry.points += row.points;
    merged.set(key, entry);
  }
  return [...merged.values()];
}

export function liveInteraction(type, message, at) {
  const viewer = viewerIdentity(message?.user);
  if (!viewer.key) return null;
  return {
    type, viewer, at, id: label(message?.common?.msgId, 80),
    text: label(message?.content ?? message?.comment, 240),
    count: type === "like" ? integer(message?.count ?? message?.likeCount, 1, 1, 1_000_000) : 1
  };
}

export function validateWidget(input) {
  const type = input?.type;
  if (!Object.hasOwn(WIDGETS, type)) throw new Error("Choose a widget type.");
  const lines = list(input.options);
  const options = [...new Map(lines.map(value => [value.toLowerCase(), value])).values()];
  if (type === "poll" && (options.length < 2 || options.length > 10)) throw new Error("Enter 2 to 10 poll options, one per line.");
  if (type === "wheel" && options.length < 2) throw new Error("Enter at least two wheel options.");
  const duration = integer(input.duration, 0, 0, 7 * 86400);
  const timerMode = ["countdown", "marathon", "stopwatch", "clock"].includes(input.timerMode) ? input.timerMode : "countdown";
  const safeImage = value => typeof value === "string" && value.length <= 340000 && /^data:image\/(png|jpeg|webp);base64,[a-z\d+/=]+$/i.test(value);
  if (type === "timer" && ["countdown", "marathon"].includes(timerMode) && !duration) throw new Error("Enter a duration for the timer.");
  const goalMode = allowed(input.goalMode, ["single", "board"]);
  const goalConfig = Object.fromEntries(["Senders", "Likes", "Follows"].flatMap(name => [
    ["goal" + name, integer(input["goal" + name], 0, 0, 1_000_000_000)],
    ["goal" + name + "Label", label(input["goal" + name + "Label"], 80)]
  ]));
  if (type === "goal" && goalMode === "board" && !goalRows({ goalMode, ...goalConfig }).length) {
    throw new Error("Enter a target above zero for at least one goal.");
  }
  const giftRows = type === "counter" ? lines.map(line => {
    const [name, target] = line.split("|");
    return { name: name.trim(), target: integer(target?.trim(), 0, 1, 1_000_000_000) };
  }).filter(row => row.name) : [];
  const gifts = [...new Map(giftRows.map(row => [row.name.toLowerCase(), row])).values()];
  if (type === "counter" && (!gifts.length || gifts.length > 8)) throw new Error("Enter 1 to 8 gift names, one per line.");
  const legacyTrigger = allowed(input.trigger, ["any", ...checkinTriggers]);
  const selectedTriggers = Array.isArray(input.checkinTriggers) ? checkinTriggers.filter(value => input.checkinTriggers.includes(value))
    : legacyTrigger === "any" ? checkinTriggers : [legacyTrigger];
  if (type === "checkin" && !selectedTriggers.length) throw new Error("Select at least one check-in trigger.");
  return {
    type, title: label(input.title) || WIDGETS[type], options: type === "counter" ? gifts.map(gift => gift.name) : options, duration, timerMode,
    metric: metrics.includes(input.metric) ? input.metric : "creators",
    target: integer(input.target, 10, 1, 1_000_000_000),
    repeat: Boolean(input.repeat), sort: Boolean(input.sort), compact: Boolean(input.compact),
    startRank: integer(input.startRank, 1, 1, 10000), limit: integer(input.limit, 10, 1, 100), cutoff: integer(input.cutoff, 0, 0, 10000),
    extension: integer(input.extension, 0, 0, 86400), likeExtension: integer(input.likeExtension, 0, 0, 86400),
    followExtension: integer(input.followExtension, 0, 0, 86400), winners: integer(input.winners, 1, 1, 100),
    source: ["manual", "gifters", "checkins"].includes(input.source) ? input.source : "manual",
    minimum: integer(input.minimum, 1, 1, 1_000_000), blocked: list(input.blocked).map(value => value.replace(/^@/, "").toLowerCase()),
    priority: list(input.priority).map(value => value.replace(/^@/, "").toLowerCase()),
    period: label(input.period, 24),
    action: ["continue", "stop", "reset", "increase", "double", "hide"].includes(input.action) ? input.action : "continue",
    trigger: ["chat", "gift", "share", "any"].includes(input.trigger) ? input.trigger : "any",
    subtitle: label(input.subtitle, 120), avatar: label(input.avatar, 80),
    ...(type === "profile" && safeImage(input.picture) ? { picture: input.picture } : {}),
    ...(type === "profile" && safeImage(input.frame) ? { frame: input.frame } : {}),
    theme: /^#[a-f0-9]{6}$/i.test(input.theme) ? input.theme : "#25f4ee",
    ...(type === "ranking" && {
      rankColumns: integer(input.rankColumns, input.compact ? 2 : 1, 1, 4),
      rankRowsPerColumn: integer(input.rankRowsPerColumn, 0, 0, 25),
      rankLayout: allowed(input.rankLayout, input.compact ? ["horizontal", "vertical"] : ["vertical", "horizontal"]),
      rankAvatar: allowed(input.rankAvatar, ["none", "small", "large"]),
      hideRankNames: Boolean(input.hideRankNames), hideRankValues: Boolean(input.hideRankValues),
      cutoffType: allowed(input.cutoffType, ["place", "score"])
    }),
    ...(type === "goal" && {
      goalMode, ...goalConfig, goalLayout: allowed(input.goalLayout, ["stacked", "horizontal"]),
      opacity: integer(input.opacity, 100, 20, 100)
    }),
    ...(type === "poll" && { pollDisplay: allowed(input.pollDisplay, ["both", "count", "percent"]) }),
    ...(type === "counter" && {
      counterTargets: gifts.map(gift => gift.target),
      counterDisplay: allowed(input.counterDisplay, ["both", "count", "bar"]),
      hideGiftName: Boolean(input.hideGiftName),
      showGiftValue: Boolean(input.showGiftValue), showContributors: Boolean(input.showContributors)
    }),
    ...(type === "timer" && {
      warningSeconds: integer(input.warningSeconds, 10, 0, 86400),
      finishText: label(input.finishText, 80),
      finishSound: Boolean(input.finishSound), finishVolume: integer(input.finishVolume, 60, 0, 100)
    }),
    ...(type === "checkin" && {
      checkinTriggers: selectedTriggers,
      checkinStyle: allowed(input.checkinStyle, ["daily", "weekly"]),
      checkinDisplaySeconds: integer(input.checkinDisplaySeconds, 3, 1, 60),
      checkinSound: Boolean(input.checkinSound), checkinVolume: integer(input.checkinVolume, 50, 0, 100)
    }),
    ...(type === "profile" && {
      profileLayout: allowed(input.profileLayout, ["horizontal", "vertical"]),
      profileFrame: allowed(input.profileFrame, ["halo", "prism", "laurel"])
    }),
    ...(type === "effects" && {
      effectSource: allowed(input.effectSource, ["both", "gift", "like"]),
      effectPalette: allowed(input.effectPalette, ["neon", "pastel", "accent"]),
      effectStyle: allowed(input.effectStyle, ["burst", "fountain"]),
      effectHeight: integer(input.effectHeight, 100, 30, 200)
    }),
    ...(type === "wheel" && {
      wheelPointer: allowed(input.wheelPointer, ["top", "right", "bottom", "left"]),
      wheelSkin: allowed(input.wheelSkin, ["aurora", "solar", "velvet"])
    }),
    ...(type === "raffle" && { raffleSkin: allowed(input.raffleSkin, ["chest", "cards", "tickets"]) }),
    ...validateSupplement(input)
  };
}

const freshRun = () => ({
  startedAt: null, endedAt: null, deadline: null, elapsed: 0, counts: {}, voters: {},
  people: {}, targets: {}, hidden: {}, result: []
});

function start(widget, now) {
  const run = widget.run;
  if (run.startedAt && !run.endedAt) return;
  const timed = widget.duration && !(widget.type === "timer" && ["stopwatch", "clock"].includes(widget.timerMode));
  const remaining = run.remaining ?? widget.duration * 1000;
  run.startedAt = now;
  run.endedAt = null;
  run.deadline = timed ? now + remaining : null;
  delete run.remaining;
}

function stop(widget, now) {
  const run = widget.run;
  if (!run.startedAt || run.endedAt) return;
  run.endedAt = run.deadline ? Math.min(now, run.deadline) : now;
  run.elapsed += Math.max(0, run.endedAt - run.startedAt);
  if (run.deadline) run.remaining = Math.max(0, run.deadline - run.endedAt);
}

function isRunning(widget, now) {
  const run = widget.run;
  return run.startedAt !== null && run.endedAt === null && (run.deadline === null || now < run.deadline);
}

function ranked(rows) {
  return rows.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
}

function choose(items) {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let needle = randomInt(total);
  return items.find(item => (needle -= item.weight) < 0);
}

export class AudienceStudio {
  constructor(file) {
    this.file = file;
    this.rooms = {};
    this.queue = Promise.resolve();
    this.recent = new Set();
  }

  async initialize() {
    try {
      const rooms = JSON.parse(await readFile(this.file, "utf8"));
      if (rooms && typeof rooms === "object" && !Array.isArray(rooms)) this.rooms = rooms;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  room(host, sessionId) {
    const name = "room:" + String(host || "").toLowerCase();
    const data = this.rooms[name] ??= { widgets: [], attendance: {}, stats: {}, sessionId: "" };
    if (sessionId && data.sessionId !== sessionId) {
      for (const widget of data.widgets) {
        stop(widget, Date.now());
        widget.run = freshRun();
      }
      data.sessionId = sessionId;
      data.stats = {};
      this.recent.clear();
    }
    return data;
  }

  save() {
    const content = JSON.stringify(this.rooms);
    this.queue = this.queue.catch(() => {}).then(async () => {
      await writeFile(this.file + ".tmp", content, "utf8");
      await rename(this.file + ".tmp", this.file);
    });
    return this.queue;
  }

  async configure(room, input) {
    const values = validateWidget(input);
    const widget = room.widgets.find(item => item.id === input.id);
    if (input.id && !widget) throw new Error("Widget not found in this room.");
    if (widget) {
      if (widget.type !== values.type) throw new Error("Create a new widget to change its type.");
      if (isRunning(widget, Date.now()) && ["poll", "counter", "timer"].includes(values.type)) throw new Error("Pause the widget before editing its rules.");
      const reset = values.duration !== widget.duration || values.timerMode !== widget.timerMode ||
        ["poll", "counter"].includes(widget.type) && JSON.stringify(values.options) !== JSON.stringify(widget.options) ||
        widget.type === "counter" && values.counterTargets.some((target, index) => target !== (widget.counterTargets?.[index] || 0));
      Object.assign(widget, values);
      if (widget.type === "profile") {
        if (input.clearPicture && !values.picture) delete widget.picture;
        if (input.clearFrame && !values.frame) delete widget.frame;
      }
      if (reset) widget.run = freshRun();
    } else {
      room.widgets.push({ ...values, id: crypto.randomUUID(), runs: [], run: freshRun() });
    }
    await this.save();
  }

  async control(room, id, action, now = Date.now(), adjustment = 0) {
    const widget = room.widgets.find(item => item.id === id);
    if (!widget) throw new Error("Widget not found in this room.");
    if (controlSupplement(widget, action, now)) {
      await this.save();
      return;
    }
    if (action === "start") {
      if (widget.run.deadline && widget.run.deadline <= now && !widget.run.endedAt) stop(widget, now);
      if (widget.run.remaining === 0) widget.run = freshRun();
      if (widget.type === "ranking" && widget.metric === "likes") widget.run.rankLikes ??= {};
      start(widget, now);
    } else if (action === "pause") stop(widget, now);
    else if (action === "adjust" && ["timer", "goal", "counter"].includes(widget.type) ||
      widget.type === "goal" && /^adjust-(likes|senders|follows)$/.test(action)) {
      const delta = integer(adjustment, null, -1_000_000, 1_000_000);
      if (delta === null) throw new Error("Enter a whole number to adjust the widget.");
      const run = widget.run;
      if (widget.type === "timer") {
        if (widget.timerMode === "stopwatch") run.elapsed = Math.max(0, run.elapsed + delta * 1000);
        else if (widget.timerMode !== "clock" && isRunning(widget, now)) run.deadline = Math.max(now, run.deadline + delta * 1000);
        else if (widget.timerMode !== "clock") run.remaining = Math.max(0, (run.remaining ?? widget.duration * 1000) + delta * 1000);
      } else {
        const key = widget.type === "goal"
          ? (action === "adjust" ? goalRows(widget)[0] : goalRows(widget).find(row => row.metric === action.slice(7)))?.key
          : "0";
        if (!key) throw new Error("This goal is disabled.");
        run.counts[key] = Math.max(0, (run.counts[key] || 0) + delta);
      }
    }
    else if (action === "reset") {
      if (widget.type === "checkin") {
        room.checkinHistory ??= [];
        room.checkinHistory.push({ at: now, entries: Object.values(room.attendance) });
        room.attendance = {};
      }
      widget.run = freshRun();
      if (widget.type === "ranking" && widget.metric === "likes") widget.run.rankLikes = {};
    } else if (action === "draw" && ["raffle", "wheel"].includes(widget.type) || action === "draw-fast" && widget.type === "wheel") {
      let options = widget.options.map(line => {
        const [name, weight] = line.split("|");
        return { name: name.trim(), key: name.trim().toLowerCase(), weight: widget.type === "wheel" ? integer(weight, 1, 1, 1_000_000) : 1 };
      }).filter(item => item.name);
      if (widget.type === "raffle" && widget.source !== "manual") {
        const pool = widget.source === "checkins" ? room.attendance : room.stats;
        options = Object.entries(pool).filter(([, item]) => (widget.source === "checkins" ? item.streak : item.coins) >= widget.minimum)
          .map(([key, item]) => ({ key, name: item.name, handle: item.handle, weight: 1 }));
      }
      const blocked = new Set(widget.blocked);
      const prior = new Set(widget.runs.flatMap(item => item.keys || item.result.map(name => name.toLowerCase())));
      const priority = new Set(widget.priority || []);
      options = options.filter(item => !blocked.has(item.name.toLowerCase()) && !blocked.has(item.handle?.toLowerCase()) &&
        (widget.type !== "raffle" || widget.repeat || !prior.has(item.key)));
      if (!options.length) throw new Error("No eligible entries for this draw.");
      const result = [];
      const keys = [];
      const limit = widget.type === "wheel" ? 1 : widget.winners;
      while (options.length && result.length < limit) {
        const first = options.filter(item => priority.has(item.name.toLowerCase()) || priority.has(item.handle?.toLowerCase()));
        const pick = choose(first.length ? first : options);
        result.push(pick.name);
        keys.push(pick.key);
        options = options.filter(item => item.key !== pick.key);
      }
      widget.run.result = result;
      widget.runs.push({ at: now, result, keys, ...(action === "draw-fast" && { fast: true }) });
    } else if (action === "remove") room.widgets = room.widgets.filter(item => item.id !== widget.id);
    else throw new Error("Unknown widget action.");
    await this.save();
  }

  record(room, event) {
    const { viewer, type, at, count } = event;
    if (event.id) {
      const key = type + ":" + event.id;
      if (this.recent.has(key)) return false;
      this.recent.add(key);
      if (this.recent.size > 3000) this.recent.delete(this.recent.values().next().value);
    }
    if (type === "gift" || type === "like" || type === "follow") {
      const stats = room.stats[viewer.key] ??= { name: viewer.name, handle: viewer.handle, likes: 0, coins: 0, follows: 0 };
      if (type === "gift") stats.coins += event.points;
      if (type === "like") stats.likes += count;
      if (type === "follow") stats.follows = 1;
    }
    let checkin;
    for (const widget of room.widgets) {
      if (!isRunning(widget, at)) continue;
      const run = widget.run;
      recordSupplement(widget, event);
      if (widget.type === "checkin" && checkinTriggers.includes(type) &&
          (widget.checkinTriggers?.length ? widget.checkinTriggers.includes(type) : widget.trigger === "any" || widget.trigger === type) &&
          (type !== "gift" || !widget.options.length || widget.options.some(name => name.toLowerCase() === event.text?.toLowerCase()))) {
        const today = dayOf(at);
        const yesterday = dayOf(at - 86400000);
        const entry = room.attendance[viewer.key] ??= { name: viewer.name, handle: viewer.handle, day: "", streak: 0, points: 0 };
        if (entry.day < today) {
          entry.streak = entry.day === yesterday ? entry.streak + 1 : 1;
          entry.day = today;
          entry.points++;
          checkin = { at, type, day: today, name: viewer.name, streak: entry.streak };
        }
        if (checkin) {
          run.result = [viewer.name + " checked in"];
          run.checkin = checkin;
        }
      }
      if (widget.type === "ranking" && widget.metric === "likes" && type === "like") {
        const rankedViewer = ((run.rankLikes ??= {})[viewer.key] ??= { name: viewer.name, likes: 0 });
        rankedViewer.likes += count;
      }
      if (widget.type === "poll" && type === "chat" && (widget.repeat || !run.voters[viewer.key])) {
        const answer = widget.options.findIndex((option, index) => event.text.toLowerCase() === option.toLowerCase() || event.text === String(index + 1));
        if (answer >= 0) {
          run.voters[viewer.key] = true;
          run.counts[answer] = (run.counts[answer] || 0) + 1;
        }
      }
      if (widget.type === "goal") {
        const goals = goalRows(widget);
        const metric = { gift: "senders", like: "likes", follow: "follows" }[type];
        const goal = goals.find(item => item.metric === metric);
        if (goal && (widget.action !== "stop" || (run.counts[goal.key] || 0) < goal.target)) {
          const key = goal.key === "goal" ? viewer.key : metric + ":" + viewer.key;
          if (type === "like") run.counts[goal.key] = (run.counts[goal.key] || 0) + count;
          else if (!run.people[key]) {
            run.people[key] = true;
            run.counts[goal.key] = (run.counts[goal.key] || 0) + 1;
          }
          if (widget.action === "stop" && goals.every(item => run.counts[item.key] >= item.target)) stop(widget, at);
        }
      }
      if (widget.type === "counter" && type === "gift") {
        const index = widget.options.findIndex(option => option.toLowerCase() === event.text?.toLowerCase());
        const base = counterTarget(widget, index);
        const target = run.targets[index] || base;
        if (index < 0 || run.hidden[index] || widget.action === "stop" && run.counts[index] >= target) continue;
        run.counts[index] = (run.counts[index] || 0) + count;
        const points = Math.max(0, event.points || 0);
        if (widget.showGiftValue && points > 0) {
          const values = run.giftValues ??= {};
          values[index] = (values[index] || 0) + points;
        }
        if (widget.showContributors) {
          const contributors = (run.contributors ??= {})[index] ??= {};
          const contributor = contributors[viewer.key] ??= { name: viewer.name, points: 0 };
          contributor.points += count;
        }
        if (run.counts[index] >= target) {
          if (widget.action === "reset") run.counts[index] %= target;
          if (widget.action === "increase") run.targets[index] = Math.min(1_000_000_000_000, target + base);
          if (widget.action === "double") run.targets[index] = Math.min(1_000_000_000_000, target * 2);
          if (widget.action === "hide") run.hidden[index] = true;
        }
      }
      if (widget.type === "timer" && widget.timerMode === "marathon") {
        const extension = type === "gift" ? event.points * widget.extension : type === "like" ? count * widget.likeExtension
          : type === "follow" ? widget.followExtension : 0;
        run.deadline = Math.min(at + 365 * 86400000, run.deadline + extension * 1000);
      }
      if (widget.type === "effects" && ["gift", "like"].includes(type) && (!widget.effectSource || widget.effectSource === "both" || widget.effectSource === type)) {
        run.effect = { id: crypto.randomUUID(), at, type, name: viewer.name, text: event.text, count: Math.min(count, 100) };
      }
    }
    return true;
  }

  snapshot(room, showSnapshot, peers = [], now = Date.now()) {
    const round = showSnapshot.show.rounds.at(-1);
    return room.widgets.map(widget => {
      const { run, runs, blocked, priority, ...config } = widget;
      let rows = [];
      if (widget.type === "ranking") {
        if (widget.metric === "creators") rows = rankCreators(showSnapshot.scores.filter(row => row.participant.role === "guest"));
        if (widget.metric === "viewers") rows = rankViewers(showSnapshot.show.gifts);
        if (widget.metric === "round-viewers" && round) rows = rankViewers(showSnapshot.show.gifts, round.id);
        if (widget.metric === "likes") rows = Object.entries(run.rankLikes || room.stats).map(([key, item]) => ({ key, name: item.name, points: item.likes })).filter(item => item.points);
        if (widget.metric === "combined") rows = mergeRanks([...rankCreators(showSnapshot.scores), ...peers.flatMap(peer => peer.rows.map(row => ({ ...row, color: peer.color })))]);
        if (widget.metric === "combined-viewers") rows = mergeRanks([...rankViewers(showSnapshot.show.gifts), ...peers.flatMap(peer => peer.viewers.map(row => ({ ...row, color: peer.color })))]);
        if (widget.metric === "teams") rows = [{ name: showSnapshot.show.hostUsername, points: showSnapshot.scores.reduce((sum, entry) => sum + (entry.participant.id ? entry.points : 0), 0) },
          ...peers.map(item => ({ name: item.room, color: item.color, points: item.rows.reduce((sum, entry) => sum + entry.points, 0) }))];
      }
      const attendance = widget.type === "checkin" || widget.type === "ranking" && ["checkins", "streaks"].includes(widget.metric);
      const periods = attendance ? (room.checkinHistory || []).map(period => String(period.at)) : [];
      if (attendance) {
        const archived = room.checkinHistory?.find(period => String(period.at) === widget.period);
        const entries = archived?.entries || Object.values(room.attendance);
        rows = entries.map(item => ({ name: item.name, points: widget.metric === "checkins" ? item.points : item.streak }));
      }
      if (widget.type === "poll") rows = widget.options.map((name, index) => ({ name, points: run.counts[index] || 0 }));
      if (widget.type === "counter") rows = widget.options.map((name, index) => ({
        name, points: run.counts[index] || 0, target: run.targets[index] || counterTarget(widget, index),
        ...(widget.showGiftValue && { coinValue: run.giftValues?.[index] || 0 }),
        ...(widget.showContributors && { contributors: ranked(Object.values(run.contributors?.[index] || {})).slice(0, 3) })
      })).filter((_, index) => !run.hidden[index]);
      if (widget.type === "goal") rows = goalRows(widget).map(row => ({
        ...row, points: run.counts[row.key] || 0
      }));
      if (["ranking", "checkin"].includes(widget.type) || widget.type === "poll" && widget.sort) ranked(rows);
      if (["ranking", "checkin"].includes(widget.type)) rows = rows.slice(widget.startRank - 1, widget.startRank - 1 + widget.limit);
      return {
        ...config, rows, result: run.result, history: runs, running: isRunning(widget, now), startedAt: run.startedAt,
        endedAt: run.endedAt, deadline: run.deadline, remaining: run.remaining, elapsed: run.elapsed,
        effect: run.effect, checkin: widget.type === "checkin" && !widget.period ? run.checkin : undefined,
        periods, blocked: (blocked || []).join("\n"), priority: (priority || []).join("\n"),
        ...supplementSnapshot(widget, now, showSnapshot)
      };
    });
  }
}
