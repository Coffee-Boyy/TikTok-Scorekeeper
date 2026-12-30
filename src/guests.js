function text(value) {
  return value === undefined || value === null ? "" : String(value);
}

function first(...values) {
  return values.map(text).find(Boolean) || "";
}

function values(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") return Object.values(value);
  return [];
}

function normalizeUser(candidate, source) {
  if (!candidate || typeof candidate !== "object") return null;
  const nested = candidate.user || candidate.user_info || candidate.userInfo ||
    candidate.member_user || candidate.memberUser || candidate.owner || candidate.value || {};
  const user = nested.user || nested.user_info || nested.userInfo || nested;
  // Prefer explicit string identifiers to already rounded JS numbers or a seat's ID.
  const userId = [
    candidate.user_id_str, candidate.userIdStr, user.user_id_str, user.userIdStr,
    user.id_str, user.idStr, user.user_id, user.userId, user.id,
    candidate.user_id, candidate.userId, candidate.id_str, candidate.idStr, candidate.id
  ].filter(id => typeof id !== "number" || Number.isSafeInteger(id)).map(text)
    .find(id => id && id !== "0") || "";
  const handle = first(
    candidate.display_id,
    candidate.displayId,
    candidate.unique_id,
    candidate.uniqueId,
    user.display_id,
    user.displayId,
    user.unique_id,
    user.uniqueId
  ).replace(/^@/, "");
  const name = first(
    candidate.nickname,
    candidate.nick_name,
    candidate.nickName,
    user.nickname,
    user.nick_name,
    user.nickName,
    handle,
    userId ? `TikTok guest ${userId.slice(-6)}` : ""
  );
  const linkMicId = first(candidate.linkmic_id_str, candidate.linkmicIdStr, candidate.linkmic_id, candidate.linkmicId);
  if (!userId && !handle) return null;
  return { userId, handle, name, linkMicId, source };
}

function pushUsers(target, source, sourceName) {
  for (const item of values(source)) {
    const normalized = normalizeUser(item, sourceName);
    if (normalized) target.push(normalized);
  }
}

export function usefulName(user) {
  return user.name && user.name !== user.handle && !/^TikTok guest /.test(user.name) ? user.name : "";
}

export function deduplicate(users, hostUserId = "", hostHandle = "") {
  const byKey = new Map();
  const normalizedHostHandle = text(hostHandle).replace(/^@/, "").toLowerCase();
  for (const user of users) {
    if (hostUserId && user.userId === text(hostUserId)) continue;
    if (normalizedHostHandle && user.handle.toLowerCase() === normalizedHostHandle) continue;
    const key = user.userId ? `id:${user.userId}` : `handle:${user.handle.toLowerCase()}`;
    const current = byKey.get(key);
    byKey.set(key, current ? {
      ...current,
      ...user,
      userId: user.userId || current.userId,
      handle: user.handle || current.handle,
      name: usefulName(user) || usefulName(current) || user.handle || current.handle || current.name,
      linkMicId: user.linkMicId || current.linkMicId,
      source: current.source === user.source ? current.source : `${current.source},${user.source}`
    } : user);
  }
  return [...byKey.values()];
}

export function extractPageBootstrap(liveRoomUserInfo, fallbackHostHandle = "") {
  const user = liveRoomUserInfo?.user || {};
  const liveRoom = liveRoomUserInfo?.liveRoom || {};
  const roomId = first(user.roomIdStr, user.room_id_str, user.roomId, user.room_id, liveRoom.roomId, liveRoom.room_id, liveRoom.id_str, liveRoom.id);
  const status = Number(liveRoom.status || 0);
  if (!roomId || roomId === "0" || status !== 2) return null;
  return {
    roomId,
    streamId: first(liveRoom.streamId, liveRoom.stream_id),
    host: {
      userId: first(user.id, user.userId, user.user_id),
      handle: first(user.uniqueId, user.unique_id, fallbackHostHandle).replace(/^@/, ""),
      name: first(user.nickname, user.uniqueId, fallbackHostHandle),
      linkMicId: "",
      source: "page-bootstrap"
    }
  };
}

export function roomData(response) {
  return response?.data?.data ?? response?.data ?? response ?? {};
}

export function snapshotRoomId(response) {
  const data = roomData(response);
  const room = data.room || data.liveRoom || data;
  return first(room.id_str, room.idStr, room.room_id_str, room.roomIdStr,
    room.room_id, room.roomId, room.id, data.user?.roomId, data.user?.room_id);
}

