import { usefulName } from "./guests.js";
import { captureGift, createStudio } from "./studio.js";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { calculateScores, csvForShow, extractRecipient, inferParticipantId } from "./gifts.js";
import { ReportStore } from "./report-store.js";

const STREAK_WINDOW_MS = 30_000;

function giftCorrelationKey(event) {
  const sender = event.sender?.userId || event.sender?.handle || event.sender?.name || "unknown";
  const recipient = event.recipient?.userId || event.recipient?.name ||
    (event.assignmentMethod === "active-dancer" ? "unassigned" : event.participantId || "unassigned");
  return `${sender}|${event.gift?.id || event.gift?.name || "unknown"}|${recipient}`.toLowerCase();
}

function isNearbyStreak(left, right) {
  if (left.gift?.giftType !== 1 || right.gift?.giftType !== 1) return false;
  const elapsed = Math.abs(new Date(left.receivedAt).getTime() - new Date(right.receivedAt).getTime());
  return elapsed <= STREAK_WINDOW_MS && giftCorrelationKey(left) === giftCorrelationKey(right);
}

function collapseCompletedStreakUpdates(gifts) {
  const kept = [];
  let removed = 0;
  for (const event of gifts) {
    if (!event.scoreable && kept.some(candidate => candidate.scoreable && isNearbyStreak(candidate, event))) {
      removed++;
      continue;
    }
    kept.push(event);
  }
  return { gifts: kept, removed };
}

export class ShowStore {
  constructor(dataDirectory) {
    this.dataDirectory = dataDirectory;
    this.statePath = path.join(dataDirectory, "active-show.json");
    this.routingPath = path.join(dataDirectory, "routing.json");
    this.giftNamesPath = path.join(dataDirectory, "gift-names.json");
    this.show = null;
    this.routingRules = {};
    this.giftNames = [];
    this.writeQueue = Promise.resolve();
    this.reports = null;
  }

