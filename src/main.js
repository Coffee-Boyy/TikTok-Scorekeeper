import { audience, command, displayData, expire } from "./studio.js";
import { tools } from "./widgets.js";
import { app, BrowserWindow, clipboard, dialog, nativeImage, ipcMain, safeStorage, session, shell } from "electron";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { parseRoomBody, watchRoomResponses } from "./room-capture.js";
import { extractRecipient, jsonSafe, normalizeGift } from "./gifts.js";
import { deduplicate, extractLinkEventRoster, extractPageBootstrap, extractRoomRoster, snapshotRoomId } from "./guests.js";
import { ShowStore } from "./store.js";
import { GiftConnection, configureSigningKey } from "./gift-connection.js";
import { loadEulerApiKey, saveEulerApiKey } from "./euler-key.js";
import { loadSigningCooldown, saveSigningCooldown, signingIdentity } from "./signing-cooldown.js";
import { DEFAULT_SETTINGS, formatRanking, publicSettings, shouldPlayGiftSound, validateEulerApiKeyChange, validateSettingsPatch } from "./settings.js";

const directory = path.dirname(fileURLToPath(import.meta.url));
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
const PORT = 17342;
let window;
let connection;
let store;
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
let rosterRefreshInProgress;
let rosterCloseTimer;
let discoveryRoomId = "";
let discoveryResults = {};
let diagnosticQueue = Promise.resolve();
let stopObserving;
const pendingSnapshots = [];
let playbackHandoffTimer;
let loginWatcher;
let settings = { ...DEFAULT_SETTINGS };
let eulerApiKey = "";
let eulerApiKeyError = "";
let signingCooldownUntil = 0;
const missedGiftIds = new Set();
const overlayClients = new Set();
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

function broadcastOverlay() {
  let scores, display;
  for (const client of overlayClients) {
    if (client.readyState !== WebSocket.OPEN || client.bufferedAmount > 512000) continue;
    if (client.board) client.send(display ??= JSON.stringify(displayData(store.show)));
    else client.send(scores ??= JSON.stringify({ type: "snapshot", scores: store.snapshot().scores }));
  }
}

function sendState() {
  const snapshot = store.snapshot();
  const currentGiftIds = new Set(snapshot.show.gifts.map(gift => gift.id));
  for (const id of missedGiftIds) if (!currentGiftIds.has(id)) missedGiftIds.delete(id);
  const payload = {
    ...snapshot,
    connection: connectionStatus,
    discovery: discoveryStatus,
    missedGiftIds: [...missedGiftIds],
    settings: {
      ...publicSettings(settings),
      eulerApiKeySource: eulerApiKey ? "saved" : process.env.SIGN_API_KEY ? "environment" : "none",
      eulerApiKeyError
    },
    overlayUrl: `http://127.0.0.1:${PORT}/overlay`
  };
  window?.webContents.send("state:changed", payload);
  broadcastOverlay();
  return payload;
}

function setDiscoveryStatus(state, detail) {
  discoveryStatus = { state, detail };
  sendState();
}

async function mergeLinkEvent(raw, eventName) {
  const host = store.show.participants.find(p => p.role === "host");
  const users = extractLinkEventRoster(jsonSafe(raw), host?.tiktokUserId || discoveryHost.userId, host?.handle || discoveryUsername);
  if (!users.length) return;
  const result = await store.upsertDiscoveredParticipants(users);
  reportRosterSource("Link messages", users.length + " guests");
  setDiscoveryStatus("live", `${eventName}: ${users.length} linked user${users.length === 1 ? "" : "s"} · ${result.added} added`);
}

async function ingestGift(rawGift) {
  const safeRaw = jsonSafe(rawGift);
  const recipient = extractRecipient(safeRaw);
  if ((recipient.userId && recipient.userId !== "0") || recipient.name) {
    await store.upsertDiscoveredParticipants([{
      userId: recipient.userId === "0" ? "" : recipient.userId,
      name: recipient.name,
      source: "gift-recipient"
    }]);
  }
  const normalized = normalizeGift(safeRaw, store.show.participants);
  const alreadyCompleted = normalized.sourceMessageId && store.show.gifts.some(event =>
    event.sourceMessageId === normalized.sourceMessageId && event.scoreable);
  await store.recordGift(normalized, safeRaw);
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
  onRoom: (roomId, username) => username === discoveryUsername
    ? bindDiscoveryRoom(roomId, discoveryAttempt)
    : store.beginStreamSession({roomId, hostUsername: username}),
  onGift: ingestGift,
  onAudience: handleAudience,
  onLink: data => mergeLinkEvent(data, "Live guest update"),
  onLinkError: () => setDiscoveryStatus("error", "A live guest update failed. Existing guests remain; use Refresh guests to reconcile the roster."),
  onRecovered: () => refreshGuestRoster(discoveryAttempt),
  onFatal: () => {
    connection = undefined;
    // Room discovery can still succeed when the independent gift listener is unavailable.
    if (discoveryWindow && !discoveryHadSnapshot) setDiscoveryStatus("capturing", "Reading guests independently of the gift listener…");
  }
});

