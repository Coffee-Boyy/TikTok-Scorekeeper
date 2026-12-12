import { Effects, PrizeWheel, reducedMotion } from "/widget-graphics.js";
import { giftBoard, labelPrinter } from "/widget-supplements.js";

const query = new URLSearchParams(location.search);
const id = query.get("id");
const room = query.get("room")?.toLowerCase();
const preview = query.get("preview") === "1";
const card = document.querySelector("main");
const title = card.querySelector("h1");
const mark = card.querySelector(".widget-mark");
const content = document.querySelector(".widget-body");
const previewControls = document.querySelector(".preview-controls");
const effects = new Effects(document.querySelector("#effects"), document.querySelector(".effect-caption"));
const marks = { ranking: "▥", poll: "≋", goal: "◎", counter: "▧", timer: "◴", checkin: "✓", raffle: "✦", wheel: "◈", board: "▦", printer: "▤" };
const optionColors = ["", "#a798ff", "#ff91c7", "#ffca83", "#86b1ff", "#b4e98e"];
const number = new Intl.NumberFormat();
const formatNumber = value => number.format(value ?? 0);
const clamp = value => Math.min(1, Math.max(0, value));
let current, view, latestEffect;

document.body.classList.toggle("preview", preview);
if (preview) {
  const combo = node("button", null, "Preview gift combo");
  combo.type = "button";
  combo.dataset.effect = "combo";
  const chime = node("button", null, "Preview finish chime");
  chime.type = "button";
  chime.dataset.effect = "chime";
  const sampleCheckin = node("button", null, "Preview check-in");
  sampleCheckin.type = "button";
  sampleCheckin.dataset.effect = "checkin";
  previewControls.append(combo, chime, sampleCheckin);
  previewControls.addEventListener("click", event => {
    const type = event.target.closest("button")?.dataset.effect;
    if (type === "chime" && current?.type === "timer") {
      timerChime(current.finishVolume ?? 60);
      return;
    }
    if (type === "checkin" && current?.type === "checkin") {
      const at = Date.now();
      const checkin = { at, name: "Sample viewer", day: new Date(at).toISOString().slice(0, 10), type: "chat", streak: 4 };
      view.preview?.(checkin);
      return;
    }
    if (!type || current?.type !== "effects") return;
    effects.play({ type: type === "combo" ? "gift" : type, text: "Galaxy", count: type === "combo" ? 100 : 28, name: "Preview" }, accent(current), current);
  });
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function write(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function accent(widget) {
  return /^#[a-f0-9]{6}$/i.test(widget.theme) ? widget.theme : "#81ffe5";
}

function meter() {
  const element = node("div", "meter");
  const fill = node("span", "meter-fill");
  element.setAttribute("aria-hidden", "true");
  element.append(fill);
  return { element, fill };
}

function gauge({ fill }, ratio) {
  const value = String(clamp(ratio));
  if (fill.style.getPropertyValue("--fill") !== value) fill.style.setProperty("--fill", value);
}

function entry(type) {
  const isRank = type === "ranking" || type === "checkin";
  const element = node("div", isRank ? "entry" : "entry option");
  const medal = node("span", "medal");
  const name = node("span", "entry-name");
  const value = node("strong", "value");
  const target = node("span", "counter-target");
  const bar = meter();
  const avatar = node("span", "rank-avatar");
  avatar.setAttribute("aria-hidden", "true");
  const details = node("p", "counter-details");
  if (isRank) {
    element.dataset.medal = "";
    element.append(medal);
  }
  element.append(name, value);
  if (isRank) name.before(avatar);
  if (type === "counter") {
    value.append(node("span"), target);
    element.append(details);
  }
  if (!isRank) element.append(bar.element);
  return { element, medal, name, value, target, bar, avatar, details };
}

function initials(name) {
  return String(name).trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
}

function clockText(seconds, hours = false) {
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return parts.slice(hours || parts[0] ? 0 : 1).map(part => String(part).padStart(2, "0")).join(":");
}

function checkinCard() {
  const element = node("section", "checkin-stamp");
  const avatar = node("span", "rank-avatar");
  const summary = node("div", "checkin-copy");
  const name = node("strong");
  const detail = node("p");
  const calendar = node("p", "checkin-date");
  const days = node("div", "checkin-week");
  summary.append(name, detail);
  element.append(avatar, summary, calendar, days);
  element.hidden = true;
  let stamp;
  return {
    element,
    update(widget, now) {
      const checkin = widget.checkin;
      element.hidden = !checkin || now - checkin.at >= (widget.checkinDisplaySeconds ?? 3) * 1000;
      if (element.hidden) return;
      const { day, type, name: viewer, streak, at } = checkin;
      if (stamp === at + widget.checkinStyle) return;
      stamp = at + widget.checkinStyle;
      write(avatar, initials(viewer));
      write(name, viewer);
      const action = { chat: "Comment", gift: "Gift", share: "Share" }[type] || "Check-in";
      write(detail, action + " · " + streak + "-day streak");
      const date = new Date(day + "T00:00:00Z");
      write(calendar, date.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }));
      days.hidden = widget.checkinStyle !== "weekly";
      if (days.hidden) return;
      const weekday = (date.getUTCDay() + 6) % 7;
      days.replaceChildren(...Array.from({ length: 7 }, (_, index) => {
        const cell = node("span", "checkin-day", ["M", "T", "W", "T", "F", "S", "S"][index]);
        cell.classList.toggle("marked", weekday >= index && weekday - index < streak);
        return cell;
      }));
    }
  };
}

