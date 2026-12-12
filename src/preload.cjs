const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("scorekeeper", {
  getState: () => ipcRenderer.invoke("app:state"),
  assignGift: (giftId, participantId) => ipcRenderer.invoke("gift:assign", giftId, participantId),
  assignGifts: (giftIds, participantId) => ipcRenderer.invoke("gift:assign-many", giftIds, participantId),
  clearMissedGifts: () => ipcRenderer.invoke("gift:clear-missed"),
  resetScores: () => ipcRenderer.invoke("show:reset-scores"),
  startRound: (showId, seconds, stageIds) => ipcRenderer.invoke("round:start", showId, seconds, stageIds),
  endRound: roundId => ipcRenderer.invoke("round:end", roundId),
  addRoomGuest: (showId, username) => ipcRenderer.invoke("preset:add-guest", showId, username),
  saveRoomPreset: (showId, name, guestIds) => ipcRenderer.invoke("preset:save", showId, name, guestIds),
  applyRoomPreset: (showId, presetId) => ipcRenderer.invoke("preset:apply", showId, presetId),
  deleteRoomPreset: (showId, presetId) => ipcRenderer.invoke("preset:delete", showId, presetId),
  hideRecentRoom: username => ipcRenderer.invoke("preset:hide-recent", username),
  setFormat: (showId, values) => ipcRenderer.invoke("studio:format", showId, values),
  extendRound: (showId, phase) => ipcRenderer.invoke("studio:extension", showId, phase),
  setRoundReady: (showId, ready, stageIds) => ipcRenderer.invoke("studio:ready", showId, ready, stageIds),
  bindViewer: (giftId, guestId, scope) => ipcRenderer.invoke("studio:bind-viewer", giftId, guestId, scope),
  saveWidget: (showId, values) => ipcRenderer.invoke("studio:widget", showId, values),
  widgetAction: (showId, id, action, adjustment) => ipcRenderer.invoke("studio:widget-action", showId, id, action, adjustment),
  widgetUrl: (id, preview) => ipcRenderer.invoke("studio:widget-url", id, preview),
  exportWidget: id => ipcRenderer.invoke("studio:widget-export", id),
  sessions: () => ipcRenderer.invoke("studio:reports"),
  sessionReport: (id, method) => ipcRenderer.invoke("studio:report", id, method),
  reportAction: (id, action, method) => ipcRenderer.invoke("studio:report-action", id, action, method),
  exportWorkbook: id => ipcRenderer.invoke("studio:workbook", id),
  reportBundle: id => ipcRenderer.invoke("studio:report-bundle", id),
  sharingAction: (action, values) => ipcRenderer.invoke("studio:sharing", action, values),
  openEulerKeyHelp: () => ipcRenderer.invoke("help:euler-key"),
  openEulerPricingHelp: () => ipcRenderer.invoke("help:euler-pricing"),
  setActiveDancer: participantId => ipcRenderer.invoke("dancer:set", participantId),
  getRoutingGiftCatalog: () => ipcRenderer.invoke("routing:gift-catalog"),
  setRoutingRule: (giftName, participantId) => ipcRenderer.invoke("rules:set", giftName, participantId),
  removeRoutingRule: giftName => ipcRenderer.invoke("rules:delete", giftName),
  connect: username => ipcRenderer.invoke("stream:connect", username),
  discoverGuests: username => ipcRenderer.invoke("stream:discover", username),
  disconnect: () => ipcRenderer.invoke("stream:disconnect"),
  toggleAutoConnect: () => ipcRenderer.invoke("settings:autoconnect"),
  updateSettings: patch => ipcRenderer.invoke("settings:update", patch),
  previewRanking: patch => ipcRenderer.invoke("settings:preview-ranking", patch),
  copyRanking: roundId => ipcRenderer.invoke("ranking:copy", roundId),
  copyOverlay: () => ipcRenderer.invoke("overlay:copy"),
  exportCsv: () => ipcRenderer.invoke("show:export"),
  onStateChanged: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("state:changed", listener);
    return () => ipcRenderer.removeListener("state:changed", listener);
  },
  onGiftSound: callback => {
    const listener = (_event, sound) => callback(sound);
    ipcRenderer.on("gift:sound", listener);
    return () => ipcRenderer.removeListener("gift:sound", listener);
  }
});