function closeReceiverAfterRoster() {
  stopObserving?.();
  stopObserving = undefined;
  clearTimeout(rosterCloseTimer);
  rosterCloseTimer = undefined;
  clearTimeout(discoveryAttentionTimer);
  clearTimeout(discoveryRetryTimer);
  clearInterval(rosterRefreshTimer);
  rosterRefreshTimer = undefined;
  clearInterval(playbackHandoffTimer);
  clearInterval(loginWatcher);
  if (discoveryWindow && !discoveryWindow.isDestroyed()) {
    discoveryClosingIntentionally = true;
    discoveryWindow.close();
  }
}

function reportRosterSource(label, outcome) {
  // Last outcome per source only. Do not log URLs, payloads, account IDs or credentials.
  discoveryResults[label] = outcome;
  const summary = JSON.stringify({ updatedAt: new Date().toISOString(), sources: discoveryResults }, null, 2);
  const file = path.join(app.getPath("userData"), "guest-discovery.json");
  diagnosticQueue = diagnosticQueue.then(() => writeFile(file, summary)).catch(() => {});
}

function currentRoom(attempt, roomId) {
  return attempt === discoveryAttempt && roomId && roomId === discoveryRoomId &&
    roomId === store.show.streamSessionId;
}

async function bindDiscoveryRoom(roomId, attempt, streamId = "") {
  if (attempt !== discoveryAttempt || !roomId) return;
  discoveryRoomId = roomId;
  await store.beginStreamSession({ roomId, streamId, hostUsername: discoveryUsername });
  if (!currentRoom(attempt,roomId)) return;
  const saved = store.show.participants.find(p => p.role === "host");
  discoveryHost = { userId: saved?.tiktokUserId || "", handle: discoveryUsername };
  for (const item of pendingSnapshots.splice(0)) {
    if (item.roomId === roomId) await acceptRoster(item.roster, item.label, roomId, attempt);
  }
  if (!currentRoom(attempt,roomId) || discoveryHadSnapshot || !discoveryWindow) return;
  if (!rosterRefreshTimer) {
    rosterRefreshTimer = setInterval(() => void refreshGuestRoster(attempt), 15_000);
    void refreshGuestRoster(attempt);
  }
}

async function acceptRoster(roster, label, roomId, attempt) {
  if (!currentRoom(attempt, roomId)) return;
  const hostId = discoveryHost.userId || roster.host.userId;
  if (hostId && roster.host.userId && hostId !== roster.host.userId) return;
  const guests = deduplicate(roster.guests,hostId,discoveryUsername);
  if (!guests.length) return;
  if (roster.host.userId && roster.host.userId !== discoveryHost.userId) {
    discoveryHost.userId = roster.host.userId;
    await store.updateHost(roster.host);
    if (!currentRoom(attempt,roomId)) return;
  }
  const result = await store.upsertDiscoveredParticipants(guests);
  if (!currentRoom(attempt,roomId)) return;
  discoveryHadSnapshot = true;
  setDiscoveryStatus("ready", `${label} · ${guests.length} guest(s) found · ${result.added} added`);
  // Allow accompanying group/cohost responses to fill in names before closing.
  if (!rosterCloseTimer) {
    rosterCloseTimer = setTimeout(() => {
      if (currentRoom(attempt,roomId)) closeReceiverAfterRoster();
    }, 1800);
  }
}

