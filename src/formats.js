export const FORMAT_NAMES = {
  standard: "Standard",
  sticker: "Sticker Dance",
  teams: "Team Sticker Dance",
  duel: "Duel Dance",
  multi: "Multi PK",
  freedom: "Freedom",
  solo: "Solo Stage"
};

export const DEFAULT_FORMAT = {
  mode: "standard", members: [], teams: [], stages: [], bindGifts: false,
  tie: "draw", settlement: "own", rotate: false, hideScores: false, likeVotes: 0,
  commentVotes: 0, commentCooldown: 5, overtimeSeconds: 0, revivalSeconds: 0,
  stickerDisplayOnly: false, decayPoints: 0, decaySeconds: 0,
  freedomTargetMode: "fixed", chaseRank: 1, autoEndOnTarget: false, holdAtZero: false, roundSeconds: 0,
  defenderGifts: [], challengerGifts: [], revivalStreak: 0, voteBubbles: false, voteBubbleSeconds: 3
};

export function integer(value, fallback, min, max) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export function label(value, limit = 80) {
  return String(value ?? "").trim().slice(0, limit);
}

export function viewerIdentity(value) {
  const id = [value?.userId, value?.idStr, value?.id].map(value => label(value, 80)).find(id => id && id !== "0");
  const handle = label(value?.handle || value?.uniqueId || value?.displayId, 64).replace(/^@/, "");
  return {
    key: id ? "id:" + id : handle ? "handle:" + handle.toLowerCase() : "",
    name: label(value?.name ?? value?.nickname, 80) || handle || "Viewer",
    handle
  };
}

export function validateFormat(input, participants) {
  const mode = input?.mode;
  if (!Object.hasOwn(FORMAT_NAMES, mode)) throw new Error("Choose a show format.");
  const guestIds = new Set(participants.filter(item => item.role === "guest").map(item => item.id));
  const selected = Array.isArray(input.members) ? [...new Set(input.members)].filter(id => guestIds.has(id)) : [];
  const members = selected.map(id => {
    const guest = participants.find(item => item.id === id);
    return { tiktokUserId: guest.tiktokUserId || "", handle: guest.handle || "", name: guest.name };
  });
  const teamNames = Array.isArray(input.teams) ? input.teams.map(value => label(value, 24)).filter(Boolean) : [];
  const teams = [...new Set(teamNames)].slice(0, 4);
  const teamByMember = members.map((_, index) => integer(input.teamByMember?.[selected[index]], index % Math.max(1, teams.length), 0, Math.max(0, teams.length - 1)));
  const stickers = members.map((_, index) => label(input.stickers?.[selected[index]], 32));
  const keywords = members.map((_, index) => label(input.keywords?.[selected[index]], 48).toLowerCase());
  const stages = [...new Set((Array.isArray(input.stages) ? input.stages : []).map(value => integer(value, 0, 1, 1_000_000_000)).filter(Boolean))].sort((a, b) => a - b).slice(0, 3);
  const duelGifts = value => {
    const names = (Array.isArray(value) ? value : String(value ?? "").split(/[,\r\n]+/))
      .map(name => label(name, 80)).filter(Boolean);
    return [...new Map(names.map(name => [name.toLowerCase(), name])).values()].slice(0, 18);
  };
  const defenderGifts = mode === "duel" ? duelGifts(input.defenderGifts) : [];
  const challengerGifts = mode === "duel" ? duelGifts(input.challengerGifts) : [];
  const defenderGiftNames = new Set(defenderGifts.map(name => name.toLowerCase()));
  if (challengerGifts.some(name => defenderGiftNames.has(name.toLowerCase()))) {
    throw new Error("A battle gift can only be assigned to one side.");
  }
  if (mode === "teams" && teams.length < 2) throw new Error("Enter at least two different team names.");
  if (mode === "teams" && new Set(teamByMember).size < 2) throw new Error("Select members in at least two teams.");
  if (mode === "duel" && members.length < 2) throw new Error("Select at least two guests for Duel Dance.");
  if (mode === "multi" && members.length < 3) throw new Error("Select at least three guests for Multi PK.");
  if (["solo", "freedom"].includes(mode) && !members.length) throw new Error("Select at least one guest.");
  return {
    mode, members, teamByMember, stickers, keywords, teams, stages,
    bindGifts: Boolean(input.bindGifts), hideScores: Boolean(input.hideScores), rotate: Boolean(input.rotate),
    stickerDisplayOnly: mode === "sticker" && Boolean(input.stickerDisplayOnly),
    decayPoints: ["sticker", "teams"].includes(mode) ? integer(input.decayPoints, 0, 0, 1_000_000) : 0,
    decaySeconds: ["sticker", "teams"].includes(mode) ? integer(input.decaySeconds, 0, 0, 7200) : 0,
    tie: ["draw", "left", "right"].includes(input.tie) ? input.tie : "draw",
    settlement: ["own", "split", "left"].includes(input.settlement) ? input.settlement : "own",
    likeVotes: integer(input.likeVotes, 0, 0, 1_000_000), commentVotes: integer(input.commentVotes, 0, 0, 1000),
    commentCooldown: integer(input.commentCooldown, 5, 0, 3600),
    voteBubbles: Boolean(input.voteBubbles),
    voteBubbleSeconds: integer(input.voteBubbleSeconds, 3, 1, 12),
    overtimeSeconds: integer(input.overtimeSeconds, 0, 0, 7200),
    revivalSeconds: integer(input.revivalSeconds, 0, 0, 7200),
    revivalStreak: mode === "duel" ? integer(input.revivalStreak, 0, 0, 100) : 0,
    freedomTargetMode: mode === "freedom" && input.freedomTargetMode === "chase" ? "chase" : "fixed",
    chaseRank: integer(input.chaseRank, 1, 1, 100),
    autoEndOnTarget: ["freedom", "solo"].includes(mode) && Boolean(input.autoEndOnTarget),
    holdAtZero: ["freedom", "solo"].includes(mode) && Boolean(input.holdAtZero),
    roundSeconds: integer(input.roundSeconds, 0, 0, 7200),
    defenderGifts, challengerGifts,
    positions: integer(input.positions, 3, 3, 5)
  };
}

