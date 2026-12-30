const reportPage = document.getElementById("reports-page");
const reportElement = id => document.getElementById(id);
const reportEscape = value => String(value ?? "").replace(/[&<>'"]/g, character =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
const reportNumber = value => Number(value || 0).toLocaleString();
const reportLocalDay = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const reportDayLabel = day => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const reportColors = ["#25f4ee", "#ff375f", "#ffbd4a", "#8778ff", "#49e69a", "#8d97ab"];
let reportRange;
let reportDay;
let reportShowId;
let reportMetric = "points";
let rangeRequest = 0;
let dayRequest = 0;
let reportRefreshTimer;

function reportFailure(error) {
  const element = reportElement("report-error");
  element.textContent = error.message || String(error);
  element.hidden = false;
}

function clearReportFailure() {
  reportElement("report-error").hidden = true;
}

function reportMetricCard(label, value, detail = "") {
  return `<div class="report-metric"><span>${reportEscape(label)}</span><b>${reportNumber(value)}</b>${detail ? `<small>${reportEscape(detail)}</small>` : ""}</div>`;
}

function reportEmpty(message) {
  return `<p class="report-empty">${reportEscape(message)}</p>`;
}

function reportRankings(items, target, nameKey = "name") {
  if (!items.length) {
    reportElement(target).innerHTML = reportEmpty("No gifts in this range.");
    return;
  }
  const max = Math.max(items[0].points, 1);
  reportElement(target).innerHTML = items.slice(0, 8).map((item, index) => `
    <div class="report-rank-row" title="${reportEscape(`${reportNumber(item.gifts)} ${item.gifts === 1 ? "gift" : "gifts"} across ${item.shows} ${item.shows === 1 ? "show" : "shows"}`)}">
      <div class="report-rank-line"><span>${index + 1}. ${reportEscape(item[nameKey])}</span><b>${reportNumber(item.points)} pts</b></div>
      <div class="report-rank-track"><div class="report-rank-fill" data-rank-width="${Math.max(2, item.points / max * 100)}"></div></div>
    </div>`).join("");
  for (const bar of reportElement(target).querySelectorAll("[data-rank-width]")) {
    bar.style.width = `${bar.dataset.rankWidth}%`;
  }
}

function reportTrend() {
  const days = reportRange?.days || [];
  const target = reportElement("report-trend");
  if (!days.length) { target.innerHTML = reportEmpty("Choose a date range."); return; }
  const width = 920, height = 230, left = 52, right = 16, top = 17, bottom = 34;
  const graphWidth = width - left - right, graphHeight = height - top - bottom;
  const values = days.map(day => Number(day[reportMetric]) || 0);
  const max = Math.max(...values, 1);
  const x = index => left + (days.length === 1 ? graphWidth / 2 : index * graphWidth / (days.length - 1));
  const y = value => top + graphHeight - value / max * graphHeight;
  const points = values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`).join(" ");
  const area = `M ${x(0)},${top + graphHeight} L ${values.map((value, index) => `${x(index)},${y(value)}`).join(" L ")} L ${x(days.length - 1)},${top + graphHeight} Z`;
  const ticks = [0, .5, 1].map(fraction => {
    const lineY = top + graphHeight * (1 - fraction);
    return `<line class="report-grid-line" x1="${left}" y1="${lineY}" x2="${width - right}" y2="${lineY}"/><text class="report-axis-label" x="${left - 9}" y="${lineY + 4}" text-anchor="end">${reportNumber(Math.round(max * fraction))}</text>`;
  }).join("");
  const labels = [...new Set([0, Math.floor((days.length - 1) / 2), days.length - 1])]
    .map(index => `<text class="report-axis-label" x="${x(index)}" y="${height - 7}" text-anchor="middle">${reportEscape(reportDayLabel(days[index].date))}</text>`).join("");
  const pointsHtml = days.map((day, index) => {
    const center = x(index), hitWidth = Math.max(8, graphWidth / days.length);
    return `<g><rect class="report-trend-hit" x="${center - hitWidth / 2}" y="${top}" width="${hitWidth}" height="${graphHeight}" tabindex="0" role="button" aria-label="${reportEscape(`${reportDayLabel(day.date)}: ${reportNumber(day[reportMetric])} ${reportMetric}`)}" data-report-day="${day.date}"><title>${reportEscape(`${reportDayLabel(day.date)} · ${reportNumber(day[reportMetric])} ${reportMetric}`)}</title></rect><circle class="report-trend-point" cx="${center}" cy="${y(values[index])}" r="${day.date === reportDay ? 5 : 3}"/></g>`;
  }).join("");
  target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="group" aria-label="Daily ${reportMetric} trend from ${reportRange.from} to ${reportRange.to}">${ticks}<path class="report-trend-area" d="${area}"/><polyline class="report-trend-line" points="${points}"/>${pointsHtml}${labels}</svg>`;
}

function reportHours() {
  const target = reportElement("report-hours");
  const hours = reportRange?.hours || [];
  if (!hours.length) { target.innerHTML = reportEmpty("No hourly data."); return; }
  const width = 550, height = 220, left = 35, right = 12, top = 17, bottom = 30;
  const graphWidth = width - left - right, graphHeight = height - top - bottom;
  const max = Math.max(...hours.map(hour => hour.points), 1);
  const step = graphWidth / 24;
  const bars = hours.map((hour, index) => {
    const barHeight = hour.points / max * graphHeight;
    const label = `${String(index).padStart(2, "0")}:00 · ${reportNumber(hour.points)} points · ${reportNumber(hour.events)} events`;
    return `<rect class="report-hour-bar" x="${left + index * step + 2}" y="${top + graphHeight - barHeight}" width="${Math.max(3, step - 4)}" height="${Math.max(barHeight, .6)}"><title>${reportEscape(label)}</title></rect>`;
  }).join("");
  const labels = [0, 6, 12, 18, 23].map(hour => `<text class="report-axis-label" x="${left + (hour + .5) * step}" y="${height - 7}" text-anchor="middle">${String(hour).padStart(2, "0")}:00</text>`).join("");
  target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Points by local hour"><line class="report-grid-line" x1="${left}" y1="${top + graphHeight}" x2="${width - right}" y2="${top + graphHeight}"/><text class="report-axis-label" x="${left - 7}" y="${top + 5}" text-anchor="end">${reportNumber(max)}</text>${bars}${labels}</svg>`;
}

function reportGiftMix() {
  const target = reportElement("report-gift-mix");
  const top = reportRange?.giftTypes.slice(0, 5) || [];
  const total = reportRange?.points || 0;
  if (!top.length || total <= 0) { target.innerHTML = reportEmpty("No gifts in this range."); return; }
  const items = [...top];
  const other = Math.max(0, total - top.reduce((sum, gift) => sum + gift.points, 0));
  if (other) items.push({ name: "Other gifts", points: other });
  const circumference = 2 * Math.PI * 65;
  let offset = 0;
  const rings = items.map((item, index) => {
    const length = item.points / total * circumference;
    const ring = `<circle cx="90" cy="90" r="65" fill="none" stroke="${reportColors[index]}" stroke-width="22" stroke-dasharray="${length} ${circumference - length}" stroke-dashoffset="${-offset}" transform="rotate(-90 90 90)"><title>${reportEscape(`${item.name}: ${reportNumber(item.points)} points`)}</title></circle>`;
    offset += length;
    return ring;
  }).join("");
  const legend = items.map((item, index) => `<div class="report-legend-row"><span class="report-legend-dot" data-legend-color="${index}"></span><span class="report-legend-name" title="${reportEscape(item.name)}">${reportEscape(item.name)}</span><b>${reportNumber(item.points)}</b></div>`).join("");
  target.innerHTML = `<div class="report-donut"><svg viewBox="0 0 180 180" role="img" aria-label="Gift points by type">${rings}<text class="report-donut-center" x="90" y="88">${reportNumber(total)}</text><text class="report-donut-label" x="90" y="106">points</text></svg></div><div class="report-gift-legend">${legend}</div>`;
  for (const dot of target.querySelectorAll("[data-legend-color]")) dot.style.backgroundColor = reportColors[Number(dot.dataset.legendColor)];
}

function renderReportRange() {
  const data = reportRange;
  const average = data.showCount ? Math.round(data.points / data.showCount) : 0;
  const unassignedPercent = data.events ? Math.round(data.unassignedEvents / data.events * 100) : 0;
  reportElement("report-timezone").textContent = `Calendar days in ${data.timeZone} · completed gifts only · ${reportNumber(data.events)} gift events`;
  reportElement("report-metrics").innerHTML = [
    reportMetricCard("Points", data.points, `${reportNumber(average)} per show`),
    reportMetricCard("Coins recorded", data.coins, data.unknownValueEvents
      ? `${reportNumber(data.unknownValueEvents)} events without value` : "From gift metadata"),
    reportMetricCard("Gifts", data.gifts, `${reportNumber(data.events)} events`),
    reportMetricCard("Shows", data.showCount, `${reportNumber(data.days.length)} days selected`),
    reportMetricCard("Unique gifters", data.uniqueGifters, "Across all shows"),
    reportMetricCard("Unassigned", data.unassignedEvents, `${unassignedPercent}% of events`)
  ].join("");
  reportTrend();
  reportHours();
  reportRankings(data.guests, "report-guests");
  reportRankings(data.gifters, "report-gifters");
  reportGiftMix();
  reportElement("report-shows").innerHTML = data.shows.map(show => `
    <button type="button" class="report-row" data-report-show="${reportEscape(show.id)}"><span>${reportEscape(show.title)}<small>${new Date(show.createdAt).toLocaleString()} · ${reportNumber(show.events)} events · ${reportNumber(show.unassignedEvents)} unassigned</small></span><b>${reportNumber(show.points)} pts</b></button>`).join("") || reportEmpty("No shows with completed gifts in this range.");
}

async function refreshReportDay(day) {
  const request = ++dayRequest;
  reportDay = day;
  reportElement("report-day-title").textContent = reportDayLabel(day);
  if (reportRange) reportTrend();
  try {
    const daily = await window.scorekeeper.getDailyReport(day);
    if (request !== dayRequest || reportPage.hidden) return;
    reportElement("daily-metrics").innerHTML = [
      reportMetricCard("Points", daily.points), reportMetricCard("Coins", daily.coins),
      reportMetricCard("Gifts", daily.gifts), reportMetricCard("Gifters", daily.uniqueGifters),
      reportMetricCard("Events", daily.events), reportMetricCard("Unassigned", daily.unassignedEvents)
    ].join("");
    reportElement("report-quality").textContent = daily.unknownValueEvents
      ? `${reportNumber(daily.unknownValueEvents)} ${daily.unknownValueEvents === 1 ? "event" : "events"} had no recorded coin value; points use gift quantity.`
      : "Points and recorded coins are shown separately.";
    reportElement("daily-shows").innerHTML = daily.shows.map(show => `<button type="button" class="report-row" data-report-show="${reportEscape(show.id)}"><span>${reportEscape(show.title)}</span><b>${reportNumber(show.points)}</b></button>`).join("") || reportEmpty("No gifts recorded.");
    reportElement("daily-guests").innerHTML = daily.guests.slice(0, 8).map(guest => `<div class="report-row"><span>${reportEscape(guest.name)}<small>${reportEscape(guest.showTitle)}</small></span><b>${reportNumber(guest.points)}</b></div>`).join("") || reportEmpty("No guest scores.");
    reportElement("daily-gifts").innerHTML = daily.giftTypes.slice(0, 8).map(gift => `<div class="report-row"><span>${reportEscape(gift.name)}</span><b>${reportNumber(gift.gifts)}</b></div>`).join("") || reportEmpty("No gifts recorded.");
  } catch (error) { if (request === dayRequest) reportFailure(error); }
}

async function refreshReportRange() {
  const request = ++rangeRequest;
  const from = reportElement("report-from").value;
  const to = reportElement("report-to").value;
  clearReportFailure();
  try {
    const result = await window.scorekeeper.getReportRange(from, to);
    if (request !== rangeRequest || reportPage.hidden) return;
    reportRange = result;
    if (!reportDay || reportDay < from || reportDay > to) reportDay = [...result.days].reverse().find(day => day.events)?.date || to;
    renderReportRange();
    await refreshReportDay(reportDay);
  } catch (error) { if (request === rangeRequest) reportFailure(error); }
}

function setReportPreset(days) {
  const end = new Date();
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - days + 1);
  reportElement("report-from").value = reportLocalDay(start);
  reportElement("report-to").value = reportLocalDay(end);
  for (const button of reportElement("reports-page").querySelectorAll("[data-report-days]")) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.reportDays) === days));
  }
  reportDay = null;
  void refreshReportRange();
}

