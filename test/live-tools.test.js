import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { AudienceStudio, liveInteraction } from "../src/audience.js";
import { formatResult } from "../src/formats.js";
import { normalizeGift } from "../src/gifts.js";
import { sessionBundle, workbook } from "../src/reports.js";
import { RoomSharing } from "../src/sharing.js";
import { ShowStore } from "../src/store.js";

async function directoryFor(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "scorekeeper-live-tools-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function liveStore(t) {
  const store = new ShowStore(await directoryFor(t));
  await store.initialize();
  await store.beginStreamSession({ roomId: "room-42", hostUsername: "fixture" });
  await store.upsertDiscoveredParticipants([
    { userId: "guest-a", handle: "a_guest", name: "Alex" },
    { userId: "guest-b", handle: "b_guest", name: "Bee" },
    { userId: "guest-c", handle: "c_guest", name: "Cam" }
  ]);
  return store;
}

async function record(store, id, now, name, points, viewer = "viewer-1", receiverUserId) {
  const raw = { msgId: id, user: { userId: viewer, nickname: "Viewer" }, receiverUserId, gift: { name, diamondCount: points } };
  const gift = normalizeGift(raw, store.show.participants, new Date(now));
  await store.recordGift(gift, raw);
  return gift;
}

test("featured gifts bind a viewer within a formatted round and challengers can trigger revival", async t => {
  const store = await liveStore(t);
  const [alex, bee, cam] = store.show.participants.filter(item => item.role === "guest");
  const now = Date.now();
  await store.setRoutingRule("Rose", bee);
  await store.setFormat(store.show.id, { mode: "duel", members: [alex.id, bee.id, cam.id], bindGifts: true, rotate: true, revivalSeconds: 30 });
  await store.startRound(store.show.id, 10, now);
  const first = store.activeRound.id;
  assert.deepEqual(store.activeRound.format.stageIds, [alex.id, bee.id]);
  await record(store, "featured", now + 10, "Rose", 15);
  const later = await record(store, "later", now + 20, "Train", 100);
  assert.equal(later.participantId, bee.id);
  assert.equal(later.assignmentMethod, "viewer-binding");
  await store.endRound(first, now + 100);
  assert.equal(store.snapshot().roundResults[first].winnerId, bee.id);
  await store.startRound(store.show.id, 10, now + 200, "revival");
  assert.equal(store.activeRound.format.phase, "revival");
  assert.deepEqual(store.activeRound.format.stageIds, [alex.id, bee.id]);
  const unbound = await record(store, "after-switch", now + 220, "Train", 25);
  assert.equal(unbound.participantId, null);
  await store.bindViewer(unbound.id, alex.id, "future");
  assert.equal((await record(store, "manual-binding", now + 250, "Train", 20)).participantId, alex.id);
  assert.equal(later.participantId, bee.id);
});

test("prepares a team lineup without scoring gifts, applies idle decay, and rotates Multi PK positions", async t => {
  const store = await liveStore(t);
  const [alex, bee, cam] = store.show.participants.filter(item => item.role === "guest");
  await store.addRoomGuest(store.show.id, "dove");
  const dove = store.show.participants.at(-1);
  const now = Date.now();
  await store.setFormat(store.show.id, {
    mode: "teams", members: [bee.id, alex.id], teams: ["Blue", "Pink"], decayPoints: 2, decaySeconds: 2
  });
  await store.setRoundReady(store.show.id, true);
  assert.deepEqual(store.show.readyLineup.lineupIds, [bee.id, alex.id]);
  assert.equal((await record(store, "before-ready", now - 100, "Rose", 10, "viewer-1", "guest-b")).roundId, null);
  await store.startRound(store.show.id, 15, now);
  const round = store.activeRound;
  assert.deepEqual(round.lineupIds, [bee.id, alex.id]);
  assert.equal(store.show.readyLineup, null);
  const gift = await record(store, "team", now + 1000, "Rose", 10, "viewer-1", "guest-b");
  const scores = store.roundBaseScores(round);
  const result = formatResult(round, scores, [gift], now + 7000);
  assert.deepEqual(result.teams, [{ name: "Blue", points: 4 }, { name: "Pink", points: 0 }]);
  await store.endRound(round.id, now + 7100);
  await store.setFormat(store.show.id, { mode: "multi", members: [alex.id, bee.id, cam.id, dove.id], positions: 3, rotate: true });
  await store.startRound(store.show.id, 15, now + 8000);
  assert.deepEqual(store.activeRound.lineupIds, [alex.id, bee.id, cam.id]);
  await store.endRound(store.activeRound.id, now + 8100);
  await store.startRound(store.show.id, 15, now + 9000);
  assert.deepEqual(store.activeRound.lineupIds, [bee.id, cam.id, dove.id]);
});

