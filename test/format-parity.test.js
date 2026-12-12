import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { normalizeGift } from "../src/gifts.js";
import { workbook } from "../src/reports.js";
import { ShowStore } from "../src/store.js";

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "scorekeeper-format-parity-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new ShowStore(directory);
  await store.initialize();
  await store.beginStreamSession({ roomId: "first", hostUsername: "host" });
  await store.upsertDiscoveredParticipants([
    { userId: "runner", handle: "runner", name: "Runner" },
    { userId: "leader", handle: "leader", name: "Leader" }
  ]);
  const [runner, leader] = store.show.participants.filter(item => item.role === "guest");
  return { store, runner, leader, directory };
}

async function gift(store, at, id, value, recipient, viewer = "viewer") {
  const raw = { msgId: id, user: { userId: viewer, nickname: viewer },
    receiverUserId: recipient, gift: { name: id, diamondCount: value } };
  const event = normalizeGift(raw, store.show.participants, new Date(at));
  await store.recordGift(event, raw);
  return event;
}

test("Freedom chase captures the points needed to overtake the chosen rank and closes the round at the target", async t => {
  const { store, runner, leader } = await fixture(t);
  const now = Date.now() - 2000;
  await gift(store, now + 5, "warmup-a", 15, runner.tiktokUserId);
  await gift(store, now + 10, "warmup-b", 35, leader.tiktokUserId);
  await store.setFormat(store.show.id, { mode: "freedom", members: [runner.id, leader.id],
    freedomTargetMode: "chase", chaseRank: 1, autoEndOnTarget: true });
  await store.startRound(store.show.id, 60, now + 20);
  const round = store.activeRound.id;
  await gift(store, now + 30, "catch-up", 20);
  assert.equal(store.snapshot().roundResults[round].remainingPoints, 1);
  await gift(store, now + 45, "passing-gift", 1);
  assert.equal(store.activeRound, null);
  assert.equal(store.show.rounds.at(-1).endReason, "target");
  assert.equal(store.snapshot().roundResults[round].targetReached, true);
  assert.equal((await gift(store, now + 50, "next-gift", 100)).roundId, null);
  assert.equal(store.snapshot().roundResults[round].target, 21);
});

test("hold at zero keeps an active round and records late gifts until the operator ends it", async t => {
  const { store, runner, leader, directory } = await fixture(t);
  const now = Date.now() - 20_000;
  await store.setFormat(store.show.id, { mode: "freedom", members: [runner.id, leader.id], stages: [50], holdAtZero: true });
  await store.startRound(store.show.id, 2, now);
  const round = store.activeRound.id;
  const recovered = new ShowStore(directory);
  await recovered.initialize();
  assert.equal(recovered.activeRound.id, round);
  assert.equal((await gift(recovered, now + 3000, "late-during", 10)).roundId, round);
  await assert.rejects(recovered.startRound(recovered.show.id, 3, now + 4000), /End the current round/);
  await recovered.endRound(round, now + 5000);
  assert.equal(Date.parse(recovered.show.rounds.at(-1).endedAt), now + 5000);
  assert.equal((await gift(recovered, now + 6000, "late-after", 50)).roundId, null);
});

test("featured battle gifts follow the chosen sides and revival can require a defender streak", async t => {
  const { store, runner, leader } = await fixture(t);
  const now = Date.now() - 5000;
  await store.setRoutingRule("One", leader);
  await assert.rejects(store.setFormat(store.show.id, { mode: "duel", members: [runner.id, leader.id],
    defenderGifts: "One", challengerGifts: "one" }), /only be assigned to one side/);
  await store.setFormat(store.show.id, { mode: "duel", members: [runner.id, leader.id],
    defenderGifts: "One, Two", challengerGifts: "Three", revivalSeconds: 30, revivalStreak: 1 });
  await store.startRound(store.show.id, 30, now);
  const first = store.activeRound.id;
  assert.equal((await gift(store, now + 100, "One", 10)).participantId, runner.id);
  assert.equal((await gift(store, now + 200, "Two", 80)).assignmentMethod, "duel-gift");
  await store.endRound(first, now + 300);
  assert.equal(store.snapshot().roundResults[first].defenderStreak, 1);
  assert.deepEqual(store.snapshot().roundResults[first].sides[0], { id: runner.id, points: 90,
    role: "Defender", events: 2, viewers: 1, giftNames: ["One", "Two"] });
  await store.startRound(store.show.id, 30, now + 400);
  const second = store.activeRound.id;
  assert.equal((await gift(store, now + 450, "Three", 30)).participantId, leader.id);
  await store.endRound(second, now + 600);
  assert.equal(store.snapshot().roundResults[second].mayRevive, true);
  await store.startRound(store.show.id, 1, now + 700, "revival");
  assert.equal(store.activeRound.format.phase, "revival");
});