async function openReportShow(showId) {
  try {
    const show = await window.scorekeeper.getShowReport(showId);
    if (reportPage.hidden) return;
    if (show.firstGiftAt) {
      const firstDay = reportLocalDay(new Date(show.firstGiftAt));
      if (reportRange && firstDay >= reportRange.from && firstDay <= reportRange.to && firstDay !== reportDay) {
        void refreshReportDay(firstDay);
      }
    }
    reportShowId = show.id;
    reportElement("show-report-section").hidden = false;
    reportElement("show-report-title").textContent = show.title;
    const first = show.firstGiftAt ? new Date(show.firstGiftAt).toLocaleString() : "No gifts yet";
    const last = show.lastGiftAt ? ` – ${new Date(show.lastGiftAt).toLocaleString()}` : "";
    reportElement("show-report-meta").textContent = `${first}${last} · ${reportNumber(show.eventCount)} completed events · ${show.segments.length} ${show.segments.length === 1 ? "segment" : "segments"}`;
    reportElement("show-report-stats").innerHTML = [
      reportMetricCard("Points", show.scores.reduce((sum, score) => sum + score.points, 0)),
      reportMetricCard("Coins", show.scores.reduce((sum, score) => sum + score.coins, 0)),
      reportMetricCard("Gifts", show.scores.reduce((sum, score) => sum + score.gifts, 0)),
      reportMetricCard("Events", show.eventCount),
      reportMetricCard("Unassigned", show.scores.find(score => score.participant.id === null)?.events || 0)
    ].join("");
    reportElement("show-report-scores").innerHTML = show.scores.map(score => `<div class="report-row"><span>${reportEscape(score.participant.name)}<small>${reportNumber(score.gifts)} gifts · ${reportNumber(score.coins)} coins recorded</small></span><b>${reportNumber(score.points)} pts</b></div>`).join("") || reportEmpty("No scores yet.");
    reportElement("show-report-gifts").innerHTML = show.topGifts.map(gift => `<div class="report-row"><span>${reportEscape(gift.name)}<small>${reportNumber(gift.gifts)} ${gift.gifts === 1 ? "gift" : "gifts"}</small></span><b>${reportNumber(gift.coins)} coins</b></div>`).join("") || reportEmpty("No gifts yet.");
    reportElement("show-report-section").scrollIntoView({ block: "nearest" });
  } catch (error) { reportFailure(error); }
}

