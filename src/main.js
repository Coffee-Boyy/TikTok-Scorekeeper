import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from "electron";
import { createServer } from "node:http";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { TikTokLiveConnection } from "tiktok-live-connector";
import { extractRecipient, jsonSafe, normalizeGift } from "./gifts.js";
import { extractLinkEventRoster, extractPageBootstrap, extractRoomRoster } from "./guests.js";
import { ShowStore } from "./store.js";
import { GiftConnection, configureSigningKey } from "./gift-connection.js";
import { loadEulerApiKey, saveEulerApiKey } from "./euler-key.js";
import { loadSigningCooldown, saveSigningCooldown, signingIdentity } from "./signing-cooldown.js";
import { loadRoutingGiftCatalog } from "./routing-catalog.js";
import { AudienceStudio, liveInteraction, rankCreators, rankViewers, WIDGETS } from "./audience.js";
import { viewerIdentity } from "./formats.js";
import { sessionBundle, workbook } from "./reports.js";
import { RoomSharing } from "./sharing.js";
import { DEFAULT_SETTINGS, formatRanking, publicSettings, shouldPlayGiftSound, validateEulerApiKeyChange, validateSettingsPatch } from "./settings.js";

const directory = path.dirname(fileURLToPath(import.meta.url));
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
const PORT = 17342;
let window;
let connection;
let store;
let studio;
let sharing;
let studioTick;
let studioFlush;
let peerTimer;
let decayTimer;
let peersRefreshing = false;
let flushingShutdown = false;
let connectionStatus = { state: "disconnected", detail: "Not connected" };
let discoveryWindow;
let discoveryUsername = "";
let discoveryHost = { userId: "", handle: "" };
let discoveryStatus = { state: "idle", detail: "Authenticated guest discovery has not started" };
let discoveryClosingIntentionally = false;
let discoveryAttentionTimer;
let discoveryRetryTimer;
let discoveryAttempt = 0;
let discoveryHadSnapshot = false;
let discoveryHasBootstrap = false;
let discoveryLoginRequested = false;
let discoveryLastError = "";
let discoveryRetryCount = 0;
let rosterRefreshTimer;
let rosterRefreshInProgress = false;
let playbackHandoffTimer;
let loginWatcher;
let settings = { ...DEFAULT_SETTINGS };
let eulerApiKey = "";
let eulerApiKeyError = "";
let signingCooldownUntil = 0;
let routingCatalogRequest;
let roundTimer;
let scheduledRoundId;
const missedGiftIds = new Set();
const overlayClients = new Set();
const widgetClients = new Map();
const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
}

function assertTrusted(event) {
  const senderUrl = event.senderFrame?.url || "";
  if (!senderUrl.startsWith("file://")) throw new Error("Untrusted IPC sender");
}

const settingsPath = () => path.join(app.getPath("userData"), "settings.json");
const eulerApiKeyPath = () => path.join(app.getPath("userData"), "euler-api-key.bin");
const signingCooldownPath = () => path.join(app.getPath("userData"), "signing-cooldown.json");
const activeSigningIdentity = () => signingIdentity(eulerApiKey || process.env.SIGN_API_KEY || "");

function setSigningCooldown(retryAt) {
  signingCooldownUntil = retryAt;
  try {
    saveSigningCooldown(signingCooldownPath(), activeSigningIdentity(), retryAt);
  } catch (error) {
    console.error("Could not persist signing cooldown", error);
    if (retryAt) dialog.showErrorBox("Signing cooldown could not be saved", "Avoid restarting the app until the signing service retry time has passed, or it may consume another signing request.");
  }
}

async function loadSettings() {
  try {
    settings = { ...DEFAULT_SETTINGS, ...JSON.parse(await readFile(settingsPath(), "utf8")) };
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Could not read settings", error);
  }
}

async function saveSettings(next = settings) {
  await writeFile(settingsPath(), JSON.stringify(next, null, 2), "utf8");
}

async function loadSigningKey() {
  try {
    eulerApiKey = await loadEulerApiKey(eulerApiKeyPath(), safeStorage);
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error("Could not unlock Euler Stream API key", error);
      eulerApiKeyError = "Saved Euler Stream API key could not be unlocked. Enter it again.";
    }
  }
  configureSigningKey(eulerApiKey);
  signingCooldownUntil = loadSigningCooldown(signingCooldownPath(), activeSigningIdentity());
}

