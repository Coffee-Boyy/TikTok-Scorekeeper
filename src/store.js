import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { calculateScores, csvForShow, extractRecipient, inferParticipantId } from "./gifts.js";
import { DEFAULT_FORMAT, duelGiftSide, formatResult, roundEndBoundary, roundFormat, validateFormat, viewerIdentity } from "./formats.js";
import { SessionHistory, reconciliation, summarize } from "./reports.js";

const STREAK_WINDOW_MS = 30_000;

function copyRules(rules = {}) {
  return Object.assign(Object.create(null), structuredClone(rules));
}

function findParticipant(participants, { tiktokUserId, handle, name }) {
  const byId = tiktokUserId && participants.find(item => item.tiktokUserId === tiktokUserId);
  if (byId) return byId;
  const compatible = tiktokUserId ? participants.filter(item => !item.tiktokUserId) : participants;
  if (handle) {
    const byHandle = compatible.find(item => item.handle?.toLowerCase() === handle.toLowerCase());
    if (byHandle) return byHandle;
  }
  const candidates = name ? compatible.filter(item => item.name?.toLowerCase() === name.toLowerCase()) : [];
  return candidates.length === 1 ? candidates[0] : undefined;
}

function guestIdentity({ tiktokUserId, handle, name }) {
  return { tiktokUserId: tiktokUserId || "", handle: handle || "", name: name || "" };
}

