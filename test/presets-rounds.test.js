import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeGift } from "../src/gifts.js";
import { ShowStore } from "../src/store.js";

async function openStore(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "scorekeeper-preset-round-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new ShowStore(directory);
  await store.initialize();
  return store;
}

async function record(store, id, at, details = {}) {
  const raw = { msgId: id, giftId: "rose", giftDetails: { giftName: "Rose", diamondCount: 10 }, ...details };
  const gift = normalizeGift(raw, store.show.participants, new Date(at));
  await store.recordGift(gift, raw);
  return store.show.gifts.find(item => item.sourceMessageId === id);
}

test("restores the last lineup and room routing in a later broadcast without copying them to another host", async t => {
  const store = await openStore(t);
  await store.beginStreamSession({ roomId: "first-live", hostUsername: "Example" });
  const firstShow = store.show.id;
  await store.addRoomGuest(firstShow, "@alex");
  await store.upsertDiscoveredParticipants([{ userId: "alex-id", handle: "alex", name: "Alex" }, { userId: "bee-id", handle: "bee", name: "Bee" }]);
  const [alex, bee] = store.show.participants.filter(item => item.role === "guest");
  await store.setRoutingRule("Rose", alex);
  await store.setRoutingRule("Doughnut", bee);
  await store.saveRoomPreset(firstShow, "Opening", [alex.id]);
  const opening = store.snapshot().roomPresets.activeId;
  assert.deepEqual(Object.keys(store.routingRules), ["rose"]);
  assert.deepEqual(store.show.lineupIds, [alex.id]);
  assert.equal((await record(store, "routed", Date.now())).participantId, alex.id);

  await store.beginStreamSession({ roomId: "other-live", hostUsername: "Other" });
  assert.deepEqual(store.snapshot().roomPresets.saved, []);
  assert.deepEqual(Object.keys(store.routingRules), []);
  await assert.rejects(store.applyRoomPreset(firstShow, opening), /active show changed/);

  const reopened = new ShowStore(store.dataDirectory);
  await reopened.initialize();
  await reopened.beginStreamSession({ roomId: "second-live", hostUsername: "example" });
  assert.equal(reopened.snapshot().roomPresets.activeId, opening);
  const [restored] = reopened.show.participants.filter(item => item.role === "guest");
  assert.equal(restored.tiktokUserId, "alex-id");
  assert.notEqual(restored.id, alex.id);
  assert.deepEqual(reopened.show.lineupIds, [restored.id]);
  assert.equal((await record(reopened, "after-reconnect", Date.now())).participantId, restored.id);
});

test("switching named presets preserves already credited gifts and keeps live discovery in the ledger", async t => {
  const store = await openStore(t);
  await store.beginStreamSession({ roomId: "live", hostUsername: "host" });
  const showId = store.show.id;
  await store.upsertDiscoveredParticipants([{ userId: "alex-id", handle: "alex" }, { userId: "bee-id", handle: "bee" }]);
  const [alex, bee] = store.show.participants.filter(item => item.role === "guest");
  await store.setRoutingRule("Rose", alex);
  await store.saveRoomPreset(showId, "Opening", [alex.id]);
  const opening = store.snapshot().roomPresets.activeId;
  await store.setRoutingRule("Rose", bee);
  await store.saveRoomPreset(showId, "Second act", [bee.id]);
  const before = await record(store, "before-change", Date.now());
  assert.equal(before.participantId, bee.id);

  await store.applyRoomPreset(showId, opening);
  await store.upsertDiscoveredParticipants([{ userId: "bee-id", handle: "bee", name: "Bee" }]);
  assert.equal(store.show.gifts[0].participantId, bee.id);
  assert.deepEqual(store.snapshot().scores.map(score => score.participant.id), [alex.id]);
  assert.equal((await record(store, "after-change", Date.now())).participantId, alex.id);
  await store.saveRoomPreset(showId, "OPENING", [alex.id]);
  assert.equal(store.snapshot().roomPresets.saved.length, 2);

  await store.applyRoomPreset(showId, "");
  assert.equal(store.show.lineupIds, null);
  assert.equal(store.snapshot().scores.length, 2);
});