function table(widget) {
  const { type } = widget;
  const list = node("div", "entries");
  const note = node("p", "activity-note");
  const status = node("span", "widget-time");
  const empty = node("p", "empty");
  const checkin = type === "checkin" ? checkinCard() : null;
  const rows = new Map();
  let order = [];
  let ranking, width;
  let announced, sample;
  let initialized = false;
  const syncColumns = () => {
    if (!ranking) return;
    const requested = ranking.rankColumns ?? (ranking.compact ? 2 : 1);
    const size = Math.max(1, Math.floor((width || list.clientWidth) / 145));
    const perColumn = ranking.rankRowsPerColumn || 0;
    const count = Math.max(1, Math.min(requested, size, perColumn ? Math.ceil(order.length / perColumn) : order.length));
    list.style.setProperty("--columns", count);
    list.style.setProperty("--rows", Math.max(perColumn, Math.ceil(order.length / count)));
    list.dataset.order = (ranking.rankLayout ?? (ranking.compact ? "horizontal" : "vertical"));
    list.dataset.columnCount = count;
  };
  const resize = type === "ranking" ? new ResizeObserver(entries => {
    width = entries[0].contentRect.width;
    syncColumns();
  }) : null;
  content.append(status, note);
  if (checkin) content.append(checkin.element);
  content.append(list, empty);
  resize?.observe(list);
  function tick(next) {
    const now = Date.now();
    if (checkin) {
      if (sample && now - sample.at >= (next.checkinDisplaySeconds ?? 3) * 1000) sample = undefined;
      const active = sample ? { ...next, checkin: sample } : next;
      checkin.update(active, now);
      const at = active.checkin?.at;
      if (at && at !== announced) {
        if ((initialized || sample) && active.checkinSound && now - at < 1400) timerChime(active.checkinVolume ?? 50);
        announced = at;
      }
      initialized = true;
    }
    status.hidden = !next.duration || !["poll", "counter"].includes(type);
    if (status.hidden) return;
    const remaining = next.deadline && !next.endedAt ? Math.max(0, next.deadline - now) : next.remaining ?? next.duration * 1000;
    const seconds = Math.ceil(remaining / 1000);
    status.dataset.urgent = String(next.running && seconds <= 10);
    write(status, seconds === 0 ? (type === "poll" ? "Voting closed" : "Time’s up") : clockText(seconds));
  }
  return {
    tick,
    preview(value) { sample = value; tick(current); },
    destroy() { resize?.disconnect(); },
    update(next) {
      list.classList.toggle("compact", type === "ranking" && Boolean(next.compact));
      if (type === "ranking") {
        ranking = next;
        card.dataset.expanded = String((next.rankColumns || 1) > 2);
      }
      const total = next.rows.reduce((sum, item) => sum + item.points, 0);
      const detail = type === "checkin" && !next.checkin ? next.result.join(" · ")
        : type === "poll" && next.pollDisplay !== "percent" ? formatNumber(total) + (total === 1 ? " vote" : " votes") : "";
      note.hidden = !detail;
      write(note, detail);
      empty.hidden = next.rows.length > 0;
      write(empty, type === "checkin" ? "Waiting for check-ins" : type === "counter" ? "All gift targets completed" : "Waiting for rankings");

      const duplicates = new Map();
      const keys = next.rows.map(item => {
        const name = item.key || item.name;
        const occurrence = duplicates.get(name) || 0;
        duplicates.set(name, occurrence + 1);
        return name + "\u0000" + occurrence;
      });
      const rearranging = type === "ranking" && !reducedMotion.matches && keys.some((key, index) => order[index] !== key);
      const positions = new Map();
      if (rearranging) {
        for (const [key, row] of rows) positions.set(key, row.element.getBoundingClientRect());
      }
      const remaining = new Set(keys);
      for (const [key, row] of rows) {
        if (remaining.has(key)) continue;
        row.element.remove();
        rows.delete(key);
      }
      for (const [index, item] of next.rows.entries()) {
        const key = keys[index];
        const row = rows.get(key) || entry(type);
        rows.set(key, row);
        if (list.children[index] !== row.element) list.insertBefore(row.element, list.children[index] || null);
        write(row.name, item.name);
        row.name.title = item.name;
        const place = (next.startRank || 1) + index;
        if (type === "ranking" || type === "checkin") {
          row.element.dataset.place = place;
          const cutoff = next.cutoff > 0 && (next.cutoffType === "score"
            ? item.points < next.cutoff && (index === 0 || next.rows[index - 1].points >= next.cutoff)
            : place === next.cutoff + 1);
          row.element.classList.toggle("cutoff", cutoff);
          if (/^#[a-f0-9]{6}$/i.test(item.color)) {
            row.element.style.setProperty("--row-accent", item.color);
            row.element.dataset.roomColor = "";
          } else {
            row.element.style.removeProperty("--row-accent");
            delete row.element.dataset.roomColor;
          }
          row.name.hidden = Boolean(next.hideRankNames);
          row.value.hidden = Boolean(next.hideRankValues);
          row.avatar.hidden = !next.rankAvatar || next.rankAvatar === "none";
          row.avatar.dataset.size = next.rankAvatar || "none";
          row.element.classList.toggle("has-avatar", !row.avatar.hidden);
          write(row.avatar, initials(item.name));
          write(row.medal, String(place));
          write(row.value, formatNumber(item.points));
        } else if (type === "poll") {
          const option = next.options.indexOf(item.name);
          row.element.style.setProperty("--row-accent", optionColors[(option >= 0 ? option : index) % optionColors.length] || accent(next));
          const ratio = total ? item.points / total : 0;
          const percent = Math.round(ratio * 100) + "%";
          const count = formatNumber(item.points);
          write(row.value, next.pollDisplay === "count" ? count : next.pollDisplay === "percent" ? percent : count + " · " + percent);
          gauge(row.bar, ratio);
        } else {
          write(row.value.firstChild, formatNumber(item.points));
          write(row.target, " / " + formatNumber(item.target));
          row.name.hidden = Boolean(next.hideGiftName);
          row.value.hidden = next.counterDisplay === "bar";
          row.bar.element.hidden = next.counterDisplay === "count";
          const giftValue = item.coinValue ? formatNumber(item.coinValue) + " coins" : "";
          const contributors = (item.contributors || []).map(person => person.name + " ×" + formatNumber(person.points)).join(" · ");
          const detail = [giftValue, contributors].filter(Boolean).join(" · ");
          row.details.hidden = !detail;
          write(row.details, detail);
          gauge(row.bar, item.target ? item.points / item.target : 0);
        }
      }
      order = keys;
      syncColumns();
      if (rearranging) {
        for (const [key, old] of positions) {
          const element = rows.get(key)?.element;
          if (!element) continue;
          element.getAnimations().forEach(animation => animation.cancel());
          const now = element.getBoundingClientRect();
          const dx = old.left - now.left, dy = old.top - now.top;
          if (dx || dy) element.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 325, easing: "ease-out" });
        }
      }
      tick(next);
    }
  };
}

