import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { AudienceStudio } from "../src/audience.js";

const now = Date.parse("2026-12-11T12:00:00Z");
const show = { show: { hostUsername: "host", rounds: [], gifts: [] }, scores: [] };
const event = (type, name, count = 1, text = "", points = 0) => ({
  viewer: { key: "handle:" + name, name, handle: name }, at: now + 100, type, count, text, points
});

async function setup(t, widgets) {
  const directory = await mkdtemp(path.join(tmpdir(), "scorekeeper-widget-options-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const studio = new AudienceStudio(path.join(directory, "widgets.json"));
  const room = studio.room("host", "session-id");
  for (const widget of widgets) await studio.configure(room, widget);
  return { studio, room };
}

test("guest rankings display guest scores and keep gift-sender rankings separate", async t => {
  const { studio, room } = await setup(t, [{ type: "ranking" }, { type: "ranking", metric: "viewers" }]);
  const snapshot = {
    show: { ...show.show, gifts: [{ scoreable: true, sender: { name: "Viewer", handle: "viewer" }, gift: { totalValue: 30 } }] },
    scores: [
      { participant: { id: "host", name: "Host", role: "host" }, points: 100 },
      { participant: { id: "first", name: "First guest", role: "guest" }, points: 10 },
      { participant: { id: null, name: "Unassigned" }, points: 20 },
      { participant: { id: "second", name: "Second guest", role: "guest" }, points: 30 }
    ]
  };
  const [guests, viewers] = studio.snapshot(room, snapshot);
  const standings = rows => rows.map(({ name, points }) => [name, points]);
  assert.deepEqual(standings(guests.rows), [["Second guest", 30], ["First guest", 10]]);
  assert.deepEqual(standings(viewers.rows), [["Viewer", 30]]);
  assert.deepEqual(studio.snapshot(room, { ...snapshot, scores: snapshot.scores.slice(0, 1) })[0].rows, []);
});

test("multi-goal counts independent audiences once and waits for every enabled goal", async t => {
  const { studio, room } = await setup(t, [{
    type: "goal", goalMode: "board", goalSenders: 2, goalLikes: 10, goalFollows: 1,
    goalSendersLabel: "Crew support", action: "stop"
  }]);
  const widget = room.widgets[0];
  await studio.control(room, widget.id, "start", now);
  studio.record(room, event("gift", "lex", 3, "Rose", 3));
  studio.record(room, event("gift", "lex", 10, "Rose", 10));
  studio.record(room, event("follow", "lex"));
  studio.record(room, event("like", "lex", 12));
  let [snapshot] = studio.snapshot(room, show, [], now + 500);
  assert.equal(snapshot.running, true);
  assert.deepEqual(snapshot.rows.map(({ name, points }) => [name, points]), [
    ["Crew support", 1], ["Likes", 12], ["New followers", 1]
  ]);
  await studio.control(room, widget.id, "adjust-follows", now + 600, -1);
  studio.record(room, { ...event("follow", "ivy"), at: now + 700 });
  studio.record(room, { ...event("gift", "ivy"), at: now + 800 });
  [snapshot] = studio.snapshot(room, show, [], now + 900);
  assert.equal(snapshot.running, false);
  assert.deepEqual(snapshot.rows.map(row => row.points), [2, 12, 1]);
});

test("gift targets, scoped check-in triggers, and resettable likes rankings use their own rules", async t => {
  const { studio, room } = await setup(t, [
    { type: "counter", options: "Rose | 3\nGalaxy | 2", duration: 1, action: "increase", showContributors: true, showGiftValue: true },
    { type: "checkin", checkinTriggers: ["chat", "share"], checkinStyle: "weekly" },
    { type: "ranking", metric: "likes" },
    { type: "wheel", options: "Amber | 2\nTeal", wheelPointer: "right" }
  ]);
  const [counter, checkin, ranking, wheel] = room.widgets;
  await studio.control(room, counter.id, "start", now);
  await studio.control(room, checkin.id, "start", now);
  studio.record(room, event("gift", "lex", 3, "Rose", 15));
  studio.record(room, event("share", "lex"));
  studio.record(room, event("like", "lex", 10));
  await studio.control(room, ranking.id, "start", now + 300);
  studio.record(room, { ...event("like", "ivy", 4), at: now + 400 });
  studio.record(room, { ...event("gift", "ivy", 3, "Rose", 15), at: now + 2000 });
  await studio.control(room, wheel.id, "draw-fast", now + 2100);
  const [counted, checked, ranked, drawn] = studio.snapshot(room, show, [], now + 2200);
  assert.deepEqual(counted.rows.map(({ name, points, target, coinValue }) => [name, points, target, coinValue]), [
    ["Rose", 3, 6, 15], ["Galaxy", 0, 2, 0]
  ]);
  assert.deepEqual(counted.rows[0].contributors, [{ name: "lex", points: 3 }]);
  assert.equal(checked.checkin.type, "share");
  assert.equal(checked.rows.length, 1);
  assert.deepEqual(ranked.rows.map(row => row.points), [4]);
  assert.equal(drawn.history[0].fast, true);
});