// Inspect known roster containers only. Top viewers, waiting lists, applicants
// and battle supporters are not members of the cast.
export function extractRoomRoster(response, fallbackHostHandle = "", hostUserId = "") {
  const data = roomData(response);
  const roots = [...new Set([data, data.room, data.liveRoom, data.live_room, data.room_info,
    data.roomInfo, data.liveRoomUserInfo?.liveRoom].filter(Boolean))];
  const owner = roots.find(r => r.owner)?.owner || data.user;
  const host = normalizeUser(owner, "room-owner") || {
    userId: first(data.owner_user_id, data.ownerUserId), handle: "", name: "",
    linkMicId: "", source: "room-owner"
  };
  host.handle ||= text(fallbackHostHandle).replace(/^@/, "");
  const users = [];
  for (const room of roots) {
    const social = room.social_interaction || room.socialInteraction;
    const multi = social?.multi_live || social?.multiLive || room.multi_live || room.multiLive;
    const group = room.group_live_session || room.groupLiveSession || social?.group_live_session || social?.groupLiveSession;
    const link = room.link_mic || room.linkMic || room.linkmic;
    const linked = (obj, source) => {
      if (!obj) return;
      for (const key of ["linked_users","linkedUsers","linked_user_list","linkedUserList","linked_list","linkedList"]) {
        pushUsers(users, obj[key], source);
      }
    };
    linked(social?.cohost || social?.co_host || social?.coHost, "room-cohost");
    linked(link, "room-linkmic");
    linked(room, "room-linkmic");
    for (const parent of [room, multi, link]) {
      if (!parent) continue;
      const info = parent.room_multi_guest_linkmic_info || parent.roomMultiGuestLinkmicInfo || parent;
      const guests = info.multi_guest_linkmic_info || info.multiGuestLinkmicInfo;
      linked(guests, parent === room ? "room-multiguest-backup" : "room-multiguest");
      if (info !== room && info !== link) linked(info, "room-multiguest");
    }
    for (const container of [room,group]) {
      pushUsers(users, container?.group_live_members || container?.groupLiveMembers, "room-group-live");
    }
    const battle = link?.battle_info || link?.battleInfo || room.battle_info || room.battleInfo;
    pushUsers(users, battle?.anchors_info || battle?.anchorsInfo, "room-battle");
    pushUsers(users, battle?.battle_settings?.battle_users || battle?.battleSettings?.battleUsers, "room-battle");
  }
  return { host, guests: deduplicate(users, host.userId || hostUserId, host.handle) };
}

export function extractLinkEventRoster(event, hostUserId = "", hostHandle = "") {
  const users = [];
  const list = event?.listChangeContent?.list || event?.list_change_content?.list;
  pushUsers(users, list?.linkedList || list?.linked_list, "link-layer");

  const cohostList = event?.businessContent?.cohostContent?.listChangeBizContent ||
    event?.business_content?.cohost_content?.list_change_biz_content;
  pushUsers(users, cohostList?.userInfos || cohostList?.user_infos, "link-cohost");
  pushUsers(users, cohostList?.guestUserInfos || cohostList?.guest_user_infos, "link-guest");

  for (const container of [event?.enterContent, event?.inviteContent, event?.replyContent,
    event?.enter_content, event?.invite_content, event?.reply_content]) {
    pushUsers(users, container?.linkedUsers || container?.linked_users, "link-method");
  }
  pushUsers(users, event?.cohostListChangeContent?.users || event?.cohost_list_change_content?.users, "link-cohost");
  pushUsers(users, event?.groupLiveSession?.groupLiveMembers || event?.group_live_session?.group_live_members, "link-group");
  pushUsers(users, event?.userStates || event?.user_states, "link-state");
  pushUsers(users, event?.linkedUsers || event?.linked_users, "link-method");
  pushUsers(users, event?.linkedListChangeContent?.linkedUsers || event?.linked_list_change_content?.linked_users, "link-method");
  pushUsers(users, event?.listChangeContent?.linkedUsers || event?.list_change_content?.linked_users, "link-method");
  for (const group of values(event?.groupChangeContent?.groupUser?.user || event?.group_change_content?.group_user?.user)) {
    pushUsers(users, group?.allUser?.linkedList || group?.all_user?.linked_list, "link-group");
  }
  pushUsers(users, event?.anchorsInfo || event?.anchors_info, "link-battle");

  return deduplicate(users, hostUserId, hostHandle);
}