function goal() {
  const hero = node("div", "goal-hero");
  const ring = node("div", "goal-ring");
  const percent = node("strong", "percentage");
  const copy = node("div", "goal-copy");
  const value = node("strong", "goal-number");
  const caption = node("p", "goal-caption");
  ring.append(percent);
  copy.append(value, caption);
  hero.append(ring, copy);
  const board = node("div", "goal-board");
  const goals = new Map();
  content.append(hero, board);
  return {
    update(widget) {
      const item = widget.rows[0];
      const multi = widget.goalMode === "board";
      hero.hidden = multi || !item;
      board.hidden = !multi;
      if (multi) {
        board.dataset.layout = widget.goalLayout || "stacked";
        const enabled = new Set(widget.rows.map(row => row.metric));
        for (const [metric, row] of goals) {
          if (enabled.has(metric)) continue;
          row.element.remove();
          goals.delete(metric);
        }
        for (const goal of widget.rows) {
          let row = goals.get(goal.metric);
          if (!row) {
            row = entry(widget.type);
            row.element.dataset.metric = goal.metric;
            row.element.classList.add("goal-lane");
            board.append(row.element);
            goals.set(goal.metric, row);
          }
          const figure = formatNumber(goal.points) + " / " + formatNumber(goal.target);
          write(row.name, goal.name);
          write(row.value, figure);
          row.element.classList.toggle("complete", goal.points >= goal.target);
          gauge(row.bar, goal.target ? goal.points / goal.target : 0);
        }
        return;
      }
      if (!item) return;
      const fraction = item.target ? item.points / item.target : 0;
      const progress = Math.round(fraction * 100);
      write(percent, formatNumber(progress) + "%");
      ring.dataset.ready = String(fraction > 0);
      ring.style.setProperty("--sweep", (clamp(fraction) * 360) + "deg");
      const formatted = formatNumber(item.points);
      write(value, formatted);
      value.classList.toggle("long", formatted.length > 6);
      write(caption, item.name + " · " + formatNumber(item.target) + " target");
    }
  };
}