  async initialize() {
    await mkdir(this.dataDirectory, { recursive: true });
    this.reports = new ReportStore(this.dataDirectory);
    try {
      this.routingRules = JSON.parse(await readFile(this.routingPath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.routingRules = {};
    }
    try {
      this.giftNames = JSON.parse(await readFile(this.giftNamesPath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.giftNames = [];
    }
    try {
      this.show = JSON.parse(await readFile(this.statePath, "utf8"));
      let migrated = 0;
      try {
        const ledgerPath = path.join(this.dataDirectory, `${this.show.id}.jsonl`);
        const records = (await readFile(ledgerPath, "utf8"))
          .split("\n")
          .filter(Boolean)
          .map(line => JSON.parse(line));
        const rawByEventId = new Map(records.map(record => [record.normalized?.id, record.raw]));
        for (const event of this.show.gifts || []) {
          if (event.recipient?.userId || event.recipient?.name) continue;
          const raw = rawByEventId.get(event.id);
          if (!raw) continue;
          const recipient = extractRecipient(raw);
          if (recipient.userId || recipient.name) {
            event.recipient = recipient;
            migrated++;
          }
        }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      const collapsed = collapseCompletedStreakUpdates(this.show.gifts || []);
      this.show.gifts = collapsed.gifts;
      if (this.show.activeDancerId && !this.show.participants.some(item => item.id === this.show.activeDancerId && item.role === "guest")) {
        this.show.activeDancerId = null;
        migrated++;
      }
      const duplicateHostsRemoved = this.removeDuplicateHostGuests();
      const hostGiftsMoved = this.moveHostGiftsToUnassigned();
      const detectedRecipients = this.show.gifts
        .map(event => event.recipient)
        .filter(recipient => recipient && ((recipient.userId && recipient.userId !== "0") || recipient.name))
        .map(recipient => ({
          userId: recipient.userId === "0" ? "" : recipient.userId,
          name: recipient.name,
          source: "gift-recipient"
        }));
      if (detectedRecipients.length) {
        await this.upsertDiscoveredParticipants(detectedRecipients);
      } else if (collapsed.removed || migrated || hostGiftsMoved || duplicateHostsRemoved) {
        await this.persist();
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.show = this.createShow({ title: "Untitled show", hostUsername: "" });
      await this.persist();
    }
    this.show.studio ??= createStudio();
    let seeded = false;
    for (const event of this.show?.gifts || []) {
      if (this.rememberGiftName(event.gift?.name)) seeded = true;
    }
    if (seeded) await this.persistGiftNames();
    await this.applyRoutingRules();
    // Import the current show into SQLite when upgrading an existing installation.
    await this.persist();
    return this.snapshot();
  }

  createShow({ title, hostUsername }) {
    const cleanHost = String(hostUsername || "").trim().replace(/^@/, "");
    return {
      id: `${new Date().toISOString().replaceAll(":", "-")}-${crypto.randomUUID().slice(0, 8)}`,
      title: String(title || "Untitled show").trim() || "Untitled show",
      hostUsername: cleanHost,
      createdAt: new Date().toISOString(),
      streamSessionId: "",
      segments: [],
      studio: createStudio(this.show?.studio),
      activeDancerId: null,
      scoreEpoch: 0,
      participants: cleanHost ? [{
        id: crypto.randomUUID(),
        name: cleanHost,
        handle: cleanHost,
        tiktokUserId: "",
        role: "host"
      }] : [],
      gifts: []
    };
  }

  sessionTitle(hostUsername, at = new Date()) {
    const host = hostUsername ? `@${hostUsername}` : "Show";
    const when = at.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return `${host} · ${when}`;
  }

  bindSessionIdentity(hostUsername) {
    const cleanHost = String(hostUsername || "").trim().replace(/^@/, "");
    if (cleanHost) this.show.hostUsername = cleanHost;
    if (!this.show.title || this.show.title === "Untitled show") {
      this.show.title = this.sessionTitle(cleanHost || this.show.hostUsername);
      this.show.createdAt = new Date().toISOString();
    }
    if (!cleanHost) return;
    const host = this.show.participants.find(participant => participant.role === "host");
    if (!host) {
      this.show.participants.unshift({
        id: crypto.randomUUID(),
        name: cleanHost,
        handle: cleanHost,
        tiktokUserId: "",
        role: "host"
      });
      return;
    }
    if (!host.handle) host.handle = cleanHost;
    if (!host.name) host.name = cleanHost;
  }

  async beginStreamSession({ roomId, streamId, hostUsername }) {
    const sessionId = String(roomId || "").trim();
    if (!sessionId) return this.snapshot();
    const segmentId = String(streamId || "").trim();
    const cleanHost = String(hostUsername || "").trim().replace(/^@/, "");
    if (!Array.isArray(this.show.segments)) this.show.segments = [];

    let changed = false;
    if (this.show.streamSessionId !== sessionId) {
      if (this.show.streamSessionId) {
        this.show = this.createShow({
          title: this.sessionTitle(cleanHost),
          hostUsername: cleanHost
        });
      } else {
        this.bindSessionIdentity(cleanHost);
      }
      this.show.streamSessionId = sessionId;
      this.show.segments = [];
      changed = true;
    }

    if (segmentId && segmentId !== "0" && !this.show.segments.some(segment => segment.id === segmentId)) {
      this.show.segments.push({ id: segmentId, startedAt: new Date().toISOString() });
      changed = true;
    }

    if (changed) await this.persist();
    return this.snapshot();
  }

  async newShow(input) {
    this.show = this.createShow(input);
    await this.persist();
    return this.snapshot();
  }

  async resetScores() {
    this.show.scoreEpoch = (this.show.scoreEpoch || 0) + 1;
    this.show.scoreResetAt = new Date().toISOString();
    await this.persist();
    return this.snapshot();
  }

  resolveRuleGuest(guest) {
    const multiGuest = this.show?.participants.some(item => item.role === "guest");
    return this.show?.participants.find(item => {
      if (multiGuest && item.role === "host") return false;
      return (guest.handle && item.handle?.toLowerCase() === guest.handle.toLowerCase()) ||
        (guest.name && item.name?.toLowerCase() === guest.name.toLowerCase());
    });
  }

  moveHostGiftsToUnassigned() {
    if (!this.show?.participants.some(item => item.role === "guest")) return 0;
    const hostIds = new Set(this.show.participants.filter(item => item.role === "host").map(item => item.id));
    let moved = 0;
    for (const event of this.show.gifts) {
      if (!hostIds.has(event.participantId)) continue;
      event.participantId = null;
      event.assignmentMethod = "unassigned";
      moved++;
    }
    return moved;
  }

  removeDuplicateHostGuests() {
    const host = this.show?.participants.find(item => item.role === "host");
    if (!host) return 0;
    const duplicates = this.show.participants.filter(item => item.role === "guest" &&
      ((host.tiktokUserId && item.tiktokUserId === host.tiktokUserId) ||
        (host.handle && item.handle?.toLowerCase() === host.handle.toLowerCase())));
    if (!duplicates.length) return 0;
    const duplicateIds = new Set(duplicates.map(item => item.id));
    this.show.participants = this.show.participants.filter(item => !duplicateIds.has(item.id));
    if (duplicateIds.has(this.show.activeDancerId)) this.show.activeDancerId = null;
    for (const event of this.show.gifts) {
      if (!duplicateIds.has(event.participantId)) continue;
      event.participantId = null;
      event.assignmentMethod = "unassigned";
    }
    return duplicates.length;
  }

  routeEvents(events) {
    let routed = 0;
    for (const event of events) {
      if (["manual","studio"].includes(event.assignmentMethod)) continue;
      const rule = this.routingRules[String(event.gift?.name || "").toLowerCase()];
      if (!rule) continue;
      const participant = this.resolveRuleGuest(rule.guest);
      if (!participant) continue;
      if (event.participantId !== participant.id || event.assignmentMethod !== "rule") {
        event.participantId = participant.id;
        event.assignmentMethod = "rule";
        routed++;
      }
    }
    return routed;
  }

  async applyRoutingRules() {
    if (!this.show) return false;
    const routed = this.routeEvents(this.show.gifts);
    if (routed) await this.persist();
    return routed > 0;
  }

  async setRoutingRule(giftName, participant) {
    const cleanGift = String(giftName || "").trim();
    if (!cleanGift) throw new Error("Enter a gift name.");
    if (!participant) throw new Error("Choose a guest to receive this gift.");
    if (participant.role === "host" && this.show.participants.some(item => item.role === "guest")) throw new Error("The host cannot receive routed gifts in a multi-guest show.");
    this.routingRules[cleanGift.toLowerCase()] = {
      giftName: cleanGift,
      guest: { name: String(participant.name || ""), handle: String(participant.handle || "") }
    };
    await this.persistRouting();
    await this.applyRoutingRules();
    return this.snapshot();
  }

  async removeRoutingRule(giftName) {
    delete this.routingRules[String(giftName || "").toLowerCase()];
    await this.persistRouting();
    return this.snapshot();
  }

  rememberGiftName(name) {
    const clean = String(name || "").trim();
    if (!clean || this.giftNames.includes(clean)) return false;
    this.giftNames.push(clean);
    return true;
  }

  async persistGiftNames() {
    const temporaryPath = `${this.giftNamesPath}.tmp`;
    await writeFile(temporaryPath, JSON.stringify([...this.giftNames].sort(), null, 2), "utf8");
    await rename(temporaryPath, this.giftNamesPath);
  }

  async persistRouting() {
    const temporaryPath = `${this.routingPath}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(this.routingRules, null, 2), "utf8");
    await rename(temporaryPath, this.routingPath);
  }

  async addParticipant(input) {
    const participant = {
      id: crypto.randomUUID(),
      name: String(input.name || input.handle || "Guest").trim(),
      handle: String(input.handle || "").trim().replace(/^@/, ""),
      tiktokUserId: String(input.tiktokUserId || "").trim(),
      role: "guest"
    };
    this.show.participants.push(participant);
    this.moveHostGiftsToUnassigned();
    await this.persist();
    return this.snapshot();
  }

  async updateHost(input) {
    const host = this.show.participants.find(item => item.role === "host");
    if (!host) return this.snapshot();
    if (input.name) host.name = String(input.name);
    if (input.handle) host.handle = String(input.handle).replace(/^@/, "");
    if (input.userId) host.tiktokUserId = String(input.userId);
    host.discoverySource = input.source || host.discoverySource;
    this.removeDuplicateHostGuests();
    this.moveHostGiftsToUnassigned();
    await this.persist();
    return this.snapshot();
  }

  async upsertDiscoveredParticipants(users) {
    let added = 0;
    let updated = 0;
    for (const input of users) {
      const userId = String(input.userId || "");
      const handle = String(input.handle || "").replace(/^@/, "");
      let participant = this.show.participants.find(item =>
        (userId && item.tiktokUserId === userId) ||
        (handle && item.handle?.toLowerCase() === handle.toLowerCase())
      );
      if (!participant) {
        participant = {
          id: crypto.randomUUID(),
          name: String(input.name || handle || `TikTok guest ${userId.slice(-6)}`),
          handle,
          tiktokUserId: userId,
          linkMicId: String(input.linkMicId || ""),
          role: "guest",
          discoverySource: String(input.source || "automatic")
        };
        this.show.participants.push(participant);
        added++;
      } else {
        if (usefulName(input) || !participant.name || /^TikTok guest /.test(participant.name)) {
          participant.name = String(input.name || handle || participant.name);
        }
        if (handle) participant.handle = handle;
        if (userId) participant.tiktokUserId = userId;
        if (input.linkMicId) participant.linkMicId = String(input.linkMicId);
        participant.discoverySource = String(input.source || participant.discoverySource || "automatic");
        updated++;
      }
    }
    const hostGiftsMoved = this.moveHostGiftsToUnassigned();
    let reassigned = 0;
    for (const event of this.show.gifts) {
      if (event.participantId || (!event.recipient?.userId && !event.recipient?.name)) continue;
      const assignment = inferParticipantId({
        toMemberId: event.recipient.userId,
        toMemberNickname: event.recipient.name
      }, this.show.participants);
      if (assignment.participantId) {
        event.participantId = assignment.participantId;
        event.assignmentMethod = assignment.method;
        reassigned++;
      }
    }
    const routed = this.routeEvents(this.show.gifts);
    if (added || updated || reassigned || routed || hostGiftsMoved) await this.persist();
    return { added, updated: updated + routed, reassigned, snapshot: this.snapshot() };
  }

  async removeParticipant(participantId) {
    this.show.participants = this.show.participants.filter(item => item.id !== participantId);
    if (this.show.activeDancerId === participantId) this.show.activeDancerId = null;
    for (const event of this.show.gifts) {
      if (event.participantId === participantId) {
        event.participantId = null;
        event.assignmentMethod = "participant-removed";
      }
    }
    await this.persist();
    return this.snapshot();
  }

  async recordGift(normalized, raw) {
    if (this.show.participants.some(item => item.role === "guest") &&
      this.show.participants.some(item => item.role === "host" && item.id === normalized.participantId)) {
      normalized.participantId = null;
      normalized.assignmentMethod = "unassigned";
    }
    const duplicateIndex = normalized.sourceMessageId
      ? this.show.gifts.findIndex(event => event.sourceMessageId === normalized.sourceMessageId)
      : -1;
    const pendingStreakIndex = normalized.gift?.giftType === 1
      ? this.show.gifts.findIndex(event => !event.scoreable && isNearbyStreak(event, normalized))
      : -1;
    const existingIndex = duplicateIndex >= 0 ? duplicateIndex : pendingStreakIndex;
    const existing = this.show.gifts[existingIndex];
    if (existingIndex >= 0) {
      if (existing.scoreable && !normalized.scoreable) return this.snapshot();
      normalized.id = existing.id;
      normalized.scoreEpoch = existing.scoreEpoch ?? 0;
      if (existing.assignmentMethod === "manual" || (!normalized.participantId && existing.assignmentMethod === "active-dancer")) {
        normalized.participantId = existing.participantId;
        normalized.assignmentMethod = existing.assignmentMethod;
      }
      this.show.gifts.splice(existingIndex, 1);
    }
    normalized.scoreEpoch ??= this.show.scoreEpoch || 0;
    const rule = this.routingRules[String(normalized.gift?.name || "").toLowerCase()];
    if (rule && normalized.assignmentMethod !== "manual") {
      const routedTo = this.resolveRuleGuest(rule.guest);
      if (routedTo) {
        normalized.participantId = routedTo.id;
        normalized.assignmentMethod = "rule";
      }
    }
    if (!normalized.participantId && normalized.assignmentMethod !== "manual") {
      const dancer = this.show.participants.find(item => item.id === this.show.activeDancerId && item.role === "guest");
      if (dancer) {
        normalized.participantId = dancer.id;
        normalized.assignmentMethod = "active-dancer";
      }
    }
    captureGift(this.show, normalized, existing);
    this.show.gifts.unshift(normalized);
    const learnedGiftName = this.rememberGiftName(normalized.gift?.name);
    const ledgerPath = path.join(this.dataDirectory, `${this.show.id}.jsonl`);
    const ledgerRecord = JSON.stringify({ normalized, raw }) + "\n";
    this.writeQueue = this.writeQueue.then(async () => {
      await appendFile(ledgerPath, ledgerRecord, "utf8");
      if (learnedGiftName) await this.persistGiftNames();
      await this.persistNow();
    });
    await this.writeQueue;
    return this.snapshot();
  }

  async assignGift(eventId, participantId) {
    return this.assignGifts([eventId], participantId);
  }

  async setActiveDancer(participantId) {
    if (participantId !== null && participantId !== "" &&
      !this.show.participants.some(item => item.id === participantId && item.role === "guest")) {
      throw new Error("Choose a guest to be the active dancer.");
    }
    const previous = this.show.activeDancerId || null;
    this.show.activeDancerId = participantId || null;
    try {
      await this.persist();
    } catch (error) {
      this.show.activeDancerId = previous;
      throw error;
    }
    return this.snapshot();
  }

  async assignGifts(eventIds, participantId) {
    if (!Array.isArray(eventIds) || !eventIds.length || eventIds.length > 300 ||
      eventIds.some(id => typeof id !== "string" || !id)) throw new Error("Select 1 to 300 gift events.");
    const ids = new Set(eventIds);
    if (ids.size !== eventIds.length) throw new Error("Duplicate gift events were selected.");
    const events = eventIds.map(id => this.show.gifts.find(item => item.id === id));
    if (events.some(event => !event)) throw new Error("A selected gift event was not found. Refresh the list and try again.");
    if (participantId && !this.show.participants.some(item => item.id === participantId)) {
      throw new Error("Participant not found");
    }
    if (this.show.participants.some(item => item.role === "guest") &&
      this.show.participants.some(item => item.role === "host" && item.id === participantId)) {
      throw new Error("Host gifts stay unassigned in a multi-guest show.");
    }
    for (const event of events) {
      event.participantId = participantId || null;
      event.assignmentMethod = "manual";
    }
    await this.persist();
    return this.snapshot();
  }

  snapshot() {
    return {
      show: this.show,
      scores: calculateScores(this.show),
      routingRules: this.routingRules,
      giftNames: [...this.giftNames].sort((a, b) => a.localeCompare(b))
    };
  }

  csv() {
    return csvForShow(this.show);
  }

  reportIndex(date) {
    return { daily: this.reports.daily(date), shows: this.reports.listShows() };
  }

  reportDaily(date) {
    return this.reports.daily(date);
  }

  reportRange(from, to) {
    return this.reports.range(from, to);
  }

  reportShow(showId) {
    const show = this.reports.showDetail(showId);
    if (!show) throw new Error("Show not found.");
    const completed = show.gifts.filter(event => event.scoreable);
    const types = new Map();
    for (const event of completed) {
      const name = event.gift?.name || "Unknown gift";
      const row = types.get(name) || { name, gifts: 0, coins: 0 };
      row.gifts += Number(event.gift?.repeatCount) || 1;
      row.coins += Number(event.gift?.totalValue) || 0;
      types.set(name, row);
    }
    return {
      id: show.id, title: show.title, hostUsername: show.hostUsername,
      createdAt: show.createdAt, streamSessionId: show.streamSessionId,
      segments: show.segments || [], scores: calculateScores(show),
      eventCount: completed.length,
      firstGiftAt: completed.at(-1)?.receivedAt || null,
      lastGiftAt: completed[0]?.receivedAt || null,
      topGifts: [...types.values()].sort((a, b) => b.coins - a.coins || b.gifts - a.gifts).slice(0, 10)
    };
  }

  reportCsv(showId) {
    const show = this.reports.showDetail(showId);
    if (!show) throw new Error("Show not found.");
    return { title: show.title, csv: csvForShow(show) };
  }

  reportDailyCsv(date) {
    const report = this.reports.daily(date);
    const quote = value => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const header = ["date", "time_zone", "show_id", "show_title", "host_username", "points", "coins_recorded", "gifts", "gift_events"];
    const rows = report.shows.map(show => [date, report.timeZone, show.id, show.title,
      show.hostUsername, show.points, show.coins, show.gifts, show.events]);
    return [header, ...rows].map(row => row.map(quote).join(",")).join("\r\n");
  }

  async persist() {
    this.writeQueue = this.writeQueue.then(() => this.persistNow());
    await this.writeQueue;
  }

  async persistNow() {
    this.reports.save(this.show);
    const temporaryPath = `${this.statePath}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(this.show, null, 2), "utf8");
    await rename(temporaryPath, this.statePath);
  }
}