function broadcastOverlay(snapshot) {
  if (overlayClients.size) {
    const { widgets, ...score } = snapshot;
    const payload = JSON.stringify({ type: "snapshot", ...score });
    for (const client of overlayClients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  }
  for (const [client, config] of widgetClients) {
    if (client.readyState === WebSocket.OPEN) sendWidgetSnapshot(client, config, snapshot);
  }
}

function sendWidgetSnapshot(client, config, snapshot) {
  const hostUsername = snapshot.show.hostUsername;
  const widget = hostUsername.toLowerCase() === config.room.toLowerCase() && snapshot.widgets.find(item => item.id === config.id);
  const payload = JSON.stringify({ show: { hostUsername }, widgets: widget ? [widget] : [] });
  if (config.last !== payload) {
    config.last = payload;
    client.send(payload);
  }
}

function scheduleRoundEnd() {
  const round = store.activeRound;
  if (round?.id === scheduledRoundId) return;
  clearTimeout(roundTimer);
  scheduledRoundId = round?.id;
  if (!round || round.format?.holdAtZero) return;
  roundTimer = setTimeout(() => {
    if (Date.now() < Date.parse(round.deadlineAt)) {
      scheduledRoundId = undefined;
      scheduleRoundEnd();
      return;
    }
    void store.endRound(round.id).catch(error => console.error("Could not save round end", error.message)).then(sendState);
  }, Math.max(0, Date.parse(round.deadlineAt) - Date.now()));
}

function sendState() {
  scheduleRoundEnd();
  const snapshot = broadcastSnapshot();
  const currentGiftIds = new Set(snapshot.show.gifts.map(gift => gift.id));
  for (const id of missedGiftIds) if (!currentGiftIds.has(id)) missedGiftIds.delete(id);
  const payload = {
    ...snapshot,
    widgetTypes: WIDGETS,
    widgets: snapshot.widgets.map(({ picture, frame, ...widget }) => widget),
    connection: connectionStatus,
    discovery: discoveryStatus,
    sharing: sharing.snapshot(),
    missedGiftIds: [...missedGiftIds],
    settings: {
      ...publicSettings(settings),
      eulerApiKeySource: eulerApiKey ? "saved" : process.env.SIGN_API_KEY ? "environment" : "none",
      eulerApiKeyError
    },
    overlayUrl: `http://127.0.0.1:${PORT}/overlay`
  };
  if (window && !window.isDestroyed()) window.webContents.send("state:changed", payload);
  broadcastOverlay(snapshot);
  return payload;
}

function studioRoom() {
  return studio.room(store.show.hostUsername, store.show.streamSessionId);
}

function broadcastSnapshot() {
  const snapshot = store.snapshot();
  return { ...snapshot, widgets: studio.snapshot(studioRoom(), snapshot, sharing.peers.filter(peer => peer.status === "Connected")) };
}

function flushStudio() {
  clearTimeout(studioFlush);
  studioFlush = undefined;
  return Promise.all([studio.save(), store.persist()]);
}

function recordInteraction(event) {
  const room = studioRoom();
  if (!studio.record(room, event)) return;
  const voted = store.addRoundInteraction(event);
  if (event.type === "chat" && !voted && !room.widgets.some(item =>
    (["poll", "checkin"].includes(item.type) || item.type === "printer" && item.printerEvents?.includes("chat")) &&
    item.run.startedAt && !item.run.endedAt)) return;
  studioTick ??= setTimeout(() => { studioTick = undefined; sendState(); }, 200);
  studioFlush ??= setTimeout(() => void flushStudio().catch(error => console.error("Could not save live activity", error.message)), 3500);
}

function setDiscoveryStatus(state, detail) {
  discoveryStatus = { state, detail };
  sendState();
}

async function mergeRoster(roster, sourceLabel) {
  if (roster.host?.userId || roster.host?.handle) {
    discoveryHost = {
      userId: roster.host.userId || discoveryHost.userId,
      handle: roster.host.handle || discoveryHost.handle || discoveryUsername
    };
    await store.updateHost({
      userId: roster.host.userId,
      handle: roster.host.handle || discoveryUsername,
      name: roster.host.name,
      source: roster.host.source || sourceLabel
    });
  }
  const result = await store.upsertDiscoveredParticipants(roster.guests || []);
  const count = roster.guests?.length || 0;
  const changes = result.added ? ` · ${result.added} added` : result.updated ? ` · ${result.updated} refreshed` : "";
  setDiscoveryStatus("ready", `${sourceLabel}: ${count} guest${count === 1 ? "" : "s"} found${changes}`);
  return result;
}

async function mergeLinkEvent(raw, eventName) {
  const users = extractLinkEventRoster(jsonSafe(raw), discoveryHost.userId, discoveryHost.handle || discoveryUsername);
  if (!users.length) return;
  const result = await store.upsertDiscoveredParticipants(users);
  setDiscoveryStatus("live", `${eventName}: ${users.length} linked user${users.length === 1 ? "" : "s"} · ${result.added} added`);
}

async function ingestGift(rawGift, receivedAt) {
  const showId = store.show.id;
  const safeRaw = jsonSafe(rawGift);
  const recipient = extractRecipient(safeRaw);
  if ((recipient.userId && recipient.userId !== "0") || recipient.name) {
    await store.upsertDiscoveredParticipants([{
      userId: recipient.userId === "0" ? "" : recipient.userId,
      name: recipient.name,
      source: "gift-recipient"
    }]);
  }
  if (store.show.id !== showId) return;
  const normalized = normalizeGift(safeRaw, store.show.participants, receivedAt);
  const alreadyCompleted = normalized.sourceMessageId && store.show.gifts.some(event =>
    event.sourceMessageId === normalized.sourceMessageId && event.scoreable);
  await store.recordGift(normalized, safeRaw);
  if (store.show.id !== showId) return;
  const viewer = viewerIdentity(normalized.sender);
  if (normalized.scoreable && !alreadyCompleted && viewer.key) {
    recordInteraction({
      id: normalized.sourceMessageId || normalized.id, type: "gift", at: Date.parse(normalized.receivedAt), viewer,
      text: normalized.gift.name, count: normalized.gift.repeatCount, points: normalized.gift.totalValue
    });
  }
  if (!window?.isVisible() || !window.isFocused()) missedGiftIds.add(normalized.id);
  if (shouldPlayGiftSound(normalized, settings, alreadyCompleted)) {
    window?.webContents.send("gift:sound", settings.giftSound);
  }
  sendState();
}

const giftListener = new GiftConnection({
  shouldReconnect: () => settings.autoReconnect,
  getCooldownUntil: () => signingCooldownUntil,
  onRateLimit: setSigningCooldown,
  onConnected: () => setSigningCooldown(0),
  onStatus: (state, detail) => setStatus(state, detail),
  onRoom: (roomId, username) => store.beginStreamSession({ roomId, hostUsername: username }),
  onGift: ingestGift,
  onInteraction: (type, message, at) => {
    const event = liveInteraction(type, message, at);
    if (event) recordInteraction(event);
  },
  onLink: data => mergeLinkEvent(data, "Live guest update"),
  onLinkError: () => setDiscoveryStatus("error", "A live guest update failed. Existing guests remain; use Refresh guests to reconcile the roster."),
  onRecovered: () => refreshGuestRoster(discoveryAttempt),
  onFatal: () => {
    connection = undefined;
    if (store.activeRound) void store.endRound(store.activeRound.id).catch(error => console.error("Could not save round end", error.message)).then(sendState);
    else if (store.show.readyLineup) void store.setRoundReady(store.show.id, false).catch(error => console.error("Could not clear the ready lineup", error.message)).then(sendState);
    discoveryAttempt++;
    if (!discoveryHadSnapshot) setDiscoveryStatus("error", "Guest discovery stopped. Resolve the gift connection error, then connect again.");
    closeReceiverAfterRoster();
  }
});

function closeReceiverAfterRoster() {
  clearTimeout(discoveryAttentionTimer);
  clearTimeout(discoveryRetryTimer);
  clearInterval(rosterRefreshTimer);
  clearInterval(playbackHandoffTimer);
  clearInterval(loginWatcher);
  if (discoveryWindow && !discoveryWindow.isDestroyed()) {
    discoveryClosingIntentionally = true;
    discoveryWindow.close();
  }
}

function parseRoomBody(body) {
  // TikTok emits some 64-bit IDs as bare JSON numbers. Quote them before parsing
  // so JavaScript does not silently round IDs used for gift attribution.
  const safeBody = body.replace(/("(?:[A-Za-z0-9_]*_id|id)"\s*:\s*)(\d{16,})/g, '$1"$2"');
  return JSON.parse(safeBody);
}

async function applyRoomBody(body, attempt) {
  if (!body) throw new Error("TikTok returned an empty room response");
  const payload = parseRoomBody(body);
  const room = payload?.data?.data || payload?.data || payload?.room;
  if (!room || typeof room !== "object" || (!room.owner && !room.id && !room.room && !room.group_live_session && !room.groupLiveSession)) {
    throw new Error("TikTok did not return an authenticated LIVE room snapshot");
  }
  const roomId = String(room.id_str || room.id || room.room_id || room.roomId || "");
  await store.beginStreamSession({ roomId, hostUsername: discoveryUsername });
  if (attempt !== discoveryAttempt || discoveryHadSnapshot) return;
  const roster = extractRoomRoster(payload, discoveryUsername);
  if (roster.guests.length) {
    await mergeRoster(roster, "Authenticated room snapshot");
    if (attempt !== discoveryAttempt) return;
    discoveryHadSnapshot = true;
    closeReceiverAfterRoster();
  }
  discoveryLastError = "";
}

async function refreshGuestRoster(attempt) {
  if (attempt !== discoveryAttempt || !store.show.streamSessionId || rosterRefreshInProgress) return;
  rosterRefreshInProgress = true;
  try {
    const roomId = store.show.streamSessionId;
    const endpoints = [
      ["Room info", `/webcast/room/info/?aid=1988&room_id=${encodeURIComponent(roomId)}`],
      ["Multi-guest roster", `/webcast/linkmic_multi_guest/webapp/audience_room_enter_backup/?aid=1988&app_id=1988&live_id=12&room_id=${encodeURIComponent(roomId)}`]
    ];
    for (const [label, pathname] of endpoints) {
      try {
        const response = await fetch(`https://webcast.us.tiktok.com${pathname}`, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(10_000)
        });
        if (!response.ok) continue;
        const payload = parseRoomBody(await response.text());
        if (payload.status_code !== 0) continue;
        const roster = extractRoomRoster(payload, discoveryUsername);
        if (attempt !== discoveryAttempt) return;
        if (roster.guests.length) {
          await mergeRoster(roster, label);
          discoveryHadSnapshot = true;
          closeReceiverAfterRoster();
          break;
        }
      } catch (error) {
        discoveryLastError = `${label}: ${error.message}`;
      }
    }
  } finally {
    rosterRefreshInProgress = false;
  }
}

