import { randomUUID } from "node:crypto";
import { integer, label } from "./formats.js";

const MAX_BOARD_PAGES = 12;
const MAX_BOARD_TILES = 144;
const MAX_PENDING_LABELS = 100;
const PRINTER_EVENTS = ["gift", "follow", "chat"];
const giftKey = name => "gift:" + name.toLowerCase();

function parseTiles(text, capacity) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > MAX_BOARD_TILES) throw new Error("Enter 1 to 144 gift tiles.");
  const tiles = lines.map(line => {
    const [giftText, name, pageText, icon, performer] = line.split("|").map(value => value.trim());
    const gift = label(giftText, 80);
    if (!gift) throw new Error("Each tile needs a gift name.");
    const page = pageText ? integer(pageText, null, 1, MAX_BOARD_PAGES) : null;
    if (pageText && !page) throw new Error("Tile pages must be between 1 and 12.");
    return { gift, name: label(name, 50) || gift, page, icon: label(icon, 16), performer: label(performer, 64) };
  });
  const used = Array(MAX_BOARD_PAGES + 1).fill(0);
  for (const tile of tiles) {
    if (!tile.page) continue;
    if (++used[tile.page] > capacity) throw new Error("Page " + tile.page + " has more tiles than its grid can hold.");
  }
  let available = 1;
  for (const tile of tiles) {
    if (tile.page) continue;
    while (available <= MAX_BOARD_PAGES && used[available] >= capacity) available++;
    if (available > MAX_BOARD_PAGES) throw new Error("Increase grid size or remove tiles to fit 12 pages.");
    tile.page = available;
    used[available]++;
  }
  return tiles;
}

export function validateSupplement(input) {
  if (input.type === "board") {
    const boardColumns = integer(input.boardColumns, 4, 2, 8);
    const boardRows = integer(input.boardRows, 3, 1, 6);
    const boardTiles = String(input.boardTiles ?? "").trim();
    return {
      boardColumns, boardRows, boardTiles,
      boardDefinitions: parseTiles(boardTiles, boardColumns * boardRows),
      boardMetric: ["coins", "round-points"].includes(input.boardMetric) ? input.boardMetric : "gifts",
      boardCycle: integer(input.boardCycle, 0, 0, 7200)
    };
  }
  if (input.type === "printer") {
    const selected = input.printerEvents ?? ["gift", "follow"];
    const events = Array.isArray(selected) ? selected : String(selected).split(/[\s,]+/);
    const printerEvents = PRINTER_EVENTS.filter(type => events.includes(type));
    if (!printerEvents.length) throw new Error("Select at least one event to print.");
    return {
      printerEvents,
      printerStyle: input.printerStyle === "color" ? "color" : "mono",
      printerHeight: integer(input.printerHeight, 74, 25, 100),
      printerTape: integer(input.printerTape, 8, 2, 25),
      printerMinCoins: integer(input.printerMinCoins, 0, 0, 1_000_000)
    };
  }
  return {};
}

function boardPages(widget) {
  return Math.max(1, ...widget.boardDefinitions.map(tile => tile.page));
}

function pageAt(widget, now, pages) {
  const run = widget.run;
  const through = Math.min(now, run.endedAt ?? run.deadline ?? now);
  const anchor = run.boardPageAt ?? run.startedAt ?? through;
  const steps = widget.boardCycle ? Math.floor(Math.max(0, through - anchor) / (widget.boardCycle * 1000)) : 0;
  return ((run.boardPage ?? 0) + steps) % pages;
}

function print(widget, entries) {
  const run = widget.run;
  run.printerLabels = [...(run.printerLabels ?? []), ...entries].slice(-widget.printerTape);
}

export function controlSupplement(widget, action, now) {
  const run = widget.run;
  if (widget.type === "board" && ["start", "board-previous", "board-next"].includes(action)) {
    const pages = boardPages(widget);
    const page = pageAt(widget, now, pages);
    if (action === "start") {
      if (!run.startedAt || run.endedAt) {
        run.boardPage = page;
        run.boardPageAt = now;
      }
      return false;
    }
    run.boardPage = (page + pages + (action === "board-next" ? 1 : -1)) % pages;
    run.boardPageAt = now;
    return true;
  }
  if (widget.type !== "printer") return false;
  if (action === "printer-clear") {
    run.printerLabels = [];
  } else if (action === "print-next") {
    if (!run.printerQueue?.length) throw new Error("No live events are queued to print.");
    print(widget, run.printerQueue.splice(0, 1));
  } else if (action === "print-continuous") {
    run.printerContinuous = !run.printerContinuous;
    if (run.printerContinuous) {
      print(widget, run.printerQueue ?? []);
      run.printerQueue = [];
    }
  } else {
    return false;
  }
  return true;
}

