import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { roundEndBoundary, viewerIdentity } from "./formats.js";

const pointsOf = item => item.gift.totalValue || item.gift.repeatCount || 0;
const rank = items => items.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
const eligible = show => (show.participants || []).filter(item => item.role === "guest" || !show.participants.some(participant => participant.role === "guest"));

function aggregate(map, key, name, points, coins = 0) {
  const entry = map.get(key) ?? { id: key, name, points: 0, coins: 0, events: 0 };
  entry.points += points;
  entry.coins += coins;
  entry.events++;
  map.set(key, entry);
}

export function reconciliation(show, method) {
  const allocated = new Map(), gifts = (show.gifts ?? []).filter(item => item.scoreable);
  const assigned = eligible(show);
  const byViewer = new Map(), totals = new Map();
  const guestIds = new Set(assigned.map(item => item.id));
  for (const gift of gifts) {
    if (!guestIds.has(gift.participantId)) continue;
    const key = viewerIdentity(gift.sender).key;
    if (key) {
      if (!byViewer.has(key)) byViewer.set(key, []);
      byViewer.get(key).push(gift);
    }
    totals.set(gift.participantId, (totals.get(gift.participantId) || 0) + pointsOf(gift));
  }
  for (const gift of gifts) {
    if (gift.participantId) continue;
    const known = byViewer.get(viewerIdentity(gift.sender).key) ?? [];
    if (["timing", "combined"].includes(method)) {
      const at = Date.parse(gift.receivedAt);
      const nearest = [...new Set(known.filter(event => Math.abs(Date.parse(event.receivedAt) - at) <= 60000).map(event => event.participantId))];
      if (nearest.length === 1) allocated.set(gift.id, [{ guestId: nearest[0], points: pointsOf(gift), method: "timing" }]);
    }
    if (!allocated.has(gift.id) && ["relationship", "combined"].includes(method)) {
      const relationships = new Map();
      for (const item of known) relationships.set(item.participantId, (relationships.get(item.participantId) || 0) + pointsOf(item));
      const total = [...relationships.values()].reduce((sum, item) => sum + item, 0);
      const match = total > 1000 && [...relationships].find(([, points]) => points / total >= .85);
      if (match) allocated.set(gift.id, [{ guestId: match[0], points: pointsOf(gift), method: "relationship" }]);
    }
    if (["equal", "proportional"].includes(method) && totals.size) {
      const total = [...totals.values()].reduce((sum, item) => sum + item, 0);
      const entries = [...totals].map(([guestId, earned]) => ({
        guestId, points: Math.floor(pointsOf(gift) * (method === "equal" ? 1 / totals.size : earned / total)), method
      })).filter(item => item.points > 0);
      if (entries.length) allocated.set(gift.id, entries);
    }
  }
  return [...allocated].flatMap(([giftId, parts]) => parts.map(item => ({ giftId, ...item })));
}