function installRoomCapture(contents) {
  const capture = contents.debugger;
  const requests = new Map();
  const roomEnterUrl = "https://webcast.us.tiktok.com/webcast/room/enter/";
  const reportError = (error, attempt) => {
    if (attempt !== discoveryAttempt || discoveryHadSnapshot) return;
    discoveryLastError = error.message;
    console.error("Room capture error", error.message);
  };

  try {
    capture.attach();
  } catch (error) {
    reportError(error, discoveryAttempt);
    return;
  }
  capture.on("detach", () => requests.clear());
  capture.on("message", (_event, method, { requestId, request, response }) => {
    if (method === "Network.requestWillBeSent") {
      if (request.url.split("?", 1)[0] === roomEnterUrl) requests.set(requestId, discoveryAttempt);
      else requests.delete(requestId);
      return;
    }
    const attempt = requests.get(requestId);
    if (attempt === undefined) return;
    if (method === "Network.loadingFailed" || (method === "Network.responseReceived" && response.status !== 200)) {
      requests.delete(requestId);
      return;
    }
    if (method !== "Network.loadingFinished") return;
    requests.delete(requestId);
    if (attempt !== discoveryAttempt || discoveryHadSnapshot) return;

    // Read the response received by Chromium. Replaying the signed room request can lose the roster.
    void capture.sendCommand("Network.getResponseBody", { requestId }).then(({ body, base64Encoded }) => {
      if (attempt !== discoveryAttempt || discoveryHadSnapshot) return;
      return applyRoomBody(base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body, attempt);
    }).catch(error => reportError(error, attempt));
  });
  const attempt = discoveryAttempt;
  void capture.sendCommand("Network.enable", {
    maxTotalBufferSize: 16 * 1024 * 1024,
    maxResourceBufferSize: 2 * 1024 * 1024,
    maxPostDataSize: 0
  }).catch(error => reportError(error, attempt));
}