reportElement("open-reports").addEventListener("click", () => {
  reportElement("live-page").hidden = true;
  reportPage.hidden = false;
  reportShowId = null;
  reportElement("show-report-section").hidden = true;
  if (reportRange) void refreshReportRange();
  else setReportPreset(30);
});
reportElement("reports-close").addEventListener("click", () => {
  reportPage.hidden = true;
  reportElement("live-page").hidden = false;
  reportElement("tools-menu-button").focus();
});
reportElement("reports-page").addEventListener("click", event => {
  const preset = event.target.closest("[data-report-days]");
  if (preset) { setReportPreset(Number(preset.dataset.reportDays)); return; }
  const metric = event.target.closest("[data-trend-metric]");
  if (metric) {
    reportMetric = metric.dataset.trendMetric;
    for (const button of reportElement("report-trend-metrics").querySelectorAll("button")) button.setAttribute("aria-pressed", String(button === metric));
    reportTrend();
    return;
  }
  const day = event.target.closest("[data-report-day]");
  if (day) { void refreshReportDay(day.dataset.reportDay); return; }
  const show = event.target.closest("[data-report-show]");
  if (show) void openReportShow(show.dataset.reportShow);
});
reportElement("report-trend").addEventListener("keydown", event => {
  if ((event.key === "Enter" || event.key === " ") && event.target.dataset.reportDay) {
    event.preventDefault();
    void refreshReportDay(event.target.dataset.reportDay);
  }
});
reportElement("report-apply").addEventListener("click", () => {
  for (const button of reportPage.querySelectorAll("[data-report-days]")) button.setAttribute("aria-pressed", "false");
  reportDay = null;
  void refreshReportRange();
});
reportElement("report-day-export").addEventListener("click", async () => {
  if (!reportDay) return;
  try {
    const file = await window.scorekeeper.exportDailyReport(reportDay);
    if (file) reportElement("report-timezone").textContent = `Exported daily report to ${file}`;
  } catch (error) { reportFailure(error); }
});
reportElement("show-report-export").addEventListener("click", async () => {
  if (!reportShowId) return;
  try {
    const file = await window.scorekeeper.exportShowReport(reportShowId);
    if (file) reportElement("show-report-meta").textContent += ` · Exported to ${file}`;
  } catch (error) { reportFailure(error); }
});

window.reportView = {
  scheduleRefresh() {
    if (reportPage.hidden) return;
    clearTimeout(reportRefreshTimer);
    reportRefreshTimer = setTimeout(() => void refreshReportRange(), 700);
  }
};