let audio;
function timerChime(volume) {
  if (volume <= 0 || !("AudioContext" in window)) return;
  try {
    audio ??= new AudioContext();
    const requestedAt = performance.now();
    audio.resume().then(() => {
      if (audio.state !== "running" || performance.now() - requestedAt > 1200) return;
      const beat = audio.currentTime;
      [660, 880, 1109].forEach((frequency, index) => {
        const tone = audio.createOscillator();
        const envelope = audio.createGain();
        const time = beat + index * .095;
        tone.type = "sine";
        tone.frequency.value = frequency;
        envelope.gain.setValueAtTime(.001, time);
        envelope.gain.exponentialRampToValueAtTime(Math.max(.002, volume * .0014), time + .02);
        envelope.gain.exponentialRampToValueAtTime(.001, time + .22);
        tone.connect(envelope);
        envelope.connect(audio.destination);
        tone.start(time);
        tone.stop(time + .23);
      });
    }).catch(() => {});
  } catch {
    // Preview may use the host browser’s muted playback policy.
  }
}

function timer() {
  const panel = node("div", "timing");
  const clock = node("div", "clock");
  const state = node("div", "timer-state");
  const bar = meter();
  panel.append(clock, state, bar.element);
  content.append(panel);
  let activeDeadline;
  const view = {
    update(widget) {
      const now = Date.now();
      const { timerMode, startedAt, running, deadline, duration, remaining, elapsed, endedAt } = widget;
      const stopwatch = timerMode === "stopwatch";
      const clockMode = timerMode === "clock";
      const advancing = running && (!deadline || now < deadline);
      const expired = Boolean(deadline && deadline <= now && !endedAt);
      const millis = stopwatch ? (elapsed || 0) + (advancing ? now - startedAt : 0)
        : advancing && deadline ? Math.max(0, deadline - now) : expired ? 0 : remaining ?? duration * 1000;
      const seconds = Math.max(0, stopwatch ? Math.floor(millis / 1000) : Math.ceil(millis / 1000));
      const finished = !stopwatch && !clockMode && Boolean(startedAt) && seconds === 0;
      if (advancing) activeDeadline = deadline;
      if (finished && activeDeadline && now >= activeDeadline && widget.finishSound) timerChime(widget.finishVolume ?? 60);
      if (!advancing) activeDeadline = undefined;
      const time = clockMode ? new Date(now).toLocaleTimeString() : finished && widget.finishText ? widget.finishText : clockText(seconds, true);
      write(clock, time);
      clock.dataset.long = String(time.length > 9);
      write(state, clockMode ? "" : advancing ? (stopwatch ? "Elapsed time" : "Time remaining") : startedAt
        ? (seconds || stopwatch ? "Paused" : widget.finishText ? "" : "Time’s up") : "Ready");
      bar.element.hidden = stopwatch || clockMode;
      if (!bar.element.hidden) gauge(bar, millis / Math.max(1000, duration * 1000, deadline && startedAt ? deadline - startedAt : 0));
      const warning = widget.warningSeconds ?? 10;
      panel.classList.toggle("urgent", finished || warning > 0 && !stopwatch && !clockMode && advancing && seconds <= warning);
    }
  };
  return { ...view, tick: view.update };
}