async function capturePageBootstrap() {
  if (discoveryHadSnapshot || discoveryLoginRequested || !discoveryWindow || discoveryWindow.isDestroyed()) return false;
  let state;
  try {
    state = await discoveryWindow.webContents.executeJavaScript(`(() => {
      try {
        const parsed = JSON.parse(document.getElementById('SIGI_STATE')?.textContent || '{}');
        return parsed.LiveRoom?.liveRoomUserInfo || null;
      } catch { return null; }
    })()`, true);
  } catch {
    return false;
  }
  const bootstrap = extractPageBootstrap(state, discoveryUsername);
  if (!bootstrap || discoveryHadSnapshot || discoveryLoginRequested) return false;
  await store.beginStreamSession({
    roomId: bootstrap.roomId,
    streamId: bootstrap.streamId,
    hostUsername: discoveryUsername
  });
  discoveryHost = { userId: bootstrap.host.userId, handle: bootstrap.host.handle };
  await store.updateHost({
    userId: bootstrap.host.userId,
    handle: bootstrap.host.handle,
    name: bootstrap.host.name,
    source: bootstrap.host.source
  });
  discoveryHasBootstrap = true;
  setDiscoveryStatus("capturing", "LIVE found · waiting for guest roster…");
  discoveryLastError = "";
  showLiveReceiver();
  clearInterval(rosterRefreshTimer);
  void refreshGuestRoster(discoveryAttempt);
  rosterRefreshTimer = setInterval(() => void refreshGuestRoster(discoveryAttempt), 12_000);
  return true;
}

function showLoginPage(detail) {
  if (!discoveryWindow || discoveryWindow.isDestroyed() || discoveryClosingIntentionally) return;
  setDiscoveryStatus("waiting", detail);
  discoveryWindow.setOpacity(1);
  discoveryWindow.setIgnoreMouseEvents(false);
  discoveryWindow.show();
  discoveryWindow.focus();
}

function showLiveReceiver() {
  if (!discoveryWindow || discoveryWindow.isDestroyed()) return;
  discoveryWindow.setOpacity(1);
  discoveryWindow.setIgnoreMouseEvents(false);
  discoveryWindow.show();
}

async function acceptComputerPlayback() {
  if (!discoveryWindow || discoveryWindow.isDestroyed()) return false;
  try {
    return await discoveryWindow.webContents.executeJavaScript(`(() => {
      const button = [...document.querySelectorAll('button, [role="button"]')]
        .find(element => /watch on this computer/i.test(element.textContent?.trim() || ''));
      if (!button) return false;
      button.click();
      return true;
    })()`, true);
  } catch {
    return false;
  }
}

async function navigateTikTok(url) {
  try {
    await discoveryWindow.loadURL(url);
  } catch (error) {
    const currentUrl = discoveryWindow?.webContents.getURL() || "";
    const transient = ["ERR_ABORTED", "ERR_FAILED"].includes(error?.code);
    if (!transient || !currentUrl.startsWith("https://www.tiktok.com/")) throw error;
  }
}

async function pageNeedsLogin() {
  if (!discoveryWindow || discoveryWindow.isDestroyed()) return false;
  const currentUrl = discoveryWindow.webContents.getURL();
  if (/tiktok\.com\/(?:login|signup)/i.test(currentUrl)) return true;
  try {
    return await discoveryWindow.webContents.executeJavaScript(`Boolean(
      document.querySelector('input[name="username"], input[type="password"], [data-e2e="login-modal"]') &&
      /log in|sign in/i.test(document.body?.innerText || '')
    )`, true);
  } catch {
    return false;
  }
}

function watchForLogin(targetUrl, attempt) {
  clearInterval(loginWatcher);
  loginWatcher = setInterval(() => {
    if (attempt !== discoveryAttempt || !discoveryWindow || discoveryWindow.isDestroyed()) {
      clearInterval(loginWatcher);
      return;
    }
    pageNeedsLogin().then(async needsLogin => {
      if (needsLogin || attempt !== discoveryAttempt || !discoveryWindow || discoveryWindow.isDestroyed()) return;
      clearInterval(loginWatcher);
      discoveryLoginRequested = false;
      showLiveReceiver();
      setDiscoveryStatus("capturing", `Signed in. Reading @${discoveryUsername}'s LIVE…`);
      await loadLivePage(targetUrl, attempt, 0);
    }).catch(error => {
      discoveryLastError = error.message;
    });
  }, 1000);
}

async function openLogin(targetUrl, attempt) {
  if (attempt !== discoveryAttempt || discoveryLoginRequested || !discoveryWindow || discoveryWindow.isDestroyed()) return;
  discoveryLoginRequested = true;
  clearTimeout(discoveryAttentionTimer);
  clearTimeout(discoveryRetryTimer);
  showLoginPage(`Sign in to TikTok; @${discoveryUsername}'s LIVE will connect automatically`);
  watchForLogin(targetUrl, attempt);
  const loginUrl = `https://www.tiktok.com/login?lang=en&redirectPath=${encodeURIComponent(targetUrl)}`;
  try {
    await navigateTikTok(loginUrl);
  } catch (error) {
    discoveryLastError = error.message;
    clearInterval(loginWatcher);
    setDiscoveryStatus("error", "TikTok's login page could not be loaded. Use Refresh guests to retry.");
    closeReceiverAfterRoster();
  }
}

