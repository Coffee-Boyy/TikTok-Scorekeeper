import test from "node:test";
import assert from "node:assert/strict";
import { calculateScores, extractRecipient, inferParticipantId, normalizeGift } from "../src/gifts.js";
import { liveInteraction } from "../src/audience.js";
import { viewerIdentity } from "../src/formats.js";

const participants = [
  { id: "host", role: "host", name: "Host", handle: "host_name", tiktokUserId: "100" },
  { id: "guest", role: "guest", name: "Guest", handle: "guest_name", tiktokUserId: "200" }
];

test("keeps host-directed gifts unassigned in a multi-guest show", () => {
  assert.deepEqual(inferParticipantId({ receiverUserId: "100" }, participants), {
    participantId: null,
    method: "unassigned"
  });
  assert.equal(inferParticipantId({ receiver: { uniqueId: "host_name" } }, participants).participantId, null);
  const show = {
    participants,
    gifts: [{ participantId: "host", scoreable: true, gift: { totalValue: 10, repeatCount: 1 } }]
  };
  const scores = calculateScores(show);
  assert.equal(scores.some(score => score.participant.id === "host"), false);
  assert.equal(scores.find(score => score.participant.id === null).points, 10);
});

test("attributes a gift using a receiver user ID", () => {
  assert.deepEqual(inferParticipantId({ receiverUserId: "200" }, participants), {
    participantId: "guest",
    method: "recipient-id"
  });
});

test("attributes current connector payloads using toMemberId", () => {
  assert.deepEqual(inferParticipantId({ toMemberId: "200" }, participants), {
    participantId: "guest",
    method: "recipient-id"
  });
});

test("retains a Group LIVE recipient even before guests are discovered", () => {
  const raw = { toMemberId: "7504871949681181703", toMemberNickname: "Guest name" };
  assert.deepEqual(extractRecipient(raw), {
    userId: "7504871949681181703",
    name: "Guest name"
  });
  assert.deepEqual(normalizeGift(raw, []).recipient, extractRecipient(raw));
});

test("reads gift metadata from the current v3 gift object", () => {
  const event = normalizeGift({
    giftId: "88",
    gift: { name: "Galaxy", type: 0, diamondCount: 1000 },
    toMemberId: "200",
    repeatCount: 2,
    repeatEnd: 1
  }, participants);
  assert.equal(event.gift.name, "Galaxy");
  assert.equal(event.gift.totalValue, 2000);
  assert.equal(event.participantId, "guest");
});

test("matches a raw gift sender to the same viewer in other LIVE interactions", () => {
  const user = { id: 7504871949681181700, idStr: "7504871949681181703", displayId: "sample_viewer", nickname: "Viewer" };
  const event = normalizeGift({ user }, participants);
  assert.deepEqual(event.sender, { userId: "7504871949681181703", handle: "sample_viewer", name: "Viewer" });
  assert.deepEqual(viewerIdentity(event.sender), liveInteraction("like", { user, count: 3 }, Date.now()).viewer);

  const legacy = normalizeGift({ user: { userId: "123", uniqueId: "legacy_viewer" } }, participants);
  assert.deepEqual(legacy.sender, { userId: "123", handle: "legacy_viewer", name: "legacy_viewer" });
});

test("leaves ambiguous multi-guest events unassigned", () => {
  assert.equal(inferParticipantId({}, participants).participantId, null);
});

test("does not score an in-progress streak update", () => {
  const event = normalizeGift({
    giftId: "1",
    giftDetails: { giftName: "Rose", giftType: 1, diamondCount: 1 },
    repeatCount: 4,
    repeatEnd: false
  }, [participants[0]], new Date("2026-01-01T00:00:00Z"));
  assert.equal(event.scoreable, false);
  assert.equal(event.gift.totalValue, 4);
});

test("scores only completed gifts", () => {
  const show = {
    participants,
    gifts: [
      { participantId: "guest", scoreable: false, gift: { totalValue: 2, repeatCount: 2 } },
      { participantId: "guest", scoreable: true, gift: { totalValue: 5, repeatCount: 5 } }
    ]
  };
  const guest = calculateScores(show).find(score => score.participant.id === "guest");
  assert.equal(guest.points, 5);
  assert.equal(guest.coins, 5);
  assert.equal(guest.gifts, 5);
  assert.equal(guest.events, 1);
});