function avatarImage(container, selector, source, className) {
  const current = container.querySelector(selector);
  if (!source) {
    current?.remove();
  } else if (!current || current.getAttribute("src") !== source) {
    const image = node("img", className);
    image.alt = "";
    image.src = source;
    if (current) current.replaceWith(image);
    else container.append(image);
  }
}

function profile() {
  const panel = node("div", "profile");
  const avatar = node("div", "avatar");
  const core = node("div", "avatar-core");
  const initials = node("span");
  initials.setAttribute("aria-hidden", "true");
  const copy = node("div", "profile-text");
  const name = node("h2", "profile-name");
  const subtitle = node("p", "profile-subtitle");
  core.append(initials);
  avatar.append(core);
  copy.append(name, subtitle);
  panel.append(avatar, copy);
  content.append(panel);
  return {
    update(widget) {
      panel.dataset.orientation = widget.profileLayout || "horizontal";
      avatar.dataset.frame = widget.profileFrame || "halo";
      write(name, widget.title);
      write(subtitle, widget.subtitle);
      subtitle.hidden = !widget.subtitle;
      write(initials, Array.from(widget.avatar || widget.title).slice(0, 2).join("").toUpperCase());
      initials.hidden = Boolean(widget.picture);
      avatarImage(core, "img", widget.picture);
      avatarImage(avatar, "img.frame", widget.frame, "frame");
    }
  };
}