export function summarize(show, adjustments = show.reportAdjustments ?? []) {
  const creators = new Map(), viewers = new Map(), gifts = new Map(), rounds = new Map(), modes = new Map();
  const creatorViewers = new Map(), roundViewers = new Map(), roundCreatorViewers = new Map();
  const people = new Map((show.participants ?? []).map(item => [item.id, item.name]));
  const namedRounds = new Map((show.rounds ?? []).map(item => [item.id, item]));
  for (const round of namedRounds.values()) {
    const mode = round.format?.mode || "standard";
    rounds.set(round.id, { id: round.id, name: "Round " + round.number, points: 0, coins: 0, events: 0 });
    if (!modes.has(mode)) modes.set(mode, { id: mode, name: mode, points: 0, coins: 0, events: 0 });
  }
  const byGift = new Map();
  for (const item of adjustments) {
    if (!byGift.has(item.giftId)) byGift.set(item.giftId, []);
    byGift.get(item.giftId).push(item);
  }
  let total = 0, coins = 0, unassigned = 0, count = 0;
  const details = [];
  for (const event of show.gifts || []) {
    if (!event.scoreable) continue;
    const points = pointsOf(event);
    const coinValue = Number.isFinite(event.gift.totalValue) ? event.gift.totalValue : 0;
    total += points;
    coins += coinValue;
    count++;
    const who = viewerIdentity(event.sender);
    const round = namedRounds.get(event.roundId);
    const roundId = round?.id || "between";
    const mode = round?.format?.mode || "standard";
    const name = event.gift.name || "Gift";
    const viewerKey = who.key || who.name;
    aggregate(viewers, viewerKey, who.name, points, coinValue);
    if (!roundViewers.has(roundId)) roundViewers.set(roundId, new Map());
    aggregate(roundViewers.get(roundId), viewerKey, who.name, points, coinValue);
    aggregate(gifts, event.gift.id || name, name, points, coinValue);
    aggregate(rounds, roundId, round ? "Round " + round.number : "Between rounds", points, coinValue);
    aggregate(modes, mode, mode, points, coinValue);
    const attribute = (id, attributedPoints, attributedCoins) => {
      aggregate(creators, id, people.get(id), attributedPoints, attributedCoins);
      if (!creatorViewers.has(id)) creatorViewers.set(id, new Map());
      aggregate(creatorViewers.get(id), viewerKey, who.name, attributedPoints, attributedCoins);
      if (!roundCreatorViewers.has(roundId)) roundCreatorViewers.set(roundId, new Map());
      const withinRound = roundCreatorViewers.get(roundId);
      if (!withinRound.has(id)) withinRound.set(id, new Map());
      aggregate(withinRound.get(id), viewerKey, who.name, attributedPoints, attributedCoins);
    };
    if (people.has(event.participantId)) {
      attribute(event.participantId, points, coinValue);
    } else {
      let residual = points;
      for (const part of byGift.get(event.id) || []) {
        if (!people.has(part.guestId)) continue;
        const attributedCoins = coinValue ? part.points : 0;
        attribute(part.guestId, part.points, attributedCoins);
        residual -= part.points;
      }
      unassigned += residual;
    }
    details.push([event.receivedAt, who.name, name, points, people.get(event.participantId) || "Unassigned", round?.number ?? "", mode,
      event.assignmentMethod ?? "", coinValue, event.participantId ?? "", roundId]);
  }
  const summary = table => rank([...table.values()]);
  const group = records => Object.fromEntries([...records].map(([id, rows]) => [id, summary(rows)]));
  return {
    id: show.id, title: show.title, host: show.hostUsername, startedAt: show.createdAt, endedAt: show.archivedAt ?? "",
    sessionId: show.streamSessionId, excluded: Boolean(show.reportExcluded), device: show.device || "This computer",
    total, coins, count, unassigned, adjusted: adjustments.reduce((sum, item) => sum + item.points, 0),
    creators: summary(creators), viewers: summary(viewers), gifts: summary(gifts), rounds: summary(rounds), modes: summary(modes),
    details, creatorViewers: group(creatorViewers), roundViewers: group(roundViewers),
    roundCreatorViewers: Object.fromEntries([...roundCreatorViewers].map(([id, byCreator]) => [id, group(byCreator)])),
    adjustments: adjustments.map(item => ({ ...item, guest: people.get(item.guestId) || "Former guest" }))
  };
}