test("solo stage scores gifts and counts configured comment and like votes toward milestones", async t => {
  const store = await liveStore(t);
  const guest = store.show.participants.find(item => item.role === "guest");
  const now = Date.now();
  await store.setFormat(store.show.id, { mode: "solo", members: [guest.id], stages: [10, 20], commentVotes: 5, likeVotes: 2, overtimeSeconds: 15 });
  await store.startRound(store.show.id, 10, now);
  const round = store.activeRound.id;
  assert.equal((await record(store, "solo", now + 10, "Rose", 10)).participantId, guest.id);
  const event = (type, at, values) => liveInteraction(type, { user: { userId: "viewer-2" }, ...values }, at);
  assert.equal(store.addRoundInteraction(event("chat", now + 30, { content: "Alex" })), true);
  assert.equal(store.addRoundInteraction(event("chat", now + 32, { content: "Alex" })), false);
  assert.equal(store.addRoundInteraction(event("like", now + 35, { count: 10 })), true);
  assert.equal(store.snapshot().roundScores[round][0].points, 20);
  assert.equal(store.snapshot().roundResults[round].completedStages, 2);
  await store.endRound(round, now + 40);
  await store.startRound(store.show.id, 1, now + 50, "fever");
  assert.equal(Date.parse(store.activeRound.deadlineAt) - Date.parse(store.activeRound.startedAt), 15000);
});

test("audience tools count supported events, expire polls, and preserve check-ins across broadcasts", async t => {
  const studio = new AudienceStudio(path.join(await directoryFor(t), "audience.json"));
  await studio.initialize();
  const room = studio.room("fixture", "first");
  for (const input of [
    { type: "poll", options: "Blue\nPink", duration: 20 }, { type: "checkin", trigger: "chat" },
    { type: "goal", metric: "likes", target: 10 }, { type: "counter", options: "Rose", target: 2, action: "double" },
    { type: "timer", timerMode: "marathon", duration: 30, extension: 2 },
    { type: "raffle", source: "checkins", winners: 1 }
  ]) await studio.configure(room, input);
  const [poll, checkin, goal, counter, timer, raffle] = room.widgets;
  const now = Date.parse("2026-12-10T06:00:00Z");
  for (const widget of room.widgets) await studio.control(room, widget.id, "start", now);
  const viewer = { key: "id:1", name: "Viewer One", handle: "one" };
  const vote = { type: "chat", id: "vote-1", viewer, at: now + 100, count: 1, text: "BLUE" };
  assert.equal(studio.record(room, vote), true);
  assert.equal(studio.record(room, vote), false);
  studio.record(room, { ...vote, id: "vote-2", text: "Pink" });
  studio.record(room, { ...vote, id: "too-late", viewer: { key: "id:2", name: "Viewer Two" }, at: now + 20001, text: "Pink" });
  studio.record(room, { ...vote, type: "like", id: "likes", count: 7 });
  studio.record(room, { ...vote, type: "gift", id: "gift", text: "Rose", points: 5, count: 2 });
  assert.deepEqual(poll.run.counts, { 0: 1 });
  assert.equal(goal.run.counts.goal, 7);
  assert.equal(counter.run.targets[0], 4);
  assert.equal(timer.run.deadline, now + 40000);
  assert.equal(checkin.run.result.length, 1);
  await studio.control(room, raffle.id, "draw", now + 500);
  assert.equal(raffle.runs.length, 1);
  studio.room("fixture", "second");
  await studio.control(room, checkin.id, "start", now + 86400000);
  studio.record(room, { ...vote, id: "next-day", at: now + 86400001 });
  assert.equal(room.attendance["id:1"].streak, 2);
  await studio.save();
  const reopened = new AudienceStudio(studio.file);
  await reopened.initialize();
  assert.equal(reopened.room("fixture", "second").attendance["id:1"].points, 2);
});