export function recordSupplement(widget, event) {
  const run = widget.run;
  const { type, text, at, count, points, viewer } = event;
  if (widget.type === "board" && type === "gift") {
    const key = giftKey(text);
    if (!widget.boardDefinitions.some(tile => giftKey(tile.gift) === key)) return;
    run.boardGifts ??= {};
    const tally = run.boardGifts[key] ??= { count: 0, coins: 0 };
    tally.count += count;
    tally.coins += points;
    tally.at = at;
  }
  if (widget.type !== "printer" || !widget.printerEvents.includes(type)) return;
  if (type === "gift" && points < widget.printerMinCoins) return;
  const entry = {
    id: randomUUID(), type, at, name: label(viewer.name, 80), text: label(text, 240),
    ...(type === "gift" ? { count, points } : {})
  };
  if (run.printerContinuous) {
    print(widget, [entry]);
  } else {
    run.printerQueue ??= [];
    run.printerQueue.push(entry);
    if (run.printerQueue.length > MAX_PENDING_LABELS) run.printerQueue.shift();
  }
}

function roundGiftTotals(gifts, round, keys) {
  const totals = new Map();
  if (!round) return totals;
  for (const event of gifts) {
    if (!event.scoreable || event.roundId !== round.id || !event.gift?.name) continue;
    const key = giftKey(event.gift.name);
    if (!keys.has(key)) continue;
    const points = event.gift.totalValue || 0;
    const tally = totals.get(key) ?? { total: 0, recipients: new Map() };
    tally.total += points;
    if (event.participantId) {
      tally.recipients.set(event.participantId, (tally.recipients.get(event.participantId) ?? 0) + points);
    }
    totals.set(key, tally);
  }
  return totals;
}

function performerId(performer, participants) {
  const query = performer.replace(/^@/, "").toLowerCase();
  const byHandle = participants.find(person => person.handle?.toLowerCase() === query);
  if (byHandle) return byHandle.id;
  const byName = participants.filter(person => person.name?.toLowerCase() === query);
  return byName.length === 1 ? byName[0].id : null;
}

export function supplementSnapshot(widget, now, showSnapshot) {
  const run = widget.run;
  if (widget.type === "board") {
    const { rounds, gifts, participants } = showSnapshot.show;
    const definitions = widget.boardDefinitions;
    const pages = boardPages(widget);
    const latestRound = rounds.at(-1);
    const keys = new Set(definitions.map(tile => giftKey(tile.gift)));
    const totals = widget.boardMetric === "round-points" ? roundGiftTotals(gifts, latestRound, keys) : new Map();
    const tiles = definitions.map(tile => {
      const key = giftKey(tile.gift);
      const tally = run.boardGifts?.[key];
      const totalsForGift = totals.get(key);
      const performer = tile.performer ? performerId(tile.performer, participants) : null;
      const roundPoints = tile.performer ? totalsForGift?.recipients.get(performer) : totalsForGift?.total;
      const points = widget.boardMetric === "round-points" ? roundPoints ?? 0 :
        widget.boardMetric === "coins" ? tally?.coins ?? 0 : tally?.count ?? 0;
      return { ...tile, points, at: tally?.at ?? null };
    });
    const page = pageAt(widget, now, pages) + 1;
    return {
      board: { page, pages, anchorPage: (run.boardPage ?? 0) + 1, anchorAt: run.boardPageAt ?? run.startedAt, tiles },
      rows: tiles.filter(tile => tile.page === page).map(({ name, points }) => ({ name, points }))
    };
  }
  if (widget.type === "printer") {
    return { printer: { queued: run.printerQueue?.length ?? 0, labels: (run.printerLabels ?? []).slice(-widget.printerTape), continuous: Boolean(run.printerContinuous) } };
  }
  return {};
}