// Shape-only diagnostics help distinguish an empty roster from a changed response.
function describeEmptyRoster(payload) {
  const fields = new Set();
  function inspect(obj, depth) {
    if (!obj || typeof obj !== "object" || depth > 7 || Array.isArray(obj)) return;
    for (const [key, value] of Object.entries(obj)) {
      if (!/^[a-zA-Z_]{1,54}$/.test(key)) continue;
      if (/guest|linked|group_live|groupLive|linkmic|cohost|multi_live|multiLive|member_list/i.test(key)) {
        fields.add(key+(Array.isArray(value) ? "["+value.length+"]" : ""));
      }
      if (/^(data|room|liveRoom|roomInfo|room_info)$|social|guest|link|group|cohost|multi/i.test(key)) inspect(value,depth+1);
    }
  }
  inspect(payload,0);
  return "0 guests · "+([...fields].slice(0,20).join(", ") || "no roster fields");
}

async function readRoster(payload, { label, roomId: requestedId }, attempt) {
  if (attempt !== discoveryAttempt || !payload) return;
  const status = payload.status_code ?? payload.statusCode;
  if (status != null && Number(status) !== 0) {
    reportRosterSource(label, "TikTok status " + (Number(status) || "error"));
    return;
  }
  const id = snapshotRoomId(payload);
  if (id && requestedId && id !== requestedId) return;
  const roomId = id || requestedId;
  const roster = extractRoomRoster(payload, discoveryUsername, discoveryHost.userId);
  if (roster.host.handle.toLowerCase() !== discoveryUsername.toLowerCase()) return;
  reportRosterSource(label, roster.guests.length ? `${roster.guests.length} guests` : describeEmptyRoster(payload));
  if (!roster.guests.length) return;
  if (!discoveryRoomId) {
    if (roomId && pendingSnapshots.length < 10) pendingSnapshots.push({ roster, label, roomId });
    return;
  }
  if (roomId) await acceptRoster(roster, label, roomId, attempt);
}

async function refreshGuestRoster(attempt) {
  const roomId = discoveryRoomId;
  if (!currentRoom(attempt,roomId) || rosterRefreshInProgress === attempt) return;
  rosterRefreshInProgress = attempt;
  const receiver = session.fromPartition("persist:tiktok-scorekeeper-auth");
  const endpoints = [
    ["Room info", `/webcast/room/info/?aid=1988&room_id=${encodeURIComponent(roomId)}`],
    ["Multi-guest roster", `/webcast/linkmic_multi_guest/webapp/audience_room_enter_backup/?aid=1988&app_id=1988&live_id=12&room_id=${encodeURIComponent(roomId)}`]
  ];
  try {
    const requests = endpoints.map(async ([label, pathname]) => {
      try {
        const response = await receiver.fetch("https://webcast.us.tiktok.com"+pathname, {
          credentials: "include", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000)
        });
        if (!currentRoom(attempt,roomId)) return;
        if (!response.ok) return reportRosterSource(label,"HTTP " + response.status);
        await readRoster(parseRoomBody(await response.text()), { label, roomId }, attempt);
      } catch (error) {
        if (currentRoom(attempt,roomId)) reportRosterSource(label,error instanceof SyntaxError ? "Unreadable response" : "Unavailable");
      }
    });
    requests.push(giftListener.roomInfo(roomId).then(info =>
      readRoster(info,{label:"Connector room",roomId},attempt)
    ).catch(() => {
      if (currentRoom(attempt,roomId)) reportRosterSource("Connector room","Unavailable");
    }));
    await Promise.all(requests);
  } finally {
    if (rosterRefreshInProgress === attempt) rosterRefreshInProgress = null;
  }
}

