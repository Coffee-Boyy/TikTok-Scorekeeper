const numbers = new Intl.NumberFormat();
const timeOfDay = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const metrics = { gifts: "Gift count", coins: "Coin value", "round-points": "Round gift coins" };
const events = { gift: "Gift", follow: "New follower", chat: "Comment" };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function showText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function clockText(milliseconds) {
  const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
  const readable = [Math.floor(seconds / 60), seconds % 60].map(part => String(part).padStart(2, "0")).join(":");
  return seconds === 0 ? "Time’s up" : readable;
}

function boardItem(tile) {
  const cell = element("article", "gift-tile");
  const emblem = element("span", tile.icon ? "gift-emblem" : "gift-emblem gift-emblem-box", tile.icon);
  const title = element("h2", "gift-tile-name", tile.name);
  const points = element("strong", "gift-tile-points");
  const gift = element("p", "gift-tile-gift", tile.gift);
  emblem.setAttribute("aria-hidden", "true");
  cell.append(emblem, title, gift, points);
  gift.hidden = tile.name.toLowerCase() === tile.gift.toLowerCase();
  cell.title = tile.gift;
  return { cell, points };
}

export function giftBoard(content) {
  const meta = element("div", "gift-board-meta");
  const metric = element("span", "gift-board-metric");
  const pageNumber = element("span", "gift-board-page");
  const clock = element("span", "gift-board-clock");
  const grid = element("div", "gift-board-grid");
  const empty = element("p", "empty", "No tiles on this page");
  const widgets = new Map();
  meta.append(metric, pageNumber, clock);
  content.append(meta, grid, empty);
  let lastPage;
  return {
    update(widget) {
      if (!widget.board) return;
      const { anchorPage, anchorAt, pages, tiles } = widget.board;
      const now = Date.now();
      const through = Math.min(now, widget.endedAt ?? widget.deadline ?? now);
      const steps = widget.boardCycle && anchorAt != null ? Math.floor(Math.max(0, through - anchorAt) / (widget.boardCycle * 1000)) : 0;
      const page = ((anchorPage || 1) - 1 + steps) % pages + 1;
      const changedPage = lastPage !== page;
      const visible = tiles.filter(tile => tile.page === page);
      const keys = new Set();
      grid.style.setProperty("--board-columns", widget.boardColumns || 4);
      showText(metric, metrics[widget.boardMetric] || metrics.gifts);
      showText(pageNumber, page + " / " + pages);
      pageNumber.hidden = pages <= 1;
      clock.hidden = !widget.duration;
      if (widget.duration) {
        const remaining = widget.remaining ?? (widget.deadline ? widget.deadline - now : widget.duration * 1000);
        showText(clock, clockText(remaining));
      }
      empty.hidden = visible.length > 0;
      for (const [index, tile] of visible.entries()) {
        const key = JSON.stringify([page, index, tile.gift, tile.name, tile.icon]);
        keys.add(key);
        const item = widgets.get(key) ?? boardItem(tile);
        widgets.set(key, item);
        if (grid.children[index] !== item.cell) grid.insertBefore(item.cell, grid.children[index] ?? null);
        showText(item.points, numbers.format(tile.points));
        item.cell.classList.toggle("gift-tile-scored", tile.points > 0);
        if (!changedPage && item.at !== tile.at && tile.at && now - tile.at < 1800) {
          item.cell.getAnimations().forEach(animation => animation.cancel());
          if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
            item.cell.animate([
              { filter: "brightness(1.6)", transform: "translateY(-2px)" },
              { filter: "brightness(1)", transform: "none" }
            ], { duration: 530, easing: "ease-out" });
          }
        }
        item.at = tile.at;
      }
      for (const [key, item] of widgets) {
        if (keys.has(key)) continue;
        item.cell.remove();
        widgets.delete(key);
      }
      lastPage = page;
    }
  };
}

function printLabel(item, animate) {
  const ticket = element("article", "printed-ticket");
  ticket.dataset.event = item.type;
  if (animate) ticket.classList.add("ticket-feeding");
  const header = element("header");
  header.append(element("span", "ticket-kind", events[item.type]), element("time", null, timeOfDay.format(item.at)));
  const sender = element("strong", "ticket-sender", item.name);
  const text = item.type === "gift" ? [item.text, item.count ? "×" + numbers.format(item.count) : "", item.points ? numbers.format(item.points) + " coins" : ""].filter(Boolean).join(" · ") : item.text;
  ticket.append(header, sender);
  if (text) ticket.append(element("p", "ticket-message", text));
  return ticket;
}

export function labelPrinter(content) {
  const device = element("div", "label-printer");
  const status = element("p", "printer-note");
  const reel = element("div", "printer-reel");
  const paper = element("section", "printer-paper");
  const dock = element("div", "printer-dock");
  paper.setAttribute("aria-label", "Printed labels");
  dock.setAttribute("aria-hidden", "true");
  reel.append(paper);
  device.append(reel, dock, status);
  content.append(device);
  let previous;
  return {
    update(widget) {
      const info = widget.printer;
      if (!info) return;
      device.dataset.ink = widget.printerStyle || "mono";
      device.style.setProperty("--paper-height", (widget.printerHeight || 74) + "vh");
      const labels = info.labels.map(item => item.id);
      const signature = labels.join(",");
      if (signature !== previous?.signature) {
        const known = new Set(previous?.labels);
        paper.replaceChildren(...info.labels.map(item => printLabel(item, Boolean(previous) && !known.has(item.id))));
        reel.scrollTop = reel.scrollHeight;
        previous = { signature, labels };
      }
      reel.hidden = labels.length === 0;
      showText(status, info.queued ? numbers.format(info.queued) + (info.queued === 1 ? " label queued" : " labels queued") : info.continuous ? "Continuous printing" : "Waiting for labels");
    }
  };
}