test("deleting the active preset preserves current routing and restores the automatic lineup next show", async t => {
  const { store, runner } = await fixture(t);
  await store.setRoutingRule("One", runner);
  await store.saveRoomPreset(store.show.id, "Practice", [runner.id]);
  const { roomPresets } = store.snapshot();
  await store.deleteRoomPreset(store.show.id, roomPresets.activeId);
  const current = store.snapshot();
  assert.deepEqual(current.roomPresets, { activeId: null, saved: [] });
  assert.deepEqual(current.show.lineupIds, [runner.id]);
  assert.equal(current.routingRules.one.guest.handle, runner.handle);
  await store.beginStreamSession({ roomId: "second", hostUsername: "host" });
  assert.equal(store.show.lineupIds, null);
});

test("ready and start can use a temporary stage lineup without changing the saved format", async t => {
  const { store, runner, leader } = await fixture(t);
  const now = Date.now() - 2000;
  await store.setFormat(store.show.id, { mode: "duel", members: [runner.id, leader.id] });
  assert.deepEqual(store.snapshot().nextStage.ids, [runner.id, leader.id]);
  await assert.rejects(store.setRoundReady(store.show.id, true, [runner.id, runner.id]), /different available guest/);
  await store.setRoundReady(store.show.id, true, [leader.id, runner.id]);
  assert.deepEqual(store.snapshot().nextStage.ids, [leader.id, runner.id]);
  await store.startRound(store.show.id, 30, now);
  assert.deepEqual(store.activeRound.format.stageIds, [leader.id, runner.id]);
  await store.endRound(store.activeRound.id, now + 100);
  assert.deepEqual(store.snapshot().nextStage.ids, [runner.id, leader.id]);
  await store.startRound(store.show.id, 30, now + 200, "", [leader.id, runner.id]);
  assert.deepEqual(store.activeRound.format.stageIds, [leader.id, runner.id]);
});

test("reports include unscored modes and gift senders grouped by the round", async t => {
  const { store, runner } = await fixture(t);
  const now = Date.now() - 5000;
  await store.setFormat(store.show.id, { mode: "solo", members: [runner.id] });
  await store.startRound(store.show.id, 30, now);
  const round = store.activeRound.id;
  await gift(store, now + 50, "Rose", 3, runner.tiktokUserId, "Fan");
  await gift(store, now + 70, "Dove", 6, runner.tiktokUserId, "Supporter");
  await store.endRound(round, now + 150);
  await store.setFormat(store.show.id, { mode: "freedom", members: [runner.id] });
  await store.startRound(store.show.id, 30, now + 300);
  await store.endRound(store.activeRound.id, now + 400);
  const data = await store.report(store.show.id);
  assert.equal(data.modes.find(item => item.id === "freedom")?.events, 0);
  assert.deepEqual(data.roundViewers[round].map(item => [item.name, item.points]), [["Supporter", 6], ["Fan", 3]]);
  assert.deepEqual(data.roundCreatorViewers[round][runner.id], data.roundViewers[round]);
  assert.ok(data.details.every(line => line[10] === round));
  const archive = unzipSync(workbook(data));
  assert.ok(strFromU8(archive["xl/workbook.xml"]).includes("Round gifters"));
});
