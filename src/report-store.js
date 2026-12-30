import { DatabaseSync } from "node:sqlite";
import path from "node:path";

const pointsFor = event => Number(event.gift?.totalValue) || Number(event.gift?.repeatCount) || 1;
const coinsFor = event => Number(event.gift?.totalValue) || 0;
const quantityFor = event => Number(event.gift?.repeatCount) || 1;
const localDay = value => {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

function parseDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) throw new Error("Choose a valid report date.");
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new Error("Choose a valid report date.");
  }
  return date;
}

export class ReportStore {
  constructor(dataDirectory) {
    this.database = new DatabaseSync(path.join(dataDirectory, "reports.sqlite"));
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS shows (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        host_username TEXT NOT NULL,
        created_at TEXT NOT NULL,
        stream_session_id TEXT NOT NULL,
        snapshot_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gifts (
        show_id TEXT NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        received_at TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_handle TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        gift_name TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        coins REAL NOT NULL,
        points REAL NOT NULL,
        scoreable INTEGER NOT NULL,
        participant_id TEXT,
        assignment_method TEXT NOT NULL,
        event_json TEXT NOT NULL,
        PRIMARY KEY (show_id, id)
      );
      CREATE INDEX IF NOT EXISTS gifts_by_time ON gifts(received_at);
    `);
    this.upsertShow = this.database.prepare(`INSERT INTO shows
      (id, title, host_username, created_at, stream_session_id, snapshot_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, host_username=excluded.host_username,
        created_at=excluded.created_at, stream_session_id=excluded.stream_session_id,
        snapshot_json=excluded.snapshot_json`);
    this.upsertGift = this.database.prepare(`INSERT INTO gifts
      (show_id, id, received_at, sender_id, sender_handle, sender_name, gift_name,
       quantity, coins, points, scoreable, participant_id, assignment_method, event_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(show_id, id) DO UPDATE SET received_at=excluded.received_at,
        sender_id=excluded.sender_id, sender_handle=excluded.sender_handle,
        sender_name=excluded.sender_name, gift_name=excluded.gift_name,
        quantity=excluded.quantity, coins=excluded.coins, points=excluded.points,
        scoreable=excluded.scoreable, participant_id=excluded.participant_id,
        assignment_method=excluded.assignment_method, event_json=excluded.event_json`);
    this.deleteGift = this.database.prepare("DELETE FROM gifts WHERE show_id = ? AND id = ?");
    this.savedEvents = new Map();
  }

  save(show) {
    const snapshot = JSON.stringify(show);
    const previous = this.savedEvents.get(show.id) || new Map(this.database
      .prepare("SELECT id, event_json FROM gifts WHERE show_id = ?").all(show.id)
      .map(row => [row.id, row.event_json]));
    const current = new Map(show.gifts.map(event => [event.id, JSON.stringify(event)]));
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.upsertShow.run(show.id, show.title, show.hostUsername || "", show.createdAt,
        show.streamSessionId || "", snapshot);
      for (const event of show.gifts) {
        const serialized = current.get(event.id);
        if (previous.get(event.id) === serialized) continue;
        this.upsertGift.run(show.id, event.id, event.receivedAt, event.sender?.userId || "",
          event.sender?.handle || "", event.sender?.name || "", event.gift?.name || "",
          quantityFor(event), coinsFor(event), pointsFor(event), event.scoreable ? 1 : 0,
          event.participantId || null, event.assignmentMethod || "", serialized);
      }
      for (const eventId of previous.keys()) {
        if (!current.has(eventId)) this.deleteGift.run(show.id, eventId);
      }
      this.database.exec("COMMIT");
      this.savedEvents.set(show.id, current);
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  listShows() {
    return this.database.prepare(`SELECT s.id, s.title, s.host_username AS hostUsername,
        s.created_at AS createdAt, s.stream_session_id AS streamSessionId,
        COUNT(g.id) AS events, COALESCE(SUM(g.quantity), 0) AS gifts,
        COALESCE(SUM(g.coins), 0) AS coins, COALESCE(SUM(g.points), 0) AS points,
        COALESCE(SUM(CASE WHEN g.id IS NOT NULL AND g.participant_id IS NULL THEN 1 ELSE 0 END), 0) AS unassignedEvents
      FROM shows s LEFT JOIN gifts g ON g.show_id = s.id AND g.scoreable = 1
      WHERE s.stream_session_id <> '' OR EXISTS (SELECT 1 FROM gifts any_gift WHERE any_gift.show_id = s.id)
      GROUP BY s.id ORDER BY s.created_at DESC`).all();
  }

  showDetail(showId) {
    const row = this.database.prepare("SELECT snapshot_json FROM shows WHERE id = ?").get(showId);
    return row ? JSON.parse(row.snapshot_json) : null;
  }

  daily(date) {
    const start = parseDay(date);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
    const rows = this.database.prepare(`SELECT g.show_id, g.id, g.received_at, g.sender_id,
        g.sender_handle, g.sender_name, g.gift_name, g.quantity, g.coins, g.points,
        g.participant_id, s.title, s.host_username AS hostUsername
      FROM gifts g JOIN shows s ON s.id = g.show_id
      WHERE g.scoreable = 1 AND g.received_at >= ? AND g.received_at < ?
      ORDER BY g.received_at`).all(start.toISOString(), end.toISOString());
    const shows = new Map();
    const guests = new Map();
    const giftTypes = new Map();
    const senders = new Set();
    const totals = { events: 0, gifts: 0, coins: 0, points: 0, unassignedEvents: 0, unknownValueEvents: 0 };
    for (const row of rows) {
      let show = shows.get(row.show_id);
      if (!show) {
        const snapshot = this.showDetail(row.show_id);
        show = { id: row.show_id, title: row.title, hostUsername: row.hostUsername,
          participants: new Map(snapshot.participants.map(item => [item.id, item])),
          events: 0, gifts: 0, coins: 0, points: 0 };
        shows.set(row.show_id, show);
      }
      for (const target of [totals, show]) {
        target.events++;
        target.gifts += row.quantity;
        target.coins += row.coins;
        target.points += row.points;
      }
      if (!row.participant_id || !show.participants.has(row.participant_id)) totals.unassignedEvents++;
      if (row.coins === 0) totals.unknownValueEvents++;
      senders.add(row.sender_id ? `id:${row.sender_id}` : `handle:${row.sender_handle.toLowerCase() || row.sender_name.toLowerCase()}`);
      const participant = show.participants.get(row.participant_id);
      const guestKey = participant?.tiktokUserId ? `id:${participant.tiktokUserId}`
        : participant?.handle ? `handle:${participant.handle.toLowerCase()}`
          : row.participant_id ? `${row.show_id}:${row.participant_id}` : "unassigned";
      const guest = guests.get(guestKey) || { name: participant?.name || "Unassigned", showTitles: new Set(), points: 0, gifts: 0 };
      guest.points += row.points;
      guest.gifts += row.quantity;
      guest.showTitles.add(row.title);
      guests.set(guestKey, guest);
      const gift = giftTypes.get(row.gift_name) || { name: row.gift_name, gifts: 0, coins: 0 };
      gift.gifts += row.quantity;
      gift.coins += row.coins;
      giftTypes.set(row.gift_name, gift);
    }
    return {
      date, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...totals, uniqueGifters: senders.size,
      shows: [...shows.values()].map(({ participants, ...show }) => show).sort((a, b) => b.points - a.points),
      guests: [...guests.values()].map(({ showTitles, ...guest }) => ({
        ...guest, showTitle: showTitles.size === 1 ? [...showTitles][0] : `${showTitles.size} shows`
      })).sort((a, b) => b.points - a.points),
      giftTypes: [...giftTypes.values()].sort((a, b) => b.coins - a.coins || b.gifts - a.gifts).slice(0, 10)
    };
  }

  range(from, to) {
    const start = parseDay(from);
    const last = parseDay(to);
    const dayCount = Math.round((Date.UTC(last.getFullYear(), last.getMonth(), last.getDate()) -
      Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) / 86_400_000) + 1;
    if (dayCount < 1 || dayCount > 366) throw new Error("Choose a date range of 1 to 366 days.");
    const end = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
    const rows = this.database.prepare(`SELECT g.show_id, g.received_at, g.sender_id,
        g.sender_handle, g.sender_name, g.gift_name, g.quantity, g.coins, g.points,
        g.participant_id, s.title, s.host_username AS hostUsername, s.created_at AS createdAt
      FROM gifts g JOIN shows s ON s.id = g.show_id
      WHERE g.scoreable = 1 AND g.received_at >= ? AND g.received_at < ?
      ORDER BY g.received_at`).all(start.toISOString(), end.toISOString());
    const totals = { points: 0, coins: 0, gifts: 0, events: 0, unassignedEvents: 0, unknownValueEvents: 0 };
    const days = new Map();
    for (let offset = 0; offset < dayCount; offset++) {
      const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset);
      days.set(localDay(day), { date: localDay(day), points: 0, coins: 0, gifts: 0, events: 0 });
    }
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, points: 0, gifts: 0, events: 0 }));
    const shows = new Map();
    const guests = new Map();
    const gifts = new Map();
    const gifters = new Map();
    for (const row of rows) {
      const day = days.get(localDay(row.received_at));
      const hour = hours[new Date(row.received_at).getHours()];
      let show = shows.get(row.show_id);
      if (!show) {
        const snapshot = this.showDetail(row.show_id);
        show = { id: row.show_id, title: row.title, hostUsername: row.hostUsername,
          createdAt: row.createdAt, participants: new Map(snapshot.participants.map(item => [item.id, item])),
          hasGuests: snapshot.participants.some(item => item.role === "guest"),
          points: 0, coins: 0, gifts: 0, events: 0, unassignedEvents: 0 };
        shows.set(row.show_id, show);
      }
      for (const target of [totals, day, hour, show]) {
        target.points += row.points;
        if ("coins" in target) target.coins += row.coins;
        target.gifts += row.quantity;
        target.events++;
      }
      let participant = show.participants.get(row.participant_id);
      if (participant?.role === "host" && show.hasGuests) participant = null;
      if (!participant) {
        totals.unassignedEvents++;
        show.unassignedEvents++;
      }
      if (row.coins === 0) totals.unknownValueEvents++;
      const guestKey = participant?.tiktokUserId ? `id:${participant.tiktokUserId}`
        : participant?.handle ? `handle:${participant.handle.toLowerCase()}`
          : participant ? `${row.show_id}:${participant.id}` : "unassigned";
      const guest = guests.get(guestKey) || { name: participant?.name || "Unassigned", points: 0, coins: 0,
        gifts: 0, events: 0, showIds: new Set() };
      guest.points += row.points;
      guest.coins += row.coins;
      guest.gifts += row.quantity;
      guest.events++;
      guest.showIds.add(row.show_id);
      guests.set(guestKey, guest);
      const gift = gifts.get(row.gift_name) || { name: row.gift_name || "Unknown gift", points: 0, coins: 0, gifts: 0, events: 0 };
      gift.points += row.points;
      gift.coins += row.coins;
      gift.gifts += row.quantity;
      gift.events++;
      gifts.set(row.gift_name, gift);
      const senderKey = row.sender_id ? `id:${row.sender_id}`
        : row.sender_handle ? `handle:${row.sender_handle.toLowerCase()}`
          : `name:${row.sender_name.toLowerCase()}`;
      const sender = gifters.get(senderKey) || { name: row.sender_name || row.sender_handle || "Unknown viewer",
        handle: row.sender_handle, points: 0, coins: 0, gifts: 0, events: 0, showIds: new Set() };
      sender.points += row.points;
      sender.coins += row.coins;
      sender.gifts += row.quantity;
      sender.events++;
      sender.showIds.add(row.show_id);
      gifters.set(senderKey, sender);
    }
    const withShowCount = map => [...map.values()].map(({ showIds, ...item }) => ({
      ...item, shows: showIds.size
    })).sort((a, b) => b.points - a.points);
    return {
      from, to, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...totals, showCount: shows.size, uniqueGifters: gifters.size,
      days: [...days.values()], hours,
      shows: [...shows.values()].map(({ participants, hasGuests, ...show }) => show)
        .sort((a, b) => b.points - a.points),
      guests: withShowCount(guests).slice(0, 12),
      giftTypes: [...gifts.values()].sort((a, b) => b.points - a.points).slice(0, 12),
      gifters: withShowCount(gifters).slice(0, 12)
    };
  }
}