const xml = value => String(value ?? "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").replace(/[&<>"']/g, part =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[part]);

export function workbook(report) {
  const rows = entries => [["Name", "Points", "Events", "Gift coins"], ...entries.map(row => [row.name, row.points, row.events, row.coins ?? ""])];
  const worksheets = [
    ["Session", [["Room", "Started", "Ended", "Points", "Gift events", "Unassigned", "Adjusted", "Gift coins"], [report.host, report.startedAt, report.endedAt, report.total, report.count, report.unassigned, report.adjusted, report.coins]]],
    ["Gifts", [["Time UTC", "Viewer", "Gift", "Points", "Guest", "Round", "Mode", "Assignment", "Gift coins"], ...report.details.map(row => row.slice(0, 9))]],
    ["Creators", rows(report.creators)], ["Top gifters", rows(report.viewers)], ["Rounds", rows(report.rounds)], ["Modes", rows(report.modes)],
    ["Round gifters", [["Round", "Viewer", "Points", "Events", "Gift coins"], ...report.rounds.flatMap(round =>
      (report.roundViewers?.[round.id] || []).map(item => [round.name, item.name, item.points, item.events, item.coins]))]],
    ["Adjustments", [["Gift record", "Guest", "Points", "Method"], ...report.adjustments.map(item => [item.giftId, item.guest, item.points, item.method])]]
  ];
  const spreadsheets = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const packageRelationships = "http://schemas.openxmlformats.org/package/2006/relationships";
  const content = {};
  content["[Content_Types].xml"] = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    worksheets.map((_, index) => '<Override PartName="/xl/worksheets/sheet' + (index + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join("") + '</Types>';
  content["_rels/.rels"] = '<Relationships xmlns="' + packageRelationships + '"><Relationship Id="rId1" Type="' + relationships + '/officeDocument" Target="xl/workbook.xml"/></Relationships>';
  content["xl/workbook.xml"] = '<workbook xmlns="' + spreadsheets + '" xmlns:r="' + relationships + '"><sheets>' +
    worksheets.map(([name], index) => '<sheet name="' + xml(name) + '" sheetId="' + (index + 1) + '" r:id="rId' + (index + 1) + '"/>').join("") + '</sheets></workbook>';
  content["xl/_rels/workbook.xml.rels"] = '<Relationships xmlns="' + packageRelationships + '">' +
    worksheets.map((_, index) => '<Relationship Id="rId' + (index + 1) + '" Type="' + relationships + '/worksheet" Target="worksheets/sheet' + (index + 1) + '.xml"/>').join("") + '</Relationships>';
  for (const [index, [, data]] of worksheets.entries()) {
    content["xl/worksheets/sheet" + (index + 1) + ".xml"] = '<worksheet xmlns="' + spreadsheets + '"><sheetData>' + data.map(row =>
      "<row>" + row.map(value => typeof value === "number" && Number.isFinite(value) ? "<c><v>" + value + "</v></c>" :
        '<c t="inlineStr"><is><t xml:space="preserve">' + xml(value) + "</t></is></c>").join("") + "</row>"
    ).join("") + "</sheetData></worksheet>";
  }
  return zipSync(Object.fromEntries(Object.entries(content).map(([key, value]) => [key, strToU8(value)])));
}

export function sessionBundle(show, device) {
  const { id, title, hostUsername, streamSessionId, participants, gifts, rounds, createdAt, archivedAt } = show;
  return { type: "scorekeeper-session", version: 1, device, show: { id, title, hostUsername, streamSessionId, participants, gifts, rounds, createdAt, archivedAt } };
}

export function importedSession(input) {
  const show = input?.show;
  if (input?.type !== "scorekeeper-session" || input.version !== 1 || typeof show?.id !== "string" ||
      typeof show.streamSessionId !== "string" || !show.streamSessionId || !Number.isFinite(Date.parse(show.createdAt)) ||
      !Array.isArray(show.participants) || !Array.isArray(show.gifts) || !Array.isArray(show.rounds)) {
    throw new Error("This is not a valid Scorekeeper session bundle.");
  }
  const trim = (value, limit = 120) => String(value ?? "").slice(0, limit);
  const participants = show.participants.filter(item => item && typeof item.id === "string").map(item => ({
    id: trim(item.id), name: trim(item.name), handle: trim(item.handle), role: item.role === "host" ? "host" : "guest"
  }));
  const rounds = show.rounds.filter(item => item && typeof item.id === "string" && Number.isInteger(item.number))
    .map(item => ({ id: trim(item.id), number: item.number, format: { mode: trim(item.format?.mode ?? "standard", 24) } }));
  const gifts = show.gifts.filter(item => item?.gift && typeof item.id === "string" && Number.isFinite(Date.parse(item.receivedAt))).map(item => ({
    id: trim(item.id), receivedAt: new Date(item.receivedAt).toISOString(),
    participantId: item.participantId ? trim(item.participantId) : null, roundId: item.roundId ? trim(item.roundId) : null,
    assignmentMethod: trim(item.assignmentMethod, 32), scoreable: Boolean(item.scoreable),
    sender: { userId: trim(item.sender?.userId), handle: trim(item.sender?.handle), name: trim(item.sender?.name) },
    gift: { id: trim(item.gift.id), name: trim(item.gift.name),
      totalValue: Number.isFinite(item.gift.totalValue) ? Math.max(0, item.gift.totalValue) : 0,
      repeatCount: Number.isInteger(item.gift.repeatCount) ? Math.max(0, item.gift.repeatCount) : 0 }
  }));
  return {
    id: "imported-" + createHash("sha256").update(show.id).digest("hex").slice(0, 24), sourceId: trim(show.id), title: trim(show.title) || "Imported show",
    hostUsername: trim(show.hostUsername, 64), streamSessionId: trim(show.streamSessionId),
    device: trim(input.device, 64) || "Imported device", createdAt: new Date(show.createdAt).toISOString(),
    archivedAt: Number.isFinite(Date.parse(show.archivedAt)) ? new Date(show.archivedAt).toISOString() : "",
    participants, rounds, gifts
  };
}

export class SessionHistory {
  constructor(directory) {
    this.directory = directory;
    this.queue = Promise.resolve();
  }

  async initialize() {
    await mkdir(this.directory, { recursive: true });
  }

  file(id) {
    if (!/^[\w.-]{1,100}$/.test(id) || id === "." || id === "..") throw new Error("Invalid session ID.");
    return path.join(this.directory, id + ".json");
  }

  async read(id) {
    return JSON.parse(await readFile(this.file(id), "utf8"));
  }

  save(show) {
    const file = this.file(show.id);
    const content = JSON.stringify(show);
    this.queue = this.queue.catch(() => {}).then(async () => {
      await writeFile(file + ".tmp", content, "utf8");
      await rename(file + ".tmp", file);
    });
    return this.queue;
  }

  async list() {
    const files = (await readdir(this.directory)).filter(name => name.endsWith(".json"));
    const archived = await Promise.all(files.map(file => this.read(file.slice(0, -5)).catch(error => {
      if (error.code !== "ENOENT") console.error("Could not read archived session", error.message);
      return null;
    })));
    return archived.filter(Boolean);
  }

  async createArchive(show, now = Date.now()) {
    if (!show.streamSessionId) return;
    const rounds = (show.rounds || []).map(round => round.endedAt ? round : {
      ...round, endedAt: new Date(Math.min(now, roundEndBoundary(round))).toISOString()
    });
    await this.save({ ...show, rounds, archivedAt: new Date(now).toISOString() });
  }

  async importBundle(input, currentId) {
    const show = importedSession(input);
    const archived = await this.list();
    if (show.sourceId === currentId || archived.some(item => item.id === show.id || item.id === show.sourceId || item.sourceId === show.sourceId)) {
      throw new Error("That recording is already in the session library.");
    }
    await this.save(show);
    return show.id;
  }

  async recoverLegacyLedgers(ledgerDirectory, activeId) {
    const [records, archives] = await Promise.all([readdir(ledgerDirectory), readdir(this.directory)]);
    const existing = new Set(archives);
    for (const file of records.filter(name => /^\d{4}-.*\.jsonl$/.test(name))) {
      const id = file.slice(0, -6);
      if (id === activeId || existing.has(id + ".json")) continue;
      try {
        const content = await readFile(path.join(ledgerDirectory, file), "utf8");
        const gifts = new Map(), participants = new Map();
        for (const row of content.split("\n")) {
          if (!row) continue;
          let normalized;
          try { ({ normalized } = JSON.parse(row)); } catch { continue; }
          if (!normalized?.id || !normalized.gift || !Number.isFinite(Date.parse(normalized.receivedAt))) continue;
          gifts.set(normalized.id, normalized);
          if (normalized.participantId && !participants.has(normalized.participantId)) {
            const identified = String(normalized.assignmentMethod).startsWith("recipient-") && normalized.recipient?.name;
            participants.set(normalized.participantId, { id: normalized.participantId,
              name: identified || "Recorded guest " + (participants.size + 1), role: "guest" });
          }
        }
        const events = [...gifts.values()].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
        if (events.length) await this.save({
          id, title: "Recovered ledger · " + events.at(-1).receivedAt.slice(0, 10), hostUsername: "",
          streamSessionId: "legacy-" + id, createdAt: events.at(-1).receivedAt,
          archivedAt: events[0].receivedAt, device: "Legacy gift ledger", rounds: [], gifts: events, participants: [...participants.values()]
        });
      } catch (error) {
        console.error("Could not recover a historical gift ledger", error.message);
      }
    }
  }
}