async function capturePageBootstrap(attempt) {
  if (attempt !== discoveryAttempt || discoveryHadSnapshot || discoveryLoginRequested || !discoveryWindow || discoveryWindow.isDestroyed()) return false;
  let state;
  try {
    const body = await discoveryWindow.webContents.executeJavaScript(
      "document.getElementById('SIGI_STATE')?.textContent || '{}'", true);
    state = parseRoomBody(body).LiveRoom;
  } catch { return false; }
  const bootstrap = extractPageBootstrap(state?.liveRoomUserInfo, discoveryUsername);
  if (!bootstrap || bootstrap.host.handle.toLowerCase() !== discoveryUsername.toLowerCase() ||
      attempt !== discoveryAttempt || discoveryHadSnapshot || discoveryLoginRequested) return false;
  if (discoveryRoomId && discoveryRoomId !== bootstrap.roomId) return false;
  await bindDiscoveryRoom(bootstrap.roomId, attempt, bootstrap.streamId);
  if (!currentRoom(attempt,bootstrap.roomId)) return false;
  discoveryHost = { userId: bootstrap.host.userId, handle: bootstrap.host.handle };
  await store.updateHost(bootstrap.host);
  if (!currentRoom(attempt,bootstrap.roomId)) return false;
  discoveryHasBootstrap = true;
  await readRoster(state.liveRoomUserInfo, {label:"Page roster",roomId:bootstrap.roomId},attempt);
  if (!discoveryHadSnapshot && currentRoom(attempt,bootstrap.roomId)) {
    setDiscoveryStatus("capturing", "LIVE found · waiting for guest roster…");
  }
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
  if (await pageNeedsLogin()) {
    await openLogin(targetUrl, attempt);
    return;
  }
  if (!discoveryHasBootstrap) await capturePageBootstrap(attempt);
  if (attempt !== discoveryAttempt || discoveryHadSnapshot || !discoveryWindow) return;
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
    const found = store.show.participants.some(p => p.role === "guest" && p.discoverySource);
    setDiscoveryStatus(found ? "live" : "error", found
      ? "Showing guests from live updates. Full roster unavailable."
      : "No linked guests returned. Check the LIVE and use Refresh guests to retry.");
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
    if (attempt !== discoveryAttempt || discoveryHadSnapshot || !discoveryWindow) return;
    clearInterval(playbackHandoffTimer);
    await acceptComputerPlayback();
    if (attempt !== discoveryAttempt || discoveryHadSnapshot || !discoveryWindow) return;
    playbackHandoffTimer = setInterval(() => void acceptComputerPlayback(), 2_000);
    if (discoveryLoginRequested) return;
    await capturePageBootstrap(attempt);
  } catch (error) {
    discoveryLastError = error.message;
  }
  if (attempt !== discoveryAttempt || discoveryHadSnapshot || !discoveryWindow) return;
  clearTimeout(discoveryAttentionTimer);
  discoveryAttentionTimer = setTimeout(() => {
    void finishLiveAttempt(targetUrl, attempt, retry);
  }, retry ? 10_000 : 8_000);
}

async function discoverGuests(username) {
  const cleanUsername = String(username || "").trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9._]{2,32}$/.test(cleanUsername)) throw new Error("Enter a valid TikTok username.");
  discoveryUsername = cleanUsername;
  discoveryHost = { handle: cleanUsername, userId: "" };
  discoveryRoomId = "";
  discoveryResults = {};
  pendingSnapshots.length = 0;
  stopObserving?.();
  stopObserving = undefined;
  clearTimeout(rosterCloseTimer);
  rosterCloseTimer = undefined;
  const attempt = ++discoveryAttempt;
  discoveryHadSnapshot = false;
  discoveryHasBootstrap = false;
  discoveryLoginRequested = false;
  discoveryLastError = "";
  discoveryRetryCount = 0;
  clearInterval(rosterRefreshTimer);
  rosterRefreshTimer = undefined;
  clearInterval(playbackHandoffTimer);
  clearTimeout(discoveryAttentionTimer);
  clearTimeout(discoveryRetryTimer);
  clearInterval(loginWatcher);

  if (discoveryWindow && !discoveryWindow.isDestroyed()) {
    discoveryClosingIntentionally = true;
    discoveryWindow.destroy();
  }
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
    discoveryWindow.webContents.setAudioMuted(true);
    discoveryWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    const receiver = discoveryWindow;
    discoveryWindow.on("closed", () => {
      if (discoveryWindow !== receiver) return;
      stopObserving?.();
      stopObserving = undefined;
      const unexpectedClose = !discoveryClosingIntentionally;
      discoveryClosingIntentionally = false;
      clearTimeout(discoveryAttentionTimer);
      clearTimeout(discoveryRetryTimer);
      clearInterval(rosterRefreshTimer);
      rosterRefreshTimer = undefined;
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
    const stop = watchRoomResponses(discoveryWindow.webContents,
      (payload, request) => readRoster(payload,{ ...request, label: "Browser " + request.label },attempt),
      (label,outcome) => { if (attempt === discoveryAttempt) reportRosterSource("Browser "+label,outcome); });
    if (attempt !== discoveryAttempt || !discoveryWindow) { stop(); return sendState(); }
    stopObserving = stop;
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

async function connect(username) {
  const cleanUsername = String(username || "").trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9._]{2,32}$/.test(cleanUsername)) throw new Error("Enter a valid TikTok username.");

  giftListener.stop();
  setStatus("connecting", `Connecting to @${cleanUsername}…`);
  connection = { username: cleanUsername };
  const discovery = discoverGuests(cleanUsername);
  giftListener.start(cleanUsername);
  settings.lastUsername = cleanUsername;
  await saveSettings();
  await discovery;
  return sendState();
}

