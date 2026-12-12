import { createHash, randomBytes } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { label } from "./formats.js";

const hash = token => createHash("sha256").update(token).digest("hex");
const tokenPattern = /^[a-f0-9]{48}$/;
const peerColors = ["#91a5ff", "#ff9f7d", "#77dfbf", "#e8b3ff", "#f2cb74", "#71cfec"];
const roomColor = value => /^#[a-f0-9]{6}$/i.test(value) ? value : null;
const canUseAddress = value => /^(127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(value);
const addresses = () => ["127.0.0.1", ...Object.values(networkInterfaces()).flat().filter(item => item?.family === "IPv4" && !item.internal && canUseAddress(item.address)).map(item => item.address)];

function inviteAddress(value) {
  const url = new URL(String(value).trim());
  if (url.protocol !== "http:" || !canUseAddress(url.hostname) || !url.port || url.username || url.password || url.pathname !== "/shared" || url.search || !tokenPattern.test(url.hash.slice(1))) {
    throw new Error("Paste a Scorekeeper invitation from a computer on your local network.");
  }
  return { origin: url.origin, token: url.hash.slice(1) };
}

export class RoomSharing {
  constructor(file, page, getRows, getReports) {
    this.file = file;
    this.page = page;
    this.getRows = getRows;
    this.getReports = getReports;
    this.invites = [];
    this.peers = [];
    this.name = "Scorekeeper";
    this.server = null;
    this.queue = Promise.resolve();
  }

  async initialize() {
    try {
      const saved = JSON.parse(await readFile(this.file, "utf8"));
      this.invites = saved.invites ?? [];
      this.name = saved.name || this.name;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  snapshot() {
    return {
      addresses: addresses(), listening: this.server?.address() ?? null, name: this.name,
      invites: this.invites.map(({ digest, ...info }) => info),
      peers: this.peers.map(({ origin, room, device, id, status, color }) => ({ origin, room, device, id, status, color }))
    };
  }

  save() {
    const content = JSON.stringify({ name: this.name, invites: this.invites });
    this.queue = this.queue.catch(() => {}).then(async () => {
      await writeFile(this.file + ".tmp", content, "utf8");
      await rename(this.file + ".tmp", this.file);
    });
    return this.queue;
  }

  async start(address, name, port = 17343) {
    if (!addresses().includes(address)) throw new Error("Choose an available network address.");
    if (this.server) throw new Error("Sharing is already running.");
    const server = createServer((request, response) => {
      this.serve(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    server.requestTimeout = 5_000;
    server.keepAliveTimeout = 3_000;
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, address, resolve);
    });
    this.server = server;
    this.name = label(name, 64) || this.name;
    await this.save();
  }

  stop() {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
  }

  async invite(room, name, scope) {
    if (!this.server?.address()) throw new Error("Start local sharing first.");
    if (!room || !["rankings", "reports"].includes(scope)) throw new Error("Choose a room and the invitation access.");
    const token = randomBytes(24).toString("hex");
    this.invites.push({ id: crypto.randomUUID(), digest: hash(token), room, scope, name: label(name, 64) || room });
    await this.save();
    const { address, port } = this.server.address();
    return "http://" + address + ":" + port + "/shared#" + token;
  }

  async revoke(id) {
    this.invites = this.invites.filter(invite => invite.id !== id);
    await this.save();
  }

  async serve(request, response) {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (request.method !== "GET") return response.writeHead(405).end();
    if (request.url === "/shared") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" });
      return response.end(this.page);
    }
    if (!["/rankings", "/reports"].includes(request.url)) return response.writeHead(404).end();
    const token = request.headers.authorization?.replace(/^Bearer /, "");
    if (!tokenPattern.test(token ?? "")) return response.writeHead(401).end();
    const digest = hash(token);
    const invite = this.invites.find(item => item.digest === digest);
    if (!invite || request.url === "/reports" && invite.scope !== "reports") return response.writeHead(403).end();
    const room = invite.room;
    const { rows, viewers } = this.getRows(room);
    const sessions = request.url === "/reports" ? await this.getReports(room) : undefined;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ room, device: this.name, rows, viewers, sessions }));
  }

  async addPeer(value, color) {
    const host = inviteAddress(value);
    if (this.peers.some(peer => peer.origin === host.origin && peer.token === host.token)) throw new Error("That room is already connected.");
    const peer = { ...host, id: crypto.randomUUID(), rows: [], viewers: [], status: "Connecting",
      color: roomColor(color) ?? peerColors[this.peers.length % peerColors.length] };
    await this.pollPeer(peer);
    if (peer.status !== "Connected") throw new Error(peer.status);
    this.peers.push(peer);
  }

  removePeer(id) {
    this.peers = this.peers.filter(item => item.id !== id);
  }

  setPeerColor(id, color) {
    const peer = this.peers.find(item => item.id === id);
    const validated = roomColor(color);
    if (!peer || !validated) throw new Error("Choose a connected room and a valid color.");
    peer.color = validated;
  }

  async pollPeer(peer) {
    try {
      const response = await fetch(peer.origin + "/rankings", {
        headers: { Authorization: "Bearer " + peer.token }, signal: AbortSignal.timeout(2500), redirect: "error"
      });
      if (!response.ok) throw new Error("The invitation is unavailable or revoked.");
      const length = Number(response.headers.get("content-length"));
      if (length > 128_000) throw new Error("The ranking response is too large.");
      const reader = response.body.getReader();
      let text = "";
      const decoder = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        if (text.length > 128_000) {
          await reader.cancel();
          throw new Error("The ranking response is too large.");
        }
      }
      const payload = JSON.parse(text + decoder.decode());
      if (!Array.isArray(payload.rows) || !label(payload.room)) throw new Error("Invalid room ranking.");
      peer.room = label(payload.room);
      peer.device = label(payload.device);
      const rows = items => Array.isArray(items) ? items.slice(0, 200).filter(row => row && Number.isFinite(row.points) && row.points >= 0)
        .map(row => ({ name: label(row.name), points: row.points, key: label(row.key, 96) })) : [];
      peer.rows = rows(payload.rows);
      peer.viewers = rows(payload.viewers);
      peer.status = "Connected";
    } catch (error) {
      peer.status = error.name === "TimeoutError" || error.message === "fetch failed" ? "Room unreachable" : error.message;
      peer.rows = [];
      peer.viewers = [];
    }
  }

  async refreshPeers() {
    await Promise.all(this.peers.map(peer => this.pollPeer(peer)));
  }
}