test("migrates older global rules to the previously active room", async t => {
  const store = await openStore(t);
  const oldShow = store.createShow({ title: "Old show", hostUsername: "oldhost" });
  delete oldShow.rounds;
  oldShow.streamSessionId = "older-live";
  await writeFile(store.statePath, JSON.stringify(oldShow));
  await writeFile(store.routingPath, JSON.stringify({ rose: { giftName: "Rose", guest: { handle: "alex" } } }));
  const reopened = new ShowStore(store.dataDirectory);
  await reopened.initialize();
  assert.deepEqual(reopened.show.rounds, []);
  assert.deepEqual(Object.keys(reopened.routingRules), ["rose"]);
  await reopened.beginStreamSession({ roomId: "different-live", hostUsername: "different" });
  assert.deepEqual(Object.keys(reopened.routingRules), []);
  await reopened.beginStreamSession({ roomId: "oldhost-next-live", hostUsername: "oldhost" });
  assert.deepEqual(Object.keys(reopened.routingRules), ["rose"]);
});

test("rounds use completed gift receipt time and keep recording gifts before, between, and after rounds", async t => {
  const store = await openStore(t);
  await store.beginStreamSession({ roomId: "live", hostUsername: "host" });
  const showId = store.show.id;
  const now = Date.now();
  await record(store, "before", now - 1);
  await assert.rejects(store.startRound(showId, 0, now), /duration/);
  await store.startRound(showId, 10, now);
  const first = store.activeRound.id;
  await assert.rejects(store.startRound(showId, 10, now + 10), /End the current round/);
  assert.equal((await record(store, "during", now)).roundId, first);
  await record(store, "streak-start", now + 2, { repeatEnd: false, giftDetails: { giftName: "Rose", diamondCount: 10, giftType: 1 } });
  await store.endRound(first, now + 5_000);
  assert.equal((await record(store, "delayed", now + 4_999)).roundId, first);
  assert.equal((await record(store, "at-end", now + 5_000)).roundId, null);
  await store.resetScores();
  await store.startRound(showId, 10, now + 6_000);
  const second = store.activeRound.id;
  await store.endRound(first, now + 7_000);
  assert.equal(store.activeRound.id, second);
  assert.equal((await record(store, "streak-end", now + 7_000, { repeatEnd: true, giftDetails: { giftName: "Rose", diamondCount: 10, giftType: 1 } })).roundId, second);
  assert.equal((await record(store, "during", now + 8_000)).roundId, first);
  assert.equal((await record(store, "at-deadline", now + 16_000)).roundId, null);
  await store.endRound(second, now + 20_000);
  assert.equal(store.show.rounds[1].endedAt, new Date(now + 16_000).toISOString());

  const reopened = new ShowStore(store.dataDirectory);
  await reopened.initialize();
  const snapshot = reopened.snapshot();
  assert.equal(snapshot.show.gifts.length, 6);
  assert.equal(snapshot.roundScores[first][0].points, 20);
  assert.equal(snapshot.roundScores[second][0].points, 10);
  const ledger = await readFile(path.join(store.dataDirectory, `${showId}.jsonl`), "utf8");
  assert.equal(ledger.trim().split("\n").length, 8);
});

test("finalizes a round that expires while the app is closed at its scheduled deadline", async t => {
  const store = await openStore(t);
  await store.beginStreamSession({ roomId: "live", hostUsername: "host" });
  await store.startRound(store.show.id, 1, Date.now() - 5_000);
  const deadline = store.activeRound.deadlineAt;
  const reopened = new ShowStore(store.dataDirectory);
  await reopened.initialize();
  assert.equal(reopened.activeRound, null);
  assert.equal(reopened.show.rounds[0].endedAt, deadline);
});