async function finishLiveAttempt(targetUrl, attempt, retry) {
  if (attempt !== discoveryAttempt || discoveryHadSnapshot || discoveryLoginRequested || !discoveryWindow || discoveryWindow.isDestroyed()) return;
  if (!discoveryHasBootstrap && await pageNeedsLogin()) {
    await openLogin(targetUrl, attempt);
    return;
  }
  if (retry < 1) {
    setDiscoveryStatus("capturing", `Retrying @${discoveryUsername}'s LIVE roster…`);
    discoveryWindow.webContents.reloadIgnoringCache();
    discoveryAttentionTimer = setTimeout(() => {
      void finishLiveAttempt(targetUrl, attempt, retry + 1);
    }, 10_000);
    return;
  }

  discoveryRetryCount++;
  if (discoveryRetryCount >= 5) {
    setDiscoveryStatus("error", "Guest roster unavailable after repeated attempts. Gift tracking continues; use Refresh guests or Sign in to retry.");
    closeReceiverAfterRoster();
    return;
  }

  if (discoveryHasBootstrap) {
    setDiscoveryStatus("live", "LIVE active · room roster unavailable; retrying guest discovery");
    discoveryWindow.hide();
    discoveryRetryTimer = setTimeout(() => {
      if (attempt === discoveryAttempt) void loadLivePage(targetUrl, attempt, 0);
    }, 20_000);
    return;
  }

  let pageText = "";
  try {
    pageText = await discoveryWindow.webContents.executeJavaScript("document.body?.innerText || ''", true);
  } catch {}
  const offline = /live has ended|isn't live|is not live|currently offline/i.test(pageText);
  if (offline) {
    setDiscoveryStatus("error", `@${discoveryUsername} is not currently LIVE`);
    closeReceiverAfterRoster();
    return;
  } else {
    const suffix = discoveryLastError ? ` (${discoveryLastError})` : "";
    setDiscoveryStatus("error", `TikTok did not finish loading the LIVE. Retrying automatically…${suffix}`);
  }
  discoveryWindow.hide();
  discoveryRetryTimer = setTimeout(() => {
    if (attempt !== discoveryAttempt || !discoveryWindow || discoveryWindow.isDestroyed()) return;
    showLiveReceiver();
    void loadLivePage(targetUrl, attempt, 0);
  }, 20_000);
}

async function loadLivePage(targetUrl, attempt, retry) {
  if (attempt !== discoveryAttempt || !discoveryWindow || discoveryWindow.isDestroyed()) return;
  showLiveReceiver();
  try {
    await navigateTikTok(targetUrl);
    clearInterval(playbackHandoffTimer);
    await acceptComputerPlayback();
    playbackHandoffTimer = setInterval(() => void acceptComputerPlayback(), 2_000);
    if (discoveryLoginRequested) return;
    await capturePageBootstrap();
  } catch (error) {
    discoveryLastError = error.message;
  }
  clearTimeout(discoveryAttentionTimer);
  discoveryAttentionTimer = setTimeout(() => {
    void finishLiveAttempt(targetUrl, attempt, retry);
  }, retry ? 10_000 : 8_000);
}

async function discoverGuests(username) {
  const cleanUsername = String(username || "").trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9._]{2,32}$/.test(cleanUsername)) throw new Error("Enter a valid TikTok username.");
  discoveryUsername = cleanUsername;
  discoveryHost.handle = cleanUsername;
  const attempt = ++discoveryAttempt;
  discoveryHadSnapshot = false;
  discoveryHasBootstrap = false;
  discoveryLoginRequested = false;
  discoveryLastError = "";
  discoveryRetryCount = 0;
  clearInterval(rosterRefreshTimer);
  clearInterval(playbackHandoffTimer);
  clearTimeout(discoveryAttentionTimer);
  clearTimeout(discoveryRetryTimer);
  clearInterval(loginWatcher);

  if (!discoveryWindow || discoveryWindow.isDestroyed()) {
    discoveryWindow = new BrowserWindow({
      show: false,
      skipTaskbar: true,
      width: 1060,
      height: 780,
      minWidth: 760,
      minHeight: 560,
      title: "TikTok sign-in",
      backgroundColor: "#000000",
      webPreferences: {
        partition: "persist:tiktok-scorekeeper-auth",
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false
      }
    });
    discoveryWindow.removeMenu();
    installRoomCapture(discoveryWindow.webContents);
    discoveryWindow.webContents.setAudioMuted(true);
    discoveryWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    discoveryWindow.on("closed", () => {
      const unexpectedClose = !discoveryClosingIntentionally;
      discoveryClosingIntentionally = false;
      clearTimeout(discoveryAttentionTimer);
      clearTimeout(discoveryRetryTimer);
      clearInterval(rosterRefreshTimer);
      clearInterval(playbackHandoffTimer);
      clearInterval(loginWatcher);
      discoveryWindow = undefined;
      if (unexpectedClose && connection) {
        setDiscoveryStatus("error", "Guest discovery window closed. Gift listening continues; use Refresh guests to retry.");
      }
    });
  }

  discoveryClosingIntentionally = false;
  try {
    const targetUrl = `https://www.tiktok.com/@${encodeURIComponent(cleanUsername)}/live`;
    setDiscoveryStatus("capturing", `Reading @${cleanUsername}'s LIVE…`);
    await loadLivePage(targetUrl, attempt, 0);
  } catch (error) {
    discoveryLastError = error.message;
    setDiscoveryStatus("error", `TikTok connection setup failed: ${error.message}`);
  }
  return sendState();
}

function setStatus(state, detail) {
  connectionStatus = { state, detail };
  sendState();
}

function liveUsername(input) {
  const value = String(input || "").trim();
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value);
    if (!/^(?:www\.|m\.)?tiktok\.com$/i.test(url.hostname)) throw new Error("Paste a TikTok LIVE URL.");
    return url.pathname.match(/^\/@([^/]+)\/live\/?$/i)?.[1] || "";
  }
  return value.replace(/^@/, "");
}

async function connect(username) {
  const cleanUsername = liveUsername(username);
  if (!/^[A-Za-z0-9._]{2,32}$/.test(cleanUsername)) throw new Error("Enter a valid TikTok username.");

  giftListener.stop();
  setStatus("connecting", `Connecting to @${cleanUsername}…`);
  connection = { username: cleanUsername };
  giftListener.start(cleanUsername);
  settings.lastUsername = cleanUsername;
  await saveSettings();
  await discoverGuests(cleanUsername);
  return sendState();
}