const baseUrl = `http://127.0.0.1:${PORT}`;
const assetPath = name => path.join(app.getPath("userData"), "studio-images", name);
const boards = new Set(["active","totals","supporters",...Object.keys(tools),...Array.from({ length: 8 }, (_,i) => "slot"+i),
  "badge0","badge1","badge2","badge3"]);
async function startOverlayServer() {
  const files = new Map();
  for (const file of ["overlay.html","board.html","boards.js","boards.css","widgets.js","studio.js"]) {
    const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html";
    files.set("/"+file.replace(".html",""), [type,await readFile(path.join(directory,file))]);
  }
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, baseUrl);
      if (request.headers.host !== new URL(baseUrl).host) return response.writeHead(403).end();
      if (/^\/images\/[a-f0-9-]{36}\.png$/.test(url.pathname)) {
        const image = await readFile(assetPath(path.basename(url.pathname)));
        response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=86400" });
        return response.end(image);
      }
      if (!files.has(url.pathname)) return response.writeHead(404).end();
      const [type, contents] = files.get(url.pathname);
      response.writeHead(200, {
        "Content-Type": type+"; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline' 'self'; connect-src ws://127.0.0.1:${PORT}`
      });
      response.end(contents);
    } catch { response.writeHead(404).end(); }
  });
  const webSockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    if (request.headers.origin !== baseUrl || !["/events","/boards"].includes(request.url)) return socket.destroy();
    webSockets.handleUpgrade(request, socket, head, client => {
      client.board = request.url === "/boards";
      overlayClients.add(client);
      client.on("close", () => overlayClients.delete(client));
      client.on("error", () => client.terminate());
      broadcastOverlay();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, "127.0.0.1", resolve);
  });
}

let eventTimer;
function handleAudience(type, data) {
  if (!audience(store.show,type,data) || eventTimer) return;
  // Coalesce bursts of likes so they don't produce one SQLite write per viewer.
  eventTimer = setTimeout(() => {
    eventTimer = null;
    void saveStudio().catch(error => setStatus("error",error.message));
  }, 750);
}
async function saveStudio() {
  await store.persist();
  sendState();
}
function registerStudio() {
  ipcMain.handle("studio:command", async (event, action, input) => {
    assertTrusted(event);
    if (expire(store.show)) await saveStudio();
    command(store.show, action, input);
    await saveStudio();
  });
  ipcMain.handle("studio:copy", (event, board) => {
    assertTrusted(event);
    if (!boards.has(board)) throw Error("Unknown overlay.");
    const url = baseUrl+"/board?view="+board;
    clipboard.writeText(url);
    return url;
  });
  ipcMain.handle("studio:image", async event => {
    assertTrusted(event);
    const result = await dialog.showOpenDialog(window, { properties: ["openFile"],
      filters: [{ name: "Portrait, logo or gift", extensions: ["jpg","jpeg","png","webp"] }] });
    if (result.canceled) return null;
    const image = nativeImage.createFromPath(result.filePaths[0]);
    if (image.isEmpty()) throw Error("Could not open this image. Try a PNG or JPEG.");
    const { width,height } = image.getSize();
    const size = Math.min(width,height);
    const square = image.crop({ x: Math.floor((width-size)/2), y: Math.floor((height-size)/2), width:size, height:size });
    const name = crypto.randomUUID()+".png";
    await mkdir(path.dirname(assetPath(name)), { recursive: true });
    await writeFile(assetPath(name),square.resize({ width:384 }).toPNG());
    return name;
  });
  ipcMain.handle("studio:backup", async (event, restore) => {
    assertTrusted(event);
    const filters = [{ name: "Team configurations", extensions: ["json"] }];
    if (restore) {
      const result = await dialog.showOpenDialog(window,{ filters,properties:["openFile"] });
      if (result.canceled) return false;
      command(store.show,"restore",JSON.parse(await readFile(result.filePaths[0],"utf8")));
      await saveStudio();
    } else {
      const result = await dialog.showSaveDialog(window,{ filters,defaultPath:"team-settings.json" });
      if (result.canceled) return false;
      await writeFile(result.filePath, JSON.stringify({ slots:store.show.studio.slots.map(s => s.config) },null,2));
    }
    return true;
  });
}

