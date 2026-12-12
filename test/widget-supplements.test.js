import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AudienceStudio } from "../src/audience.js";

const first = Date.parse("2026-12-11T20:00:00.000Z");
const viewer = { key: "id:2", name: "Quinn" };
const emptyShow = { show: { rounds: [], gifts: [], participants: [] } };

async function setup(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "scorekeeper-widget-supplements-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const studio = new AudienceStudio(path.join(directory, "widgets.json"));
  await studio.initialize();
  return { studio, room: studio.room("test-room", "live-1") };
}

test("gift boards paginate, cycle while running, and preserve scores while pages change", async t => {
  const { studio, room } = await setup(t);
  await studio.configure(room, {
    type: "board", boardTiles: "Rose | Center\nGalaxy | Group\nTulip | Solo", boardColumns: 2,
    boardRows: 1, boardCycle: 10, duration: 60
  });
  const id = room.widgets[0].id;
  await studio.control(room, id, "start", first);
  studio.record(room, { type: "gift", at: first + 10, text: "rose", count: 3, points: 3, viewer });
  studio.record(room, { type: "gift", at: first + 20, text: "Tulip", count: 2, points: 18, viewer });
  const initial = studio.snapshot(room, emptyShow, [], first + 5000)[0];
  assert.equal(initial.board.page, 1);
  assert.equal(initial.board.pages, 2);
  assert.deepEqual(initial.rows, [{ name: "Center", points: 3 }, { name: "Group", points: 0 }]);
  const cycled = studio.snapshot(room, emptyShow, [], first + 11_000)[0];
  assert.deepEqual(cycled.rows, [{ name: "Solo", points: 2 }]);

  await studio.control(room, id, "pause", first + 12_000);
  await studio.control(room, id, "board-next", first + 13_000);
  assert.equal(studio.snapshot(room, emptyShow, [], first + 23_000)[0].board.page, 1);
  await studio.control(room, id, "start", first + 23_000);
  assert.equal(studio.snapshot(room, emptyShow, [], first + 32_000)[0].board.page, 1);
  assert.equal(studio.snapshot(room, emptyShow, [], first + 34_000)[0].board.page, 2);
});

test("round-linked gift tiles can show only coins currently assigned to their performer", async t => {
  const { studio, room } = await setup(t);
  await studio.configure(room, {
    type: "board", boardMetric: "round-points", boardTiles: "Rose | All Roses\nRose | Nyla | 1 | X | @nyla"
  });
  const show = {
    rounds: [{ id: "old" }, { id: "new" }],
    participants: [{ id: "p1", handle: "nyla" }],
    gifts: [
      { roundId: "old", scoreable: true, participantId: "p1", gift: { name: "Rose", totalValue: 20 } },
      { roundId: "new", scoreable: true, participantId: "p1", gift: { name: "Rose", totalValue: 5 } },
      { roundId: "new", scoreable: true, participantId: "p2", gift: { name: "Rose", totalValue: 6 } },
      { roundId: "new", scoreable: false, participantId: "p1", gift: { name: "Rose", totalValue: 15 } }
    ]
  };
  assert.deepEqual(studio.snapshot(room, { show })[0].rows, [{ name: "All Roses", points: 11 }, { name: "Nyla", points: 5 }]);
});

test("label printing queues selected activity, prints one or continuously, and caps the paper", async t => {
  const { studio, room } = await setup(t);
  await studio.configure(room, {
    type: "printer", printerEvents: ["gift", "chat"], printerMinCoins: 10, printerTape: 2, printerStyle: "color"
  });
  const id = room.widgets[0].id;
  const printer = () => studio.snapshot(room, emptyShow)[0].printer;
  await studio.control(room, id, "start", first);
  const record = (type, text, points = 0) => studio.record(room, { type, text, points, count: 1, at: first + 1, viewer });
  record("gift", "Rose", 1);
  record("follow", "Unused follow");
  record("gift", "Galaxy", 99);
  record("chat", "First comment");
  assert.deepEqual(printer(), { queued: 2, continuous: false, labels: [] });
  await studio.control(room, id, "print-next", first + 2);
  assert.equal(printer().queued, 1);
  assert.equal(printer().labels[0].text, "Galaxy");
  await studio.control(room, id, "print-continuous", first + 3);
  assert.equal(printer().queued, 0);
  record("chat", "Next comment");
  assert.deepEqual(printer().labels.map(item => item.text), ["First comment", "Next comment"]);
  await studio.control(room, id, "printer-clear", first + 4);
  assert.deepEqual(printer(), { queued: 0, continuous: true, labels: [] });
});