export function roundFormat(format, resolveMember, roster, previous, previousResult, phase, stageOverride) {
  const cast = format.members.map((member, index) => {
    const participant = resolveMember(member);
    return participant ? { id: participant.id, team: format.teamByMember?.[index], sticker: format.stickers?.[index], keyword: format.keywords?.[index] || participant.name.toLowerCase() } : null;
  }).filter(Boolean);
  const lineup = cast.length ? [...new Set(cast.map(member => member.id))] : roster;
  let stageIds = lineup;
  const sameMode = previous?.format?.mode === format.mode;
  if (stageOverride !== undefined) {
    const slots = format.mode === "duel" ? 2 : format.mode === "multi" ? Math.min(lineup.length, format.positions ?? 3)
      : ["solo", "freedom"].includes(format.mode) ? 1 : 0;
    if (phase || !slots || !Array.isArray(stageOverride) || stageOverride.length !== slots ||
        new Set(stageOverride).size !== slots || !stageOverride.every(id => lineup.includes(id))) {
      throw new Error("Select a different available guest for each stage position.");
    }
    stageIds = [...stageOverride];
  } else if (phase && sameMode) stageIds = previous.format.stageIds.filter(id => lineup.includes(id));
  else if (format.mode === "duel") {
    const previousStage = sameMode ? previous.format.stageIds : [];
    const winner = format.rotate && previousStage.length ? previousResult?.winnerId : undefined;
    const lastChallenger = lineup.indexOf(previousStage.at(-1));
    const next = [...lineup.slice(lastChallenger + 1), ...lineup.slice(0, lastChallenger + 1)].find(id => id !== winner);
    stageIds = winner && lineup.includes(winner) && next ? [winner, next] : lineup.slice(0, 2);
  } else if (format.mode === "multi") {
    const index = format.rotate && sameMode ? (lineup.indexOf(previous.format.stageIds[0]) + 1) % lineup.length : 0;
    stageIds = [...lineup.slice(index), ...lineup.slice(0, index)].slice(0, format.positions ?? 3);
  }
  else if (["solo", "freedom"].includes(format.mode)) {
    const index = format.rotate && sameMode ? lineup.indexOf(previous.format.stageIds[0]) + 1 : 0;
    stageIds = [lineup[index % lineup.length]].filter(Boolean);
  }
  const incomingStreak = !phase && format.mode === "duel" && sameMode && previous?.endedAt &&
    previousResult?.winnerId === stageIds[0]
    ? Math.max(1, stageIds[0] === previous.format.stageIds[0] ? previousResult.defenderStreak ?? 0 : 0)
    : 0;
  return { ...format, stageIds, availableIds: lineup, cast, incomingStreak, phase: phase || "", interactionVotes: {}, lastVoteAt: {}, commentTimes: {}, votingTargets: {}, likes: {} };
}