function registerIpc() {
  ipcMain.handle("app:state", event => { assertTrusted(event); return sendState(); });
  ipcMain.handle("gift:assign", async (event, giftId, participantId) => { assertTrusted(event); await store.assignGift(giftId, participantId); return sendState(); });
  ipcMain.handle("gift:assign-many", async (event, giftIds, participantId) => { assertTrusted(event); await store.assignGifts(giftIds, participantId); return sendState(); });
  ipcMain.handle("gift:clear-missed", event => { assertTrusted(event); missedGiftIds.clear(); return sendState(); });
  ipcMain.handle("show:reset-scores", async event => { assertTrusted(event); await store.resetScores(); missedGiftIds.clear(); return sendState(); });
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
  ipcMain.handle("stream:discover", async (event, username) => { assertTrusted(event); return discoverGuests(username); });
  ipcMain.handle("stream:disconnect", async event => {
    assertTrusted(event);
    connection = undefined;
    giftListener.stop();
    discoveryAttempt++;
    closeReceiverAfterRoster();
    clearTimeout(discoveryAttentionTimer);
    clearTimeout(discoveryRetryTimer);
    clearInterval(rosterRefreshTimer);
    rosterRefreshTimer = undefined;
    clearInterval(playbackHandoffTimer);
    clearInterval(loginWatcher);
    settings.lastUsername = "";
    await saveSettings();
    if (discoveryWindow && !discoveryWindow.isDestroyed()) {
      discoveryClosingIntentionally = true;
      discoveryWindow.close();
    }
    discoveryStatus = { state: "idle", detail: "Guest discovery stopped" };
    setStatus("disconnected", "Disconnected");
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
  ipcMain.handle("ranking:copy", event => {
    assertTrusted(event);
    const scores = store.snapshot().scores;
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
  ipcMain.handle("reports:index", (event, date) => {
    assertTrusted(event);
    return store.reportIndex(date);
  });
  ipcMain.handle("reports:range", (event, from, to) => {
    assertTrusted(event);
    return store.reportRange(from, to);
  });
  ipcMain.handle("reports:day", (event, date) => {
    assertTrusted(event);
    return store.reportDaily(date);
  });
  ipcMain.handle("reports:show", (event, showId) => {
    assertTrusted(event);
    return store.reportShow(showId);
  });
  ipcMain.handle("reports:export-show", async (event, showId) => {
    assertTrusted(event);
    const { title, csv } = store.reportCsv(showId);
    const suggested = `${title.replace(/[^a-z0-9_-]+/gi, "-") || "show"}-gifts.csv`;
    const result = await dialog.showSaveDialog(window, {
      defaultPath: suggested,
      filters: [{ name: "CSV", extensions: ["csv"] }]
    });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, csv, "utf8");
    return result.filePath;
  });
  ipcMain.handle("reports:export-day", async (event, date) => {
    assertTrusted(event);
    const csv = store.reportDailyCsv(date);
    const result = await dialog.showSaveDialog(window, {
      defaultPath: `${date}-daily-report.csv`,
      filters: [{ name: "CSV", extensions: ["csv"] }]
    });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, csv, "utf8");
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
  await startOverlayServer();
    registerIpc();
    registerStudio();
    setInterval(() => {
      if (expire(store.show)) void saveStudio().catch(error => setStatus("error",error.message));
    }, 250).unref();
    createWindow();
    if (settings.autoConnect && settings.lastUsername) {
    setTimeout(() => connect(settings.lastUsername).catch(() => {}), 800);
  }
}).catch(error => {
    console.error("Startup failed", error);
    dialog.showErrorBox("TikTok LIVE Scorekeeper could not start", error.message || String(error));
    app.quit();
  });
}

app.on("before-quit", () => {
  discoveryClosingIntentionally = true;
  giftListener.stop();
  clearTimeout(discoveryAttentionTimer);
  clearTimeout(discoveryRetryTimer);
  clearInterval(rosterRefreshTimer);
  rosterRefreshTimer = undefined;
  clearInterval(playbackHandoffTimer);
  clearInterval(loginWatcher);
});
app.on("window-all-closed", () => app.quit());