function draw(widget) {
  const result = node("div", "draw-result");
  const label = node("p", "winner-label");
  const names = node("p", "winner-names");
  const waiting = node("p", "empty", "Ready to draw");
  let wheel, pointer, plate, raffle, previous, previousDraw;
  if (widget.type === "wheel") {
    plate = node("div", "wheel-graphic");
    const canvas = node("canvas");
    canvas.setAttribute("aria-hidden", "true");
    pointer = node("span", "wheel-pin");
    pointer.setAttribute("aria-hidden", "true");
    plate.append(canvas, pointer);
    content.append(plate);
    wheel = new PrizeWheel(canvas);
  } else {
    raffle = node("div", "raffle-graphic");
    raffle.setAttribute("aria-hidden", "true");
    const cards = node("div", "raffle-cards");
    for (let index = 0; index < 3; index++) cards.append(node("i"));
    raffle.append(cards, node("span", "raffle-clasp", "✦"));
    content.append(raffle);
  }
  result.append(waiting, label, names);
  content.append(result);
  function show(winners, spinning = false) {
    const drawn = !spinning && winners.length > 0;
    result.classList.toggle("active", drawn);
    waiting.hidden = drawn;
    write(waiting, spinning ? "Spinning" : "Ready to draw");
    label.hidden = names.hidden = !drawn;
    write(label, winners.length === 1 ? "Winner" : "Winners");
    write(names, winners.join(" · "));
  }
  return {
    update(next) {
      const latest = next.history.at(-1);
      if (wheel) {
        wheel.configure(next.options, accent(next), next.wheelSkin);
        pointer.dataset.position = next.wheelPointer || "top";
        plate.dataset.skin = next.wheelSkin || "aurora";
      } else raffle.dataset.skin = next.raffleSkin || "chest";
      const drawStamp = JSON.stringify([latest?.at, next.result]);
      const stamp = JSON.stringify([drawStamp, next.options, next.wheelPointer]);
      if (previous === stamp) return;
      const animate = previousDraw !== undefined && previousDraw !== drawStamp && next.result.length > 0 && !reducedMotion.matches;
      previous = stamp;
      previousDraw = drawStamp;
      if (wheel) {
        if (animate) show([], true);
        wheel.land(next.result[0], animate, () => show(next.result), next.wheelPointer, latest?.fast);
      } else {
        if (animate) result.classList.remove("active");
        show(next.result);
        raffle.classList.toggle("drawn", next.result.length > 0);
        if (animate) raffle.animate([{ transform: "scale(.95)" }, { transform: "scale(1.03)" }, { transform: "scale(1)" }], { duration: 400, easing: "ease-out" });
      }
    },
    destroy() { wheel?.destroy(); }
  };
}

function render(payload) {
  const widget = room && payload.show?.hostUsername?.toLowerCase() === room
    ? payload.widgets?.find(item => item.id === id) : null;
  if (current?.type !== widget?.type) {
    view?.destroy?.();
    view = undefined;
    content.replaceChildren();
    effects.clear();
    latestEffect = undefined;
  }
  current = widget;
  card.hidden = !widget || widget.type === "effects";
  const effectsPreview = preview && widget?.type === "effects";
  const soundPreview = preview && widget?.type === "timer" && widget.finishSound;
  const checkinPreview = preview && widget?.type === "checkin";
  previewControls.hidden = !effectsPreview && !soundPreview && !checkinPreview;
  if (preview) for (const button of previewControls.querySelectorAll("button")) {
    button.hidden = button.dataset.effect === "chime" ? !soundPreview
      : button.dataset.effect === "checkin" ? !checkinPreview : !effectsPreview;
  }
  if (!widget) return;
  document.documentElement.style.setProperty("--accent", accent(widget));
  card.style.setProperty("--card-opacity", (widget.opacity ?? 100) / 100);
  if (widget.type === "effects") {
    const effect = widget.effect;
    if (effect && effect.id !== latestEffect && Date.now() - effect.at <= 2200) {
      latestEffect = effect.id;
      effects.play(effect, accent(widget), widget);
    }
    return;
  }
  card.dataset.kind = content.dataset.layout = widget.type;
  write(title, widget.title);
  write(mark, marks[widget.type] || "");
  view ??= ({ timer, goal, profile, raffle: draw, wheel: draw,
    board: () => giftBoard(content), printer: () => labelPrinter(content) }[widget.type] || table)(widget);
  view.update(widget);
}

function connect() {
  const socket = new WebSocket("ws://" + location.host + "/events?" + new URLSearchParams({ widget: id, room }));
  socket.addEventListener("message", event => render(JSON.parse(event.data)));
  socket.addEventListener("close", () => setTimeout(connect, 1500));
}

setInterval(() => {
  if (current?.type === "board") view.update(current);
  else if (current) view?.tick?.(current);
}, 250);
if (id && room) connect();