test("archives sessions, previews report-only allocations, and exports workbook and device bundles", async t => {
  const store = await liveStore(t);
  const id = store.show.id;
  const now = Date.now();
  await record(store, "allocated", now, "Rose", 40, "viewer-1", "guest-a");
  await record(store, "unallocated", now + 200, "=1+1", 20);
  const rawPath = path.join(store.dataDirectory, id + ".jsonl");
  const raw = await readFile(rawPath, "utf8");
  await store.beginStreamSession({ roomId: "next-42", hostUsername: "fixture" });
  const original = await store.report(id);
  assert.equal(original.unassigned, 20);
  const preview = await store.report(id, "timing");
  assert.equal(preview.unassigned, 0);
  assert.equal(preview.adjustments[0].guest, "Alex");
  assert.equal((await store.report(id)).unassigned, 20);
  const report = await store.changeReport(id, "apply", "timing");
  assert.equal(report.adjusted, 20);
  assert.equal(await readFile(rawPath, "utf8"), raw);
  const archive = unzipSync(workbook(report));
  assert.match(strFromU8(archive["xl/workbook.xml"]), /Adjustments/);
  assert.match(strFromU8(archive["xl/worksheets/sheet2.xml"]), /inlineStr.*=1\+1/);
  await store.changeReport(id, "exclude");
  assert.equal((await store.historyList()).find(item => item.id === id).excluded, true);
  const bundle = sessionBundle(await store.reportShow(id), "Broadcast PC");
  const other = new ShowStore(await directoryFor(t));
  await other.initialize();
  const imported = await other.history.importBundle(bundle, other.show.id);
  assert.equal((await other.report(imported)).device, "Broadcast PC");
  await assert.rejects(other.history.importBundle(bundle, other.show.id), /already/);
  bundle.show.id = "second-desktop-same-room";
  await other.history.importBundle(bundle, other.show.id);
  assert.equal((await other.historyList()).filter(item => item.duplicate).length, 2);
});

test("sharing scopes ranking and report invitations, joins a peer, and enforces revocation", async t => {
  const directory = await directoryFor(t);
  const local = new RoomSharing(path.join(directory, "local.json"), "<html></html>",
    room => ({ rows: [{ name: "Alex", key: "id:123", points: room === "fixture" ? 10 : 0 }], viewers: [] }),
    async room => [{ title: room }]);
  const peer = new RoomSharing(path.join(directory, "peer.json"), "", () => ({ rows: [], viewers: [] }), async () => []);
  await local.start("127.0.0.1", "Studio A", 0);
  t.after(() => local.stop());
  const rankings = new URL(await local.invite("fixture", "Browser source", "rankings"));
  const headers = { Authorization: "Bearer " + rankings.hash.slice(1) };
  assert.equal((await fetch(rankings.origin + "/rankings")).status, 401);
  assert.equal((await fetch(rankings.origin + "/reports", { headers })).status, 403);
  await peer.addPeer(rankings.href);
  assert.equal(peer.peers[0].rows[0].points, 10);
  const reports = new URL(await local.invite("fixture", "Analyst", "reports"));
  const response = await fetch(reports.origin + "/reports", { headers: { Authorization: "Bearer " + reports.hash.slice(1) } });
  assert.deepEqual((await response.json()).sessions, [{ title: "fixture" }]);
  await local.revoke(local.invites[0].id);
  await peer.refreshPeers();
  assert.equal(peer.peers[0].rows.length, 0);
  assert.match(peer.peers[0].status, /revoked/);
});