export function duelGiftSide(format, name) {
  if (format?.mode !== "duel") return null;
  const gift = name?.toLowerCase();
  if (format.defenderGifts?.some(option => option.toLowerCase() === gift)) return format.stageIds[0];
  if (format.challengerGifts?.some(option => option.toLowerCase() === gift)) return format.stageIds[1];
  return null;
}

export function roundEndBoundary(round) {
  if (round.endedAt) return Date.parse(round.endedAt);
  return round.format?.holdAtZero ? Infinity : Date.parse(round.deadlineAt);
}

export function formatResult(round, scores, gifts = [], now = Date.now()) {
  const format = round.format;
  if (!format) return null;
  const byId = new Map(scores.map(score => [score.participant.id, score.points]));
  const lastScored = new Map();
  const duelSides = format.mode === "duel" ? new Map(format.stageIds.map(id => [id, { events: 0, viewers: new Set() }])) : null;
  for (const gift of gifts) {
    if (!gift.scoreable || !gift.participantId) continue;
    const time = Date.parse(gift.receivedAt);
    if (time > (lastScored.get(gift.participantId) || 0)) lastScored.set(gift.participantId, time);
    const side = duelSides?.get(gift.participantId);
    if (side) {
      side.events++;
      const viewer = viewerIdentity(gift.sender);
      if (viewer.key) side.viewers.add(viewer.key);
    }
  }
  const cutoff = Math.min(now, roundEndBoundary(round));
  const entries = format.stageIds.map(id => {
    const raw = (byId.get(id) || 0) + (format.interactionVotes[id] || 0);
    const last = Math.max(lastScored.get(id) || 0, format.lastVoteAt?.[id] || 0, Date.parse(round.startedAt));
    const steps = format.decaySeconds && cutoff > last ? Math.floor((cutoff - last) / 1000 / format.decaySeconds) : 0;
    return { id, points: Math.max(0, raw - steps * (format.decayPoints || 0)) };
  });
  const ranked = [...entries].sort((a, b) => b.points - a.points);
  let winnerId = ranked[0]?.points > (ranked[1]?.points ?? 0) ? ranked[0].id : null;
  if (format.mode === "duel" && entries.length === 2 && entries[0].points === entries[1].points) {
    winnerId = format.tie === "left" ? entries[0].id : format.tie === "right" ? entries[1].id : null;
  }
  const total = entries.reduce((sum, item) => sum + item.points, 0);
  const settled = entries.map((entry, index) => ({
    ...entry, points: !round.endedAt || format.mode !== "duel" || format.settlement === "own" ? entry.points
      : format.settlement === "split" ? Math.floor(total / 2) + (index === 0 ? total % 2 : 0)
        : index === 0 ? total : 0
  }));
  const teams = format.teams.map((name, index) => ({
    name, points: entries.filter(member => format.cast.some(castMember => castMember.id === member.id && castMember.team === index))
      .reduce((sum, item) => sum + item.points, 0)
  }));
  const score = entries[0]?.points || 0;
  const targets = format.chaseTarget ? [format.chaseTarget.points] : format.stages;
  const completedStages = targets.filter(target => score >= target).length;
  const target = targets[completedStages] ?? targets.at(-1) ?? 0;
  const incomingStreak = format.incomingStreak ?? 0;
  const defenderStreak = winnerId === format.stageIds[0] ? incomingStreak + Number(Boolean(round.endedAt))
    : round.endedAt ? 0 : incomingStreak;
  const sides = duelSides && entries.map(({ id, points }, index) => {
    const stats = duelSides.get(id);
    return { id, points, role: index === 0 ? "Defender" : "Challenger", events: stats.events,
      viewers: stats.viewers.size, giftNames: (index === 0 ? format.defenderGifts : format.challengerGifts) ?? [] };
  });
  return {
    entries: settled, teams, winnerId, completedStages, totalStages: targets.length, target,
    remainingPoints: Math.max(0, target - score),
    targetRank: format.chaseTarget?.rank ?? 0, targetReached: targets.length > 0 && completedStages === targets.length,
    ...(sides && { sides, incomingStreak, defenderStreak, mayRevive: Boolean(round.endedAt && !format.phase &&
      format.revivalSeconds && winnerId === format.stageIds[1] && incomingStreak >= (format.revivalStreak ?? 0)) })
  };
}