async function startOverlayServer() {
  const html = "text/html; charset=utf-8";
  const js = "text/javascript; charset=utf-8";
  const assets = new Map(await Promise.all([
    ["/overlay", "overlay.html", html],
    ["/widget", "widget.html", html],
    ["/widget.css", "widget.css", "text/css; charset=utf-8"],
    ["/widget.js", "widget.js", js],
    ["/widget-graphics.js", "widget-graphics.js", js],
    ["/widget-supplements.js", "widget-supplements.js", js],
    ["/widget-supplements.css", "widget-supplements.css", "text/css; charset=utf-8"]
  ].map(async ([route, filename, type]) => [route, { type, content: await readFile(path.join(directory, filename)) }])));
  const server = createServer((request, response) => {
    const url = new URL(request.url, `http://127.0.0.1:${PORT}`);
    const asset = assets.get(url.pathname);
    if (!asset) {
      response.writeHead(404).end();
      return;
    }
    const scripts = url.pathname === "/overlay" ? "'unsafe-inline'" : "'self'";
    response.writeHead(200, {
      "Content-Type": asset.type,
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'self'; script-src ${scripts}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src ws://127.0.0.1:${PORT}`
    });
    response.end(asset.content);
  });
  const webSockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname !== "/events") return socket.destroy();
    webSockets.handleUpgrade(request, socket, head, client => webSockets.emit("connection", client, request));
  });
  webSockets.on("connection", (client, request) => {
    const params = new URL(request.url, "http://127.0.0.1:" + PORT).searchParams;
    if (params.has("widget")) {
      const config = { id: params.get("widget"), room: params.get("room") || "" };
      widgetClients.set(client, config);
      client.on("close", () => widgetClients.delete(client));
      sendWidgetSnapshot(client, config, broadcastSnapshot());
      return;
    }
    overlayClients.add(client);
    client.send(JSON.stringify({ type: "snapshot", ...store.snapshot() }));
    client.on("close", () => overlayClients.delete(client));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, "127.0.0.1", resolve);
  });
}

