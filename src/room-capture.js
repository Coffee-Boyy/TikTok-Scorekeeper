// Only watch roster responses from the app's own LIVE receiver. Never copy cookies,
// authorization headers or signed URLs to another client or replay a room entry.
const paths = new Map([
  ["/webcast/room/enter", "Room entry"],
  ["/webcast/room/info", "Room info"],
  ["/webcast/linkmic_multi_guest/webapp/audience_room_enter_backup", "Multi-guest roster"],
  ["/api-live/user/room", "LIVE page"]
]);

export function roomRequest(url) {
  try {
    const { protocol, hostname, pathname, searchParams } = new URL(url);
    if (protocol !== "https:" || !/(^|\.)tiktok\.com$/.test(hostname)) return null;
    const label = paths.get(pathname.replace(/\/$/, ""));
    if (!label) return null;
    return { label, roomId: searchParams.get("room_id") || searchParams.get("roomId") || "" };
  } catch {
    return null;
  }
}

export function parseRoomBody(body) {
  // Use the original decimal token for 64-bit identifiers, including arrays and camelCase keys.
  return JSON.parse(body, (key, value, context) =>
    typeof value === "number" && !Number.isSafeInteger(value) && /^\d+$/.test(context.source)
      ? context.source : value);
}

export function watchRoomResponses(contents, receive, report) {
  const network = contents.debugger;
  const pending = new Map();
  let attached = false;
  const handle = async (_event, method, params) => {
    const id = params.requestId;
    if (method === "Network.responseReceived") {
      const request = roomRequest(params.response.url);
      if (!request) return;
      if (params.response.status !== 200) return report(request.label, "HTTP " + params.response.status);
      pending.set(id, request);
    } else if (method === "Network.loadingFailed") {
      pending.delete(id);
    } else if (method === "Network.loadingFinished" && pending.has(id)) {
      const request = pending.get(id);
      pending.delete(id);
      try {
        const { body, base64Encoded } = await network.sendCommand("Network.getResponseBody", { requestId:id });
        if (!attached) return;
        const payload = parseRoomBody(base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body);
        await receive(payload, request);
      } catch (error) {
        if (attached) report(request.label, error instanceof SyntaxError ? "Unreadable response" : "Response unavailable");
      }
    }
  };
  function stop() {
    pending.clear();
    network.off("message", handle);
    if (attached && !contents.isDestroyed() && network.isAttached()) network.detach();
    attached = false;
  }
  try {
    network.attach("1.3");
    attached = true;
    network.on("message", handle);
    // A fresh hidden BrowserWindow may not have a renderer until its first
    // navigation. Never block that navigation waiting for the network domain.
    void network.sendCommand("Network.enable").catch(() => {
      if (!attached) return;
      stop();
      report("Receiver", "Response observation unavailable");
    });
    return stop;
  } catch {
    stop();
    report("Receiver", "Response observation unavailable");
    return () => {};
  }
}