function scoresForLineup(scores, lineupIds) {
  return Array.isArray(lineupIds) ? scores.filter(score => score.participant.id === null || lineupIds.includes(score.participant.id)) : scores;
}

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
    this.roomProfilesPath = path.join(dataDirectory, "room-presets.json");
    this.giftNamesPath = path.join(dataDirectory, "gift-names.json");
    this.show = null;
    this.legacyRoutingRules = copyRules();
    this.roomProfiles = [];
    this.history = new SessionHistory(path.join(dataDirectory, "history"));
    this.giftNames = [];
    this.writeQueue = Promise.resolve();
  }

  async initialize() {
    await mkdir(this.dataDirectory, { recursive: true });
    await this.history.initialize();
    try {
      this.legacyRoutingRules = copyRules(JSON.parse(await readFile(this.routingPath, "utf8")));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    try {
      this.roomProfiles = JSON.parse(await readFile(this.roomProfilesPath, "utf8"));
      for (const profile of this.roomProfiles) profile.routingRules = copyRules(profile.routingRules);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    try {
      this.giftNames = JSON.parse(await readFile(this.giftNamesPath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.giftNames = [];
    }
    try {
      this.show = JSON.parse(await readFile(this.statePath, "utf8"));
      this.show.rounds ??= [];
      if (this.show.hostUsername && !this.roomProfile()) {
        this.roomProfile(true);
        await this.persistRouting();
      }
      let migrated = 0;
      const room = this.roomProfile();
      if (room?.applicationId && this.show.presetApplicationId !== room.applicationId) {
        this.show.routingRevision = (this.show.routingRevision ?? 0) + 1;
        this.restoreRoomLineup();
        migrated++;
      }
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
    let seeded = false;
    for (const event of this.show?.gifts || []) {
      if (this.rememberGiftName(event.gift?.name)) seeded = true;
    }
    if (seeded) await this.persistGiftNames();
    await this.history.recoverLegacyLedgers(this.dataDirectory, this.show.id);
    await this.applyRoutingRules();
    if (this.activeRound && roundEndBoundary(this.activeRound) <= Date.now()) await this.endRound(this.activeRound.id);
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
      activeDancerId: null,
      scoreEpoch: 0,
      rounds: [],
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

  roomProfile(create = false) {
    const key = this.show?.hostUsername?.toLowerCase();
    if (!key) return undefined;
    const existing = this.roomProfiles.find(profile => profile.key === key);
    if (existing || !create) return existing;
    const routingRules = copyRules(this.roomProfiles.length ? {} : this.legacyRoutingRules);
    const profile = { key, activePresetId: null, routingRules, presets: [] };
    this.roomProfiles.push(profile);
    return profile;
  }

  get routingRules() {
    return this.roomProfile()?.routingRules ?? this.legacyRoutingRules;
  }

  restoreRoomLineup() {
    const room = this.roomProfile();
    const preset = room?.presets.find(item => item.id === room.activePresetId);
    this.setLineup(preset?.guests);
    this.show.presetApplicationId = room?.applicationId ?? null;
  }

  setLineup(guests) {
    this.show.lineupIds = guests ? guests.map(guest => {
      const participant = findParticipant(this.show.participants, guest);
      if (participant) return participant.role === "guest" ? participant.id : null;
      const saved = { ...guest, id: crypto.randomUUID(), role: "guest", discoverySource: "room-preset" };
      this.show.participants.push(saved);
      return saved.id;
    }).filter(Boolean) : null;
    if (this.show.lineupIds && !this.show.lineupIds.includes(this.show.activeDancerId)) this.show.activeDancerId = null;
    this.moveHostGiftsToUnassigned();
  }

  requireCurrentShow(showId) {
    if (showId !== this.show.id) throw new Error("The active show changed. Try again for the current room.");
  }

  async addRoomGuest(showId, username) {
    this.requireCurrentShow(showId);
    if (!this.roomProfile()) throw new Error("Connect to a TikTok room before adding a guest to its lineup.");
    const handle = String(username || "").trim().replace(/^@/, "");
    if (!/^[A-Za-z0-9._]{2,32}$/.test(handle)) throw new Error("Enter a valid TikTok guest username.");
    if (handle.toLowerCase() === this.show.hostUsername.toLowerCase()) throw new Error("Choose a guest other than the room host.");
    if (!this.show.participants.some(item => item.handle?.toLowerCase() === handle.toLowerCase())) {
      await this.addParticipant({ name: handle, handle });
    }
    return this.snapshot();
  }

  async saveRoomPreset(showId, name, guestIds) {
    this.requireCurrentShow(showId);
    const label = String(name || "").trim();
    if (!label || label.length > 60) throw new Error("Enter a preset name of up to 60 characters.");
    if (!Array.isArray(guestIds) || !guestIds.length || new Set(guestIds).size !== guestIds.length) throw new Error("Select at least one guest.");
    const participants = guestIds.map(id => this.show.participants.find(item => item.id === id && item.role === "guest"));
    if (participants.some(item => !item)) throw new Error("The guest list changed. Review the lineup and try again.");
    const room = this.roomProfile();
    if (!room) throw new Error("Connect to a TikTok room before saving a preset.");
    const existing = room.presets.find(item => item.name.toLowerCase() === label.toLowerCase());
    const selected = new Set(participants.map(item => item.id));
    const routingRules = Object.fromEntries(Object.entries(room.routingRules).filter(([, rule]) => selected.has(this.resolveRuleGuest(rule.guest)?.id)));
    const preset = { id: existing?.id ?? crypto.randomUUID(), name: label, guests: participants.map(guestIdentity), routingRules, format: structuredClone(room.format ?? DEFAULT_FORMAT) };
    if (existing) room.presets[room.presets.indexOf(existing)] = preset;
    else room.presets.push(preset);
    return this.applyRoomPreset(showId, preset.id);
  }

  async applyRoomPreset(showId, presetId) {
    this.requireCurrentShow(showId);
    const room = this.roomProfile();
    if (!room) throw new Error("Connect to a TikTok room before applying a preset.");
    const preset = room.presets.find(item => item.id === presetId);
    if (presetId && !preset) throw new Error("Preset not found for this room.");
    room.activePresetId = preset?.id ?? null;
    room.applicationId = crypto.randomUUID();
    this.show.presetApplicationId = room.applicationId;
    this.show.readyLineup = null;
    this.setLineup(preset?.guests);
    if (preset) {
      if (JSON.stringify(room.routingRules) !== JSON.stringify(preset.routingRules)) {
        this.show.routingRevision = (this.show.routingRevision ?? 0) + 1;
      }
      room.routingRules = copyRules(preset.routingRules);
      if (preset.format) room.format = structuredClone(preset.format);
    }
    await this.persist(() => this.persistRouting());
    return this.snapshot();
  }

  async deleteRoomPreset(showId, presetId) {
    this.requireCurrentShow(showId);
    const room = this.roomProfile();
    const index = room?.presets.findIndex(item => item.id === presetId) ?? -1;
    if (index < 0) throw new Error("Preset not found for this room.");
    room.presets.splice(index, 1);
    if (room.activePresetId === presetId) room.activePresetId = null;
    await this.enqueueWrite(() => this.persistRouting());
    return this.snapshot();
  }

  async beginStreamSession({ roomId, streamId, hostUsername }) {
    const sessionId = String(roomId || "").trim();
    if (!sessionId) return this.snapshot();
    const segmentId = String(streamId || "").trim();
    const cleanHost = String(hostUsername || "").trim().replace(/^@/, "");
    if (!Array.isArray(this.show.segments)) this.show.segments = [];

    let changed = false;
    let updateProfile = false;
    let previous;
    if (this.show.streamSessionId !== sessionId) {
      if (this.show.streamSessionId) {
        previous = this.show;
        this.show = this.createShow({
          title: this.sessionTitle(cleanHost),
          hostUsername: cleanHost
        });
      } else {
        this.bindSessionIdentity(cleanHost);
      }
      this.show.streamSessionId = sessionId;
      this.show.segments = [];
      if (!this.roomProfile() && this.show.hostUsername) {
        this.roomProfile(true);
      }
      const profile = this.roomProfile();
      if (profile) {
        profile.lastVisitedAt = Date.now();
        profile.hideFromRecents = false;
        updateProfile = true;
      }
      this.restoreRoomLineup();
      changed = true;
    }

    if (segmentId && segmentId !== "0" && !this.show.segments.some(segment => segment.id === segmentId)) {
      this.show.segments.push({ id: segmentId, startedAt: new Date().toISOString() });
      changed = true;
    }

    if (changed) await this.persist(async () => {
      if (previous) await this.history.createArchive(previous);
      if (updateProfile) await this.persistRouting();
    });
    return this.snapshot();
  }

  async newShow(input) {
    const previous = this.show;
    this.show = this.createShow(input);
    this.roomProfile(true);
    this.restoreRoomLineup();
    await this.persist(async () => {
      await this.history.createArchive(previous);
      await this.persistRouting();
    });
    return this.snapshot();
  }

  async hideRecentRoom(username) {
    const profile = this.roomProfiles.find(item => item.key === username);
    if (!profile) throw new Error("Room not found.");
    profile.hideFromRecents = true;
    await this.enqueueWrite(() => this.persistRouting());
  }

  async historyList() {
    const archived = await this.history.list();
    const shows = this.show.streamSessionId ? [this.show, ...archived.filter(item => item.id !== this.show.id)] : archived;
    const reports = shows.map(show => {
      const { details, adjustments, creatorViewers, roundViewers, roundCreatorViewers, ...summary } = summarize(show);
      return summary;
    });
    const counts = new Map();
    for (const report of reports) counts.set(report.sessionId, (counts.get(report.sessionId) || 0) + 1);
    return reports.map(report => ({ ...report, duplicate: counts.get(report.sessionId) > 1 })).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  reportShow(id) {
    return id === this.show.id ? this.show : this.history.read(id);
  }

  async report(id, method) {
    const show = await this.reportShow(id);
    return summarize(show, method ? reconciliation(show, method) : undefined);
  }

  async changeReport(id, action, method) {
    if (!["apply", "clear", "exclude", "include"].includes(action)) throw new Error("Unknown report action.");
    const show = await this.reportShow(id);
    if (action === "apply") show.reportAdjustments = reconciliation(show, method);
    if (action === "clear") show.reportAdjustments = [];
    if (action === "exclude" || action === "include") show.reportExcluded = action === "exclude";
    if (id === this.show.id) await this.persist();
    else await this.history.save(show);
    return summarize(show);
  }

  get activeRound() {
    const latest = this.show.rounds?.at(-1);
    return latest && !latest.endedAt ? latest : null;
  }

  async setFormat(showId, input) {
    this.requireCurrentShow(showId);
    const room = this.roomProfile();
    if (!room) throw new Error("Connect to a room before configuring a format.");
    room.format = validateFormat(input, this.show.participants);
    this.show.readyLineup = null;
    await this.persist(() => this.persistRouting());
    return this.snapshot();
  }

  buildFormat(config, prior, phase, stageOverride) {
    const roster = this.show.lineupIds || this.show.participants.filter(item => item.role === "guest").map(item => item.id);
    const gifts = prior && this.show.gifts.filter(gift => gift.roundId === prior.id);
    const priorResult = prior && formatResult(prior, this.roundBaseScores(prior, gifts), gifts);
    const format = config && roundFormat(config, member => this.resolveRuleGuest(member), roster, prior, priorResult, phase, stageOverride);
    if (format?.mode === "duel" && format.stageIds.length < 2 || format?.mode === "multi" && format.stageIds.length < 3 ||
        ["solo", "freedom"].includes(format?.mode) && !format.stageIds.length) {
      throw new Error("Choose enough available guests for this format.");
    }
    if (format) {
      for (const rule of Object.values(this.routingRules)) {
        const guest = this.resolveRuleGuest(rule.guest);
        const member = format.cast.find(item => item.id === guest?.id);
        if (member && !member.featuredGift) member.featuredGift = rule.giftName;
      }
    }
    return { format, priorResult };
  }

  setChaseTarget(format) {
    if (format?.mode !== "freedom" || format.freedomTargetMode !== "chase") return;
    const currentGuest = format.stageIds[0];
    const cast = new Set(format.cast.map(member => member.id));
    const scores = calculateScores(this.show).filter(score => cast.has(score.participant.id));
    const currentPoints = scores.find(score => score.participant.id === currentGuest)?.points ?? 0;
    const opponents = scores.filter(score => score.participant.id !== currentGuest);
    const targetRank = Math.min(format.chaseRank ?? 1, Math.max(1, scores.length));
    const target = opponents[targetRank - 1];
    format.chaseTarget = { rank: targetRank, points: Math.max(1, (target?.points ?? 0) - currentPoints + 1) };
  }

  async setRoundReady(showId, ready, stageOverride) {
    this.requireCurrentShow(showId);
    if (this.activeRound) throw new Error("The current round is running.");
    if (ready) {
      const config = this.roomProfile()?.format;
      if (!config || config.mode === "standard") throw new Error("Choose a show format first.");
      const { format } = this.buildFormat(config, this.show.rounds.at(-1), "", stageOverride);
      this.setChaseTarget(format);
      this.show.readyLineup = { format, lineupIds: format.stageIds };
    } else this.show.readyLineup = null;
    await this.persist();
    return this.snapshot();
  }

  async startRound(showId, durationSeconds, now = Date.now(), phase = "", stageOverride) {
    this.requireCurrentShow(showId);
    if (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 7200) {
      throw new Error("Enter a round duration from 1 to 7200 seconds.");
    }
    const previous = this.activeRound;
    if (previous && roundEndBoundary(previous) > now) throw new Error("End the current round before starting another.");
    if (previous) previous.endedAt = previous.deadlineAt;
    const prior = this.show.rounds.at(-1);
    const config = phase ? prior?.format : this.roomProfile()?.format;
    const prepared = !phase && stageOverride === undefined && this.show.readyLineup?.format;
    const resolved = prepared ? { format: prepared } : this.buildFormat(config, prior, phase, stageOverride);
    if (phase) {
      const result = resolved.priorResult;
      const allowed = phase === "overtime" ? config?.overtimeSeconds && !result?.winnerId
        : phase === "revival" ? result?.mayRevive
          : phase === "fever" && config?.mode === "solo" && config.overtimeSeconds && config.stages.length && result?.completedStages === config.stages.length;
      if (!prior?.endedAt || !allowed || config.phase) throw new Error("That extension is unavailable for the last round.");
      durationSeconds = phase === "revival" ? config.revivalSeconds : config.overtimeSeconds;
    }
    const format = resolved.format;
    this.setChaseTarget(format);
    this.show.readyLineup = null;
    this.show.rounds.push({
      id: crypto.randomUUID(),
      number: this.show.rounds.length + 1,
      startedAt: new Date(now).toISOString(),
      deadlineAt: new Date(now + durationSeconds * 1000).toISOString(),
      endedAt: null,
      lineupIds: format && format.mode !== "standard" ? format.stageIds : this.show.lineupIds ? [...this.show.lineupIds] : null,
      ...(format ? { format } : {})
    });
    await this.persist();
    return this.snapshot();
  }

  addRoundInteraction(event) {
    const round = this.show.rounds.findLast(item => event.at >= Date.parse(item.startedAt) && event.at < roundEndBoundary(item));
    const format = round?.format;
    if (!format || !event.viewer.key) return false;
    if (event.type === "chat" && (format.commentVotes || format.likeVotes)) {
      const cast = format.cast.filter(item => format.stageIds.includes(item.id) && item.keyword === event.text.trim().toLowerCase());
      if (cast.length !== 1 || event.at - (format.commentTimes[event.viewer.key] ?? -Infinity) < format.commentCooldown * 1000) return false;
      format.commentTimes[event.viewer.key] = event.at;
      const id = cast[0].id;
      (format.votingTargets ??= {})[event.viewer.key] = id;
      format.interactionVotes[id] = (format.interactionVotes[id] || 0) + format.commentVotes;
      if (format.commentVotes) (format.lastVoteAt ??= {})[id] = event.at;
      if (format.commentVotes) this.finishAtTarget(round, event.at);
      return true;
    }
    if (event.type === "like" && format.likeVotes) {
      const id = format.stageIds.length === 1 ? format.stageIds[0] :
        this.show.viewerBindings?.[event.viewer.key] || this.show.automaticBindings?.[round.id]?.[event.viewer.key] || format.votingTargets?.[event.viewer.key];
      if (!format.stageIds.includes(id)) return false;
      const key = id + "|" + event.viewer.key;
      const previous = format.likes[key] || 0;
      const count = previous + event.count;
      format.likes[key] = count;
      const points = Math.floor(count / format.likeVotes) - Math.floor(previous / format.likeVotes);
      format.interactionVotes[id] = (format.interactionVotes[id] || 0) + points;
      if (points) (format.lastVoteAt ??= {})[id] = event.at;
      if (points) this.finishAtTarget(round, event.at);
      return true;
    }
    return false;
  }

  async bindViewer(giftId, guestId, scope) {
    const gift = this.show.gifts.find(item => item.id === giftId);
    const viewer = viewerIdentity(gift?.sender);
    if (!gift || !viewer.key) throw new Error("This gift has no identifiable viewer.");
    this.show.viewerBindings ??= {};
    if (scope === "clear") {
      delete this.show.viewerBindings[viewer.key];
      for (const bindings of Object.values(this.show.automaticBindings ?? {})) delete bindings[viewer.key];
    } else {
      if (!this.show.participants.some(item => item.id === guestId && item.role === "guest")) throw new Error("Choose a guest.");
      if (!["single", "future", "all"].includes(scope)) throw new Error("Choose which gifts to assign.");
      if (scope !== "single") this.show.viewerBindings[viewer.key] = guestId;
      const events = scope === "all" ? this.show.gifts.filter(item => viewerIdentity(item.sender).key === viewer.key) : [gift];
      for (const item of events) {
        item.participantId = guestId;
        item.assignmentMethod = "manual";
      }
    }
    await this.persist();
    return this.snapshot();
  }

  async endRound(roundId, now = Date.now()) {
    const round = this.activeRound;
    if (!round || round.id !== roundId) return this.snapshot();
    const end = Math.min(Math.max(now, Date.parse(round.startedAt)), roundEndBoundary(round));
    round.endedAt = new Date(end).toISOString();
    await this.persist();
    return this.snapshot();
  }

  finishAtTarget(round, at) {
    if (round?.endedAt || !round?.format?.autoEndOnTarget || this.activeRound !== round) return;
    const gifts = this.show.gifts.filter(gift => gift.roundId === round.id);
    const result = formatResult(round, this.roundBaseScores(round, gifts), gifts, at);
    if (!result.targetReached) return;
    round.endedAt = new Date(Math.min(at + 1, roundEndBoundary(round))).toISOString();
    round.endReason = "target";
  }

  async resetScores() {
    this.show.scoreEpoch = (this.show.scoreEpoch || 0) + 1;
    this.show.scoreResetAt = new Date().toISOString();
    await this.persist();
    return this.snapshot();
  }

  resolveRuleGuest(guest) {
    const multiGuest = this.show?.participants.some(item => item.role === "guest");
    const participants = multiGuest ? this.show.participants.filter(item => item.role !== "host") : this.show.participants;
    return findParticipant(participants, guest);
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
      if (["manual", "viewer-binding", "solo-stage", "duel-gift"].includes(event.assignmentMethod) || (event.routingRevision ?? 0) !== (this.show.routingRevision ?? 0)) continue;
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
      guest: guestIdentity(participant)
    };
    this.routeEvents(this.show.gifts);
    const legacy = !this.roomProfile();
    await this.persist(() => this.persistRouting(legacy));
    return this.snapshot();
  }

  async removeRoutingRule(giftName) {
    delete this.routingRules[String(giftName || "").toLowerCase()];
    const legacy = !this.roomProfile();
    await this.persist(() => this.persistRouting(legacy));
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

  async persistRouting(legacy = false) {
    const target = legacy ? this.routingPath : this.roomProfilesPath;
    const data = legacy ? this.legacyRoutingRules : this.roomProfiles;
    const temporaryPath = `${target}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(data, null, 2), "utf8");
    await rename(temporaryPath, target);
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
        if (input.name) participant.name = String(input.name);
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
    const routingRevision = this.show.routingRevision ?? 0;
    if (existingIndex >= 0) {
      normalized.id = existing.id;
      normalized.scoreEpoch = existing.scoreEpoch ?? 0;
      normalized.routingRevision = existing.routingRevision ?? 0;
      if (existing.assignmentMethod === "manual" ||
        (existing.assignmentMethod === "rule" && normalized.routingRevision !== routingRevision) ||
        (!normalized.participantId && existing.assignmentMethod === "active-dancer")) {
        normalized.participantId = existing.participantId;
        normalized.assignmentMethod = existing.assignmentMethod;
      }
      this.show.gifts.splice(existingIndex, 1);
    }
    normalized.scoreEpoch ??= this.show.scoreEpoch || 0;
    normalized.routingRevision ??= routingRevision;
    const receivedAt = Date.parse(normalized.receivedAt);
    const round = existing?.scoreable ? this.show.rounds.find(item => item.id === existing.roundId) : this.show.rounds.findLast(item =>
      receivedAt >= Date.parse(item.startedAt) && receivedAt < roundEndBoundary(item));
    normalized.roundId = existing?.scoreable ? existing.roundId ?? null : normalized.scoreable ? round?.id ?? null : null;
    const rule = normalized.routingRevision === routingRevision && this.routingRules[String(normalized.gift?.name || "").toLowerCase()];
    const viewer = viewerIdentity(normalized.sender);
    const boundId = viewer.key && this.show.viewerBindings?.[viewer.key];
    const automatic = round?.format?.bindGifts && viewer.key;
    const guest = rule && this.resolveRuleGuest(rule.guest);
    const roundBindings = automatic ? (this.show.automaticBindings ??= {})[round.id] ??= {} : null;
    const duelId = duelGiftSide(round?.format, normalized.gift?.name);
    const featuredId = duelId || (guest?.role === "guest" && guest.id);
    if (roundBindings && featuredId && round.format.stageIds.includes(featuredId)) roundBindings[viewer.key] = featuredId;
    const soloId = ["solo", "freedom"].includes(round?.format?.mode) ? round.format.stageIds[0] : null;
    const recipientId = boundId || roundBindings?.[viewer.key];
    if (normalized.assignmentMethod !== "manual" && (recipientId || soloId)) {
      normalized.participantId = recipientId || soloId;
      normalized.assignmentMethod = recipientId ? "viewer-binding" : "solo-stage";
    }
    if (guest && !["manual", "viewer-binding", "solo-stage"].includes(normalized.assignmentMethod)) {
      normalized.participantId = guest.id;
      normalized.assignmentMethod = "rule";
    }
    if (duelId && normalized.assignmentMethod !== "manual") {
      normalized.participantId = duelId;
      normalized.assignmentMethod = "duel-gift";
    }
    if (!normalized.participantId && normalized.assignmentMethod !== "manual") {
      const dancer = this.show.participants.find(item => item.id === this.show.activeDancerId && item.role === "guest");
      if (dancer) {
        normalized.participantId = dancer.id;
        normalized.assignmentMethod = "active-dancer";
      }
    }
    this.show.gifts.unshift(normalized);
    if (normalized.scoreable) this.finishAtTarget(round, receivedAt);
    const learnedGiftName = this.rememberGiftName(normalized.gift?.name);
    const ledgerPath = path.join(this.dataDirectory, `${this.show.id}.jsonl`);
    const ledgerRecord = JSON.stringify({ normalized, raw }) + "\n";
    await this.enqueueWrite(async () => {
      await appendFile(ledgerPath, ledgerRecord, "utf8");
      if (learnedGiftName) await this.persistGiftNames();
      await this.persistNow();
    });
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
    const rounds = Object.fromEntries(this.show.rounds.map(round => [round.id, []]));
    for (const gift of this.show.gifts) {
      if (gift.roundId && Object.hasOwn(rounds, gift.roundId)) rounds[gift.roundId].push(gift);
    }
    const room = this.roomProfile();
    const roundScores = {}, roundResults = {};
    for (const round of this.show.rounds) {
      const base = this.roundBaseScores(round, rounds[round.id]);
      const result = formatResult(round, base, rounds[round.id]);
      roundResults[round.id] = result;
      roundScores[round.id] = result ? base.map(score => {
        const entry = result.entries.find(item => item.id === score.participant.id);
        return entry ? { ...score, points: entry.points } : score;
      }).sort((a, b) => b.points - a.points || b.gifts - a.gifts) : base;
    }
    const config = room?.format ?? DEFAULT_FORMAT;
    let nextStage = null;
    if (!this.activeRound && ["duel", "multi", "solo", "freedom"].includes(config.mode)) {
      const prior = this.show.rounds.at(-1);
      const roster = this.show.lineupIds || this.show.participants.filter(item => item.role === "guest").map(item => item.id);
      const planned = this.show.readyLineup?.format ??
        roundFormat(config, member => this.resolveRuleGuest(member), roster, prior, roundResults[prior?.id], "");
      nextStage = { ids: planned.stageIds, available: planned.availableIds ?? roster, mode: planned.mode };
    }
    return {
      show: this.show,
      scores: scoresForLineup(calculateScores(this.show), this.show.lineupIds),
      roundScores, roundResults,
      format: config, nextStage,
      roomPresets: room ? { activeId: room.activePresetId, saved: room.presets.map(({ id, name }) => ({ id, name })) } : null,
      recentRooms: this.roomProfiles.filter(item => !item.hideFromRecents).sort((a, b) => (b.lastVisitedAt || 0) - (a.lastVisitedAt || 0)).map(item => item.key),
      routingRules: this.routingRules,
      giftNames: [...this.giftNames].sort((a, b) => a.localeCompare(b))
    };
  }

  roundBaseScores(round, gifts = this.show.gifts.filter(item => item.roundId === round.id)) {
    return scoresForLineup(calculateScores({ ...this.show, gifts }, { includeAllEpochs: true }), round.lineupIds);
  }

  csv() {
    return csvForShow(this.show);
  }

  enqueueWrite(write) {
    this.writeQueue = this.writeQueue.catch(() => {}).then(write);
    return this.writeQueue;
  }

  async persist(beforeWrite) {
    await this.enqueueWrite(async () => {
      if (beforeWrite) await beforeWrite();
      await this.persistNow();
    });
  }

  async persistNow() {
    const temporaryPath = `${this.statePath}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(this.show, null, 2), "utf8");
    await rename(temporaryPath, this.statePath);
  }
}