function registerIpc() {
  ipcMain.handle("app:state", event => { assertTrusted(event); return sendState(); });
  ipcMain.handle("routing:gift-catalog", event => {
    assertTrusted(event);
    routingCatalogRequest ??= loadRoutingGiftCatalog(path.join(app.getPath("userData"), "routing-gifts.json"), app.getLocaleCountryCode())
      .finally(() => { routingCatalogRequest = undefined; });
    return routingCatalogRequest;
  });
  ipcMain.handle("gift:assign", async (event, giftId, participantId) => { assertTrusted(event); await store.assignGift(giftId, participantId); return sendState(); });
  ipcMain.handle("gift:assign-many", async (event, giftIds, participantId) => { assertTrusted(event); await store.assignGifts(giftIds, participantId); return sendState(); });
  ipcMain.handle("gift:clear-missed", event => { assertTrusted(event); missedGiftIds.clear(); return sendState(); });
  ipcMain.handle("show:reset-scores", async event => { assertTrusted(event); await store.resetScores(); missedGiftIds.clear(); return sendState(); });
  ipcMain.handle("round:start", async (event, showId, seconds, stageIds) => {
    assertTrusted(event);
    if (connectionStatus.state !== "connected") throw new Error("Connect to a live room before starting a round.");
    await store.startRound(showId, seconds, Date.now(), "", stageIds);
    return sendState();
  });
  ipcMain.handle("round:end", async (event, roundId) => {
    assertTrusted(event);
    await store.endRound(roundId);
    return sendState();
  });
  ipcMain.handle("studio:extension", async (event, showId, phase) => {
    assertTrusted(event);
    if (connectionStatus.state !== "connected") throw new Error("Connect to a live room first.");
    await store.startRound(showId, 1, Date.now(), phase);
    return sendState();
  });
  ipcMain.handle("studio:ready", async (event, showId, ready, stageIds) => {
    assertTrusted(event);
    if (ready && connectionStatus.state !== "connected") throw new Error("Connect to a live room first.");
    await store.setRoundReady(showId, Boolean(ready), stageIds);
    return sendState();
  });
  ipcMain.handle("studio:format", async (event, showId, values) => {
    assertTrusted(event);
    await store.setFormat(showId, values);
    return sendState();
  });
  ipcMain.handle("studio:bind-viewer", async (event, giftId, guestId, scope) => {
    assertTrusted(event);
    await store.bindViewer(giftId, guestId, scope);
    return sendState();
  });
  ipcMain.handle("studio:widget", async (event, showId, values) => {
    assertTrusted(event);
    store.requireCurrentShow(showId);
    await studio.configure(studioRoom(), values);
    return sendState();
  });
  ipcMain.handle("studio:widget-action", async (event, showId, id, action, adjustment) => {
    assertTrusted(event);
    store.requireCurrentShow(showId);
    await studio.control(studioRoom(), id, action, Date.now(), adjustment);
    return sendState();
  });
  ipcMain.handle("studio:widget-url", (event, id, preview) => {
    assertTrusted(event);
    if (!studioRoom().widgets.some(widget => widget.id === id)) throw new Error("Widget not found in this room.");
    const url = "http://127.0.0.1:" + PORT + "/widget?id=" + id + "&room=" + encodeURIComponent(store.show.hostUsername);
    if (preview) {
      const previewWindow = new BrowserWindow({ parent: window, width: 640, height: 660, autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true } });
      previewWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      previewWindow.webContents.on("will-navigate", navigation => navigation.preventDefault());
      void previewWindow.loadURL(url + "&preview=1").catch(() => previewWindow.close());
    } else clipboard.writeText(url);
    return url;
  });
  ipcMain.handle("studio:widget-export", async (event, id) => {
    assertTrusted(event);
    const widget = broadcastSnapshot().widgets.find(item => item.id === id);
    if (!widget) throw new Error("Widget not found in this room.");
    const rows = ["raffle", "wheel"].includes(widget.type)
      ? [["Time UTC", "Result"], ...widget.history.flatMap(record => record.result.map(name => [new Date(record.at).toISOString(), name]))]
      : [["Name", "Points"], ...widget.rows.map(row => [row.name, row.points])];
    const result = await dialog.showSaveDialog(window, { defaultPath: widget.type + "-results.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (result.canceled || !result.filePath) return null;
    const quote = value => {
      const text = String(value);
      return '"' + (/^[=+\-@\t\r]/.test(text) && typeof value === "string" ? "'" : "") + text.replaceAll('"', '""') + '"';
    };
    await writeFile(result.filePath, rows.map(row => row.map(quote).join(",")).join("\r\n"), "utf8");
    return result.filePath;
  });
  ipcMain.handle("studio:reports", event => { assertTrusted(event); return store.historyList(); });
  ipcMain.handle("studio:report", (event, id, method) => { assertTrusted(event); return store.report(id, method); });
  ipcMain.handle("studio:report-action", (event, id, action, method) => { assertTrusted(event); return store.changeReport(id, action, method); });
  ipcMain.handle("studio:workbook", async (event, id) => {
    assertTrusted(event);
    const report = await store.report(id);
    const filename = (report.host || "scorekeeper").replace(/[^\w.-]/g, "") + "-session.xlsx";
    const result = await dialog.showSaveDialog(window, { defaultPath: filename, filters: [{ name: "Excel workbook", extensions: ["xlsx"] }] });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, workbook(report));
    return result.filePath;
  });
  ipcMain.handle("studio:report-bundle", async (event, id) => {
    assertTrusted(event);
    if (id) {
      const show = await store.reportShow(id);
      const result = await dialog.showSaveDialog(window, { defaultPath: (show.hostUsername || "scorekeeper") + "-session.json", filters: [{ name: "Scorekeeper session", extensions: ["json"] }] });
      if (result.canceled || !result.filePath) return null;
      await writeFile(result.filePath, JSON.stringify(sessionBundle(show, sharing.name)), "utf8");
      return result.filePath;
    }
    const result = await dialog.showOpenDialog(window, { properties: ["openFile"], filters: [{ name: "Scorekeeper session", extensions: ["json"] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const file = result.filePaths[0];
    if ((await stat(file)).size > 40 * 1024 * 1024) throw new Error("This session bundle is too large.");
    const payload = JSON.parse(await readFile(file, "utf8"));
    return store.history.importBundle(payload, store.show.id);
  });
  ipcMain.handle("studio:sharing", async (event, action, values = {}) => {
    assertTrusted(event);
    if (action === "start") await sharing.start(values.address, values.name, values.port);
    else if (action === "stop") sharing.stop();
    else if (action === "invite") {
      const allowed = (await store.historyList()).some(item => item.host?.toLowerCase() === values.room?.toLowerCase());
      if (!allowed) throw new Error("Choose a room with an existing session.");
      clipboard.writeText(await sharing.invite(values.room, values.name, values.scope));
    } else if (action === "revoke") await sharing.revoke(values.id);
    else if (action === "join") await sharing.addPeer(values.url, values.color);
    else if (action === "color") sharing.setPeerColor(values.id, values.color);
    else if (action === "leave") sharing.removePeer(values.id);
    else throw new Error("Unknown sharing action.");
    return sendState();
  });
  ipcMain.handle("preset:add-guest", async (event, showId, username) => {
    assertTrusted(event);
    await store.addRoomGuest(showId, username);
    return sendState();
  });
  ipcMain.handle("preset:save", async (event, showId, name, guestIds) => {
    assertTrusted(event);
    await store.saveRoomPreset(showId, name, guestIds);
    return sendState();
  });
  ipcMain.handle("preset:apply", async (event, showId, presetId) => {
    assertTrusted(event);
    await store.applyRoomPreset(showId, presetId);
    return sendState();
  });
  ipcMain.handle("preset:delete", async (event, showId, presetId) => {
    assertTrusted(event);
    await store.deleteRoomPreset(showId, presetId);
    return sendState();
  });
  ipcMain.handle("preset:hide-recent", async (event, username) => {
    assertTrusted(event);
    await store.hideRecentRoom(username);
    return sendState();
  });
  ipcMain.handle("help:euler-key", event => { assertTrusted(event); return shell.openExternal("https://www.eulerstream.com/docs/api/quickstart"); });
  ipcMain.handle("help:euler-pricing", event => { assertTrusted(event); return shell.openExternal("https://www.eulerstream.com/pricing"); });
  ipcMain.handle("dancer:set", async (event, participantId) => { assertTrusted(event); await store.setActiveDancer(participantId); return sendState(); });
  ipcMain.handle("rules:set", async (event, giftName, participantId) => {
    assertTrusted(event);
    const participant = store.show.participants.find(item => item.id === participantId);
    await store.setRoutingRule(giftName, participant);
    return sendState();
  });
  ipcMain.handle("rules:delete", async (event, giftName) => {
    assertTrusted(event);
    await store.removeRoutingRule(giftName);
    return sendState();
  });
  ipcMain.handle("stream:connect", async (event, username) => { assertTrusted(event); return connect(username); });
  ipcMain.handle("stream:discover", async (event, username) => {
    assertTrusted(event);
    return discoverGuests(connection?.username ?? liveUsername(username));
  });
  ipcMain.handle("stream:disconnect", async event => {
    assertTrusted(event);
    connection = undefined;
    giftListener.stop();
    discoveryAttempt++;
    clearTimeout(discoveryAttentionTimer);
    clearTimeout(discoveryRetryTimer);
    clearInterval(rosterRefreshTimer);
    clearInterval(playbackHandoffTimer);
    clearInterval(loginWatcher);
    settings.lastUsername = "";
    await saveSettings();
    if (discoveryWindow && !discoveryWindow.isDestroyed()) {
      discoveryClosingIntentionally = true;
      discoveryWindow.close();
    }
    setStatus("disconnected", "Disconnected");
    if (store.activeRound) await store.endRound(store.activeRound.id);
    else if (store.show.readyLineup) await store.setRoundReady(store.show.id, false);
    return sendState();
  });
  ipcMain.handle("settings:autoconnect", async event => {
    assertTrusted(event);
    settings.autoConnect = !settings.autoConnect;
    await saveSettings();
    return sendState();
  });
  ipcMain.handle("settings:update", async (event, patch) => {
    assertTrusted(event);
    const { eulerApiKey: keyInput, removeEulerApiKey, ...preferences } = patch || {};
    const keyChange = validateEulerApiKeyChange(keyInput, removeEulerApiKey);
    const next = { ...settings, ...validateSettingsPatch(preferences) };
    if (keyChange.action !== "keep") {
      const key = keyChange.action === "save" ? keyChange.key : "";
      await saveEulerApiKey(eulerApiKeyPath(), key, safeStorage);
      eulerApiKey = key;
      eulerApiKeyError = "";
      configureSigningKey(key);
      setSigningCooldown(0);
    }
    await saveSettings(next);
    settings = next;
    if (keyChange.action !== "keep" && connection?.username && ["connecting", "reconnecting"].includes(connectionStatus.state)) {
      giftListener.start(connection.username);
    }
    return sendState();
  });
  ipcMain.handle("settings:preview-ranking", (event, patch) => {
    assertTrusted(event);
    return formatRanking(store.snapshot().scores, { ...settings, ...validateSettingsPatch(patch) });
  });
  ipcMain.handle("ranking:copy", (event, roundId) => {
    assertTrusted(event);
    const snapshot = store.snapshot();
    const scores = typeof roundId === "string" && Object.hasOwn(snapshot.roundScores, roundId) ? snapshot.roundScores[roundId] : snapshot.scores;
    if (!scores.some(score => score.participant?.role === "guest")) throw new Error("No guests to include in the ranking yet.");
    const comment = formatRanking(scores, settings);
    clipboard.writeText(comment);
    return comment;
  });
  ipcMain.handle("overlay:copy", event => {
    assertTrusted(event);
    const url = `http://127.0.0.1:${PORT}/overlay`;
    clipboard.writeText(url);
    return url;
  });
  ipcMain.handle("show:export", async event => {
    assertTrusted(event);
    const suggested = `${store.show.title.replace(/[^a-z0-9_-]+/gi, "-") || "show"}-gifts.csv`;
    const result = await dialog.showSaveDialog(window, {
      defaultPath: suggested,
      filters: [{ name: "CSV", extensions: ["csv"] }]
    });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, store.csv(), "utf8");
    return result.filePath;
  });
}

function createWindow() {
  window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: "#0a0d13",
    titleBarStyle: "hidden",
    // Keep native controls; CSS titlebar-area variables reserve their actual position.
    titleBarOverlay: { color: "#0c1017", symbolColor: "#e8eaf0", height: 53 },
    webPreferences: {
      preload: path.join(directory, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });
  window.removeMenu();
  window.loadFile(path.join(directory, "index.html"));
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.on("focus", sendState);
}

if (hasSingleInstanceLock) {
app.whenReady().then(async () => {
  await loadSettings();
  await loadSigningKey();
  store = new ShowStore(path.join(app.getPath("userData"), "shows"));
  await store.initialize();
  studio = new AudienceStudio(path.join(app.getPath("userData"), "audience-widgets.json"));
  sharing = new RoomSharing(path.join(app.getPath("userData"), "room-sharing.json"), await readFile(path.join(directory, "shared.html")),
    room => room.toLowerCase() === store.show.hostUsername.toLowerCase()
      ? { rows: rankCreators(store.snapshot().scores), viewers: rankViewers(store.show.gifts).slice(0, 200) }
      : { rows: [], viewers: [] },
    async room => (await store.historyList()).filter(item => !item.excluded && item.host?.toLowerCase() === room.toLowerCase())
      .map(({ title, startedAt, count, total, unassigned, creators, modes }) => ({ title, startedAt, count, total, unassigned, creators, modes }))
  );
  await Promise.all([studio.initialize(), sharing.initialize()]);
  await startOverlayServer();
    registerIpc();
    createWindow();
    scheduleRoundEnd();
    peerTimer = setInterval(() => {
      if (peersRefreshing || !sharing.peers.length) return;
      peersRefreshing = true;
      void sharing.refreshPeers().then(sendState).catch(error => console.error("Could not update shared rankings", error.message))
        .finally(() => { peersRefreshing = false; });
    }, 3000);
    decayTimer = setInterval(() => {
      if (store.activeRound?.format?.decaySeconds) sendState();
    }, 1000);
    if (settings.autoConnect && settings.lastUsername) {
    setTimeout(() => connect(settings.lastUsername).catch(() => {}), 800);
  }
}).catch(error => {
    console.error("Startup failed", error);
    dialog.showErrorBox("TikTok LIVE Scorekeeper could not start", error.message || String(error));
    app.quit();
  });
}

app.on("before-quit", event => {
  if (studioFlush && !flushingShutdown) {
    event.preventDefault();
    flushingShutdown = true;
    giftListener.stop();
    void flushStudio().catch(error => console.error("Could not save live activity", error.message)).finally(() => app.quit());
    return;
  }
  discoveryClosingIntentionally = true;
  giftListener.stop();
  clearTimeout(roundTimer);
  clearTimeout(studioTick);
  clearInterval(peerTimer);
  clearInterval(decayTimer);
  sharing?.stop();
  clearTimeout(discoveryAttentionTimer);
  clearTimeout(discoveryRetryTimer);
  clearInterval(rosterRefreshTimer);
  clearInterval(playbackHandoffTimer);
  clearInterval(loginWatcher);
});
app.on("window-all-closed", () => app.quit());
