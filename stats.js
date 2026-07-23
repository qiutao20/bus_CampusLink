const ANALYTICS_ENDPOINT = window.CAMPUS_LINK_ANALYTICS_ENDPOINT || "./api/analytics";
const TOKEN_STORAGE_KEY = "campus-link-analytics-token";

const elements = {
  daysSelect: document.getElementById("daysSelect"),
  customStartField: document.getElementById("customStartField"),
  customEndField: document.getElementById("customEndField"),
  statsStartDate: document.getElementById("statsStartDate"),
  statsEndDate: document.getElementById("statsEndDate"),
  tokenInput: document.getElementById("tokenInput"),
  refreshStats: document.getElementById("refreshStats"),
  statusText: document.getElementById("statusText"),
  manageTarget: document.getElementById("manageTarget"),
  retentionDays: document.getElementById("retentionDays"),
  pruneData: document.getElementById("pruneData"),
  clearData: document.getElementById("clearData"),
  managementStatus: document.getElementById("managementStatus"),
  exportStartDate: document.getElementById("exportStartDate"),
  exportEndDate: document.getElementById("exportEndDate"),
  downloadExport: document.getElementById("downloadExport"),
  exportStatus: document.getElementById("exportStatus"),
  summaryGrid: document.getElementById("summaryGrid"),
  rideChoiceGrid: document.getElementById("rideChoiceGrid"),
  rideChoiceBars: document.getElementById("rideChoiceBars"),
  recentRideChoiceTable: document.getElementById("recentRideChoiceTable"),
  trafficChart: document.getElementById("trafficChart"),
  userChart: document.getElementById("userChart"),
  userPoolGrid: document.getElementById("userPoolGrid"),
  userPoolTable: document.getElementById("userPoolTable"),
  userSortField: document.getElementById("userSortField"),
  userSortDirection: document.getElementById("userSortDirection"),
  originBars: document.getElementById("originBars"),
  lineBars: document.getElementById("lineBars"),
  hourBars: document.getElementById("hourBars"),
  dayBars: document.getElementById("dayBars"),
  departureTable: document.getElementById("departureTable"),
  recentTable: document.getElementById("recentTable"),
};

const numberFormat = new Intl.NumberFormat("zh-CN");

initializeExportDates();
initializeStatsDates();
elements.tokenInput.value = window.localStorage.getItem(TOKEN_STORAGE_KEY) || "";
elements.refreshStats.addEventListener("click", loadStats);
elements.daysSelect.addEventListener("change", handleRangeTypeChange);
elements.statsStartDate.addEventListener("change", loadStats);
elements.statsEndDate.addEventListener("change", loadStats);
elements.pruneData.addEventListener("click", handlePruneData);
elements.clearData.addEventListener("click", handleClearData);
elements.downloadExport.addEventListener("click", handleDownloadExport);
elements.userSortField.addEventListener("change", loadStats);
elements.userSortDirection.addEventListener("change", loadStats);
elements.tokenInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    loadStats();
  }
});

loadStats();

function initializeExportDates() {
  const today = new Date();
  const startDate = addDays(today, -29);
  elements.exportStartDate.value = formatDateInput(startDate);
  elements.exportEndDate.value = formatDateInput(today);
}

function initializeStatsDates() {
  const today = new Date();
  elements.statsStartDate.value = formatDateInput(addDays(today, -29));
  elements.statsEndDate.value = formatDateInput(today);
}

function handleRangeTypeChange() {
  const isCustom = elements.daysSelect.value === "custom";
  elements.customStartField.hidden = !isCustom;
  elements.customEndField.hidden = !isCustom;
  loadStats();
}

async function loadStats() {
  const range = getStatsRange();
  if (!range) {
    renderEmptyState();
    setStatus("请选择有效的开始和结束日期（最多 366 天）。");
    return;
  }
  setLoading(true);
  setStatus("正在加载统计...");

  try {
    const data = await fetchStats(range);
    const token = elements.tokenInput.value.trim();
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    }

    renderStats(data);
    setStatus(`已更新：${formatDateTime(data.generatedAt)}，范围：${data.range.startDate} 至 ${data.range.endDate}。`);
  } catch (error) {
    renderEmptyState();
    setStatus(error.message || "统计加载失败。");
  } finally {
    setLoading(false);
  }
}

async function fetchStats(range) {
  const url = new URL(ANALYTICS_ENDPOINT, window.location.href);
  url.searchParams.set("summary", "demands");
  url.searchParams.set("days", range.days);
  url.searchParams.set("start", range.startDate);
  url.searchParams.set("end", range.endDate);
  url.searchParams.set("startAt", range.startAt);
  url.searchParams.set("endAt", range.endAt);
  url.searchParams.set("userSort", elements.userSortField.value);
  url.searchParams.set("userOrder", elements.userSortDirection.value);
  url.searchParams.set("localDay", formatDateInput(new Date()));

  const response = await fetch(url, {
    headers: getAdminHeaders(),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));

  if (response.status === 401) {
    throw new Error("需要填写正确的后台 Token。");
  }
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `统计接口返回 ${response.status}`);
  }

  return data;
}

async function handleClearData() {
  const target = elements.manageTarget.value;
  const targetLabel = getTargetLabel(target);
  const confirmation = window.prompt(`输入“清空统计”确认清空${targetLabel}。`);

  if (confirmation !== "清空统计") {
    setManagementStatus("已取消清空操作。");
    return;
  }

  await runManagementAction({
    action: "clear",
    target,
    confirmation,
  });
}

async function handlePruneData() {
  const target = elements.manageTarget.value;
  const targetLabel = getTargetLabel(target);
  const retentionDays = Number.parseInt(elements.retentionDays.value, 10);

  if (!Number.isFinite(retentionDays) || retentionDays < 1) {
    setManagementStatus("保留天数需要大于等于 1。");
    return;
  }

  const confirmation = window.prompt(`输入“删除旧数据”确认${targetLabel}只保留最近 ${retentionDays} 天。`);
  if (confirmation !== "删除旧数据") {
    setManagementStatus("已取消删除旧数据操作。");
    return;
  }

  await runManagementAction({
    action: "prune",
    target,
    retentionDays,
    confirmation,
  });
}

async function runManagementAction(payload) {
  const token = elements.tokenInput.value.trim();
  if (!token) {
    setManagementStatus("需要先填写后台 Token。");
    return;
  }

  setManagementLoading(true);
  setManagementStatus("正在处理数据...");

  try {
    const data = await deleteAnalyticsData(payload);
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    setManagementStatus(formatManagementResult(data));
    await loadStats();
  } catch (error) {
    setManagementStatus(error.message || "数据管理操作失败。");
  } finally {
    setManagementLoading(false);
  }
}

async function deleteAnalyticsData(payload) {
  const response = await fetch(new URL(ANALYTICS_ENDPOINT, window.location.href), {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json",
      ...getAdminHeaders(),
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));

  if (response.status === 401) {
    throw new Error("需要填写正确的后台 Token。");
  }
  if (response.status === 403) {
    throw new Error("需要先在 Cloudflare Pages 设置 ANALYTICS_ADMIN_TOKEN。");
  }
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `数据管理接口返回 ${response.status}`);
  }

  return data;
}

async function handleDownloadExport() {
  const token = elements.tokenInput.value.trim();
  if (!token) {
    setExportStatus("需要先填写后台 Token。");
    return;
  }

  const range = getExportRange();
  if (!range) {
    setExportStatus("请选择有效的开始和结束日期。");
    return;
  }

  setExportLoading(true);
  setExportStatus("正在准备 Excel...");

  try {
    const data = await fetchExportData(range);
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    const workbook = buildAnalyticsWorkbook(data);
    const filename = `campuslink-analytics-${range.startDate}-to-${range.endDate}.xlsx`;
    downloadBlob(workbook, filename);
    const truncatedText = data.truncated ? "，部分工作表达到导出上限" : "";
    setExportStatus(`已导出：访问 ${formatNumber(data.counts?.visits)} 条、需求 ${formatNumber(data.counts?.demands)} 条、乘车意向 ${formatNumber(data.counts?.rideChoices)} 条、用户 ${formatNumber(data.counts?.users)} 个${truncatedText}。`);
  } catch (error) {
    setExportStatus(error.message || "导出失败。");
  } finally {
    setExportLoading(false);
  }
}

async function fetchExportData(range) {
  const url = new URL(ANALYTICS_ENDPOINT, window.location.href);
  url.searchParams.set("export", "analytics");
  url.searchParams.set("start", range.startDate);
  url.searchParams.set("end", range.endDate);
  url.searchParams.set("startAt", range.startAt);
  url.searchParams.set("endAt", range.endAt);

  const response = await fetch(url, {
    headers: getAdminHeaders(),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));

  if (response.status === 401) {
    throw new Error("需要填写正确的后台 Token。");
  }
  if (response.status === 403) {
    throw new Error("需要先在 Cloudflare Pages 设置 ANALYTICS_ADMIN_TOKEN。");
  }
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `导出接口返回 ${response.status}`);
  }

  return data;
}

function renderStats(data) {
  renderMetrics(data);
  renderRideChoiceStats(data);
  renderLineChart(elements.trafficChart, data.trends || [], [
    { key: "visits", label: "访问量", color: "#177f68" },
    { key: "demands", label: "查询量", color: "#df8b32" },
  ]);
  renderLineChart(elements.userChart, data.trends || [], [
    { key: "users", label: "活跃用户", color: "#7357b7" },
  ]);
  renderUserPool(data.users || {});
  renderBars(elements.originBars, data.origins, (row) => row.label);
  renderBars(elements.lineBars, data.lines, (row) => row.label);
  renderBars(elements.hourBars, data.queryHours, (row) => `${row.hour}:00`);
  renderBars(elements.dayBars, [...data.queryDays].reverse(), (row) => row.day);

  renderTable(elements.departureTable, [
    { header: "上车点", value: (row) => row.origin_label },
    { header: "线路", value: (row) => row.matched_line },
    { header: "发车", value: (row) => row.matched_departure },
    { header: "需求", value: (row) => formatNumber(row.count), align: "right" },
  ], data.departures);

  renderTable(elements.recentTable, [
    { header: "查询时间", value: (row) => formatLocalDateTime(row.query_date_time_local) },
    { header: "路线", value: (row) => `${row.origin_label || "未知"} -> ${row.destination_label || "未知"}` },
    { header: "匹配班次", value: (row) => formatMatchedTrip(row) },
    { header: "记录时间", value: (row) => formatDateTime(row.created_at) },
  ], data.recentDemands);
}

function renderRideChoiceStats(data) {
  const choices = data.rideChoices || {};
  clear(elements.rideChoiceGrid);
  [
    ["全部选择", data.totals?.rideChoices, "内测开始以来"],
    ["周期选择", choices.period, "所选时间范围"],
    ["选择用户", choices.users, "周期内匿名去重"],
  ].forEach(([label, value, hint]) => {
    const item = document.createElement("div");
    item.className = "stats-user-item";
    const labelElement = document.createElement("span");
    labelElement.textContent = label;
    const valueElement = document.createElement("strong");
    valueElement.textContent = formatNumber(value);
    const hintElement = document.createElement("small");
    hintElement.textContent = hint;
    item.append(labelElement, valueElement, hintElement);
    elements.rideChoiceGrid.append(item);
  });

  renderBars(elements.rideChoiceBars, choices.departures || [], (row) => (
    `${row.origin_label || "未知"} · ${row.selected_line || "未知线路"} · ${row.selected_departure || "--:--"}`
  ));

  renderTable(elements.recentRideChoiceTable, [
    { header: "选择时间", value: (row) => formatDateTime(row.updated_at) },
    { header: "路线", value: (row) => `${row.origin_label || "未知"} -> ${row.destination_label || "未知"}` },
    { header: "准备乘坐", value: (row) => `${row.selected_line || "未知线路"} · ${formatLocalDateTime(row.selected_boarding_at_local)}` },
    { header: "预计等待", value: (row) => `${formatNumber(row.selected_wait_minutes)} 分钟`, align: "right" },
  ], choices.recent || []);
}

function renderUserPool(users) {
  clear(elements.userPoolGrid);
  [
    ["总用户", users.total, "曾打开或查询过"],
    ["今日新增", users.todayNew, users.localDay || "今天"],
    ["周期活跃", users.activeInPeriod, "所选时间范围"],
    ["今日活跃", users.todayActive, users.localDay || "今天"],
  ].forEach(([label, value, hint]) => {
    const item = document.createElement("div");
    item.className = "stats-user-item";

    const labelElement = document.createElement("span");
    labelElement.textContent = label;

    const valueElement = document.createElement("strong");
    valueElement.textContent = formatNumber(value);

    const hintElement = document.createElement("small");
    hintElement.textContent = hint;

    item.append(labelElement, valueElement, hintElement);
    elements.userPoolGrid.append(item);
  });

  renderTable(elements.userPoolTable, [
    { header: "用户 ID", value: (row) => row.user_id },
    { header: "首次使用", value: (row) => formatUserDateTime(row.first_seen_local_date_time || row.first_seen_at) },
    { header: "最后使用", value: (row) => formatUserDateTime(row.last_seen_local_date_time || row.last_seen_at) },
    { header: "设备", value: (row) => row.last_device_type },
    { header: "浏览器", value: (row) => row.last_browser_type },
    { header: "系统", value: (row) => row.last_os_type },
    { header: "访问方式", value: (row) => row.last_access_mode },
    { header: "访问", value: (row) => formatNumber(row.visit_count), align: "right" },
    { header: "查询", value: (row) => formatNumber(row.demand_count), align: "right" },
  ], users.recentUsers || []);
}

function renderMetrics(data) {
  clear(elements.summaryGrid);
  [
    ["总访问", data.totals.visits, "上线以来打开页面次数"],
    ["总需求", data.totals.demands, "上线以来点击查询次数"],
    ["周期访问", data.period.visits, "所选时间范围"],
    ["周期需求", data.period.demands, "所选时间范围"],
    ["总乘车意向", data.totals.rideChoices, "内测主动选择"],
    ["周期乘车意向", data.period.rideChoices, "所选时间范围"],
  ].forEach(([label, value, hint]) => {
    const card = document.createElement("article");
    card.className = "stat-card";

    const labelElement = document.createElement("p");
    labelElement.className = "card-label";
    labelElement.textContent = label;

    const valueElement = document.createElement("strong");
    valueElement.textContent = formatNumber(value);

    const hintElement = document.createElement("span");
    hintElement.textContent = hint;

    card.append(labelElement, valueElement, hintElement);
    elements.summaryGrid.append(card);
  });
}

function renderBars(container, rows, labelForRow) {
  clear(container);
  if (!rows.length) {
    container.append(createEmptyText("暂无数据"));
    return;
  }

  const maxCount = Math.max(...rows.map((row) => Number(row.count || 0)), 1);
  rows.forEach((row) => {
    const item = document.createElement("div");
    item.className = "stats-bar-row";

    const meta = document.createElement("div");
    meta.className = "stats-bar-meta";

    const label = document.createElement("span");
    label.textContent = labelForRow(row);

    const count = document.createElement("strong");
    count.textContent = formatNumber(row.count);

    const track = document.createElement("div");
    track.className = "stats-bar-track";

    const fill = document.createElement("span");
    fill.style.width = `${Math.max(4, (Number(row.count || 0) / maxCount) * 100)}%`;

    meta.append(label, count);
    track.append(fill);
    item.append(meta, track);
    container.append(item);
  });
}

function renderLineChart(container, rows, series) {
  clear(container);
  if (!rows.length) {
    container.append(createEmptyText("暂无数据"));
    return;
  }

  const width = 720;
  const height = 280;
  const padding = { top: 20, right: 18, bottom: 42, left: 44 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const maxValue = Math.max(1, ...rows.flatMap((row) => series.map((item) => Number(row[item.key] || 0))));
  const yMax = getChartMaximum(maxValue);
  const svg = createSvgElement("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": `${series.map((item) => item.label).join("和")}随时间变化折线图`,
  });

  for (let tick = 0; tick <= 4; tick += 1) {
    const y = padding.top + (chartHeight * tick) / 4;
    const value = Math.round(yMax * (1 - tick / 4));
    svg.append(createSvgElement("line", { x1: padding.left, y1: y, x2: width - padding.right, y2: y, class: "chart-grid-line" }));
    const label = createSvgElement("text", { x: padding.left - 9, y: y + 4, class: "chart-axis-label", "text-anchor": "end" });
    label.textContent = formatNumber(value);
    svg.append(label);
  }

  const labelIndexes = getChartLabelIndexes(rows.length);
  labelIndexes.forEach((index) => {
    const x = getChartX(index, rows.length, padding.left, chartWidth);
    const label = createSvgElement("text", { x, y: height - 14, class: "chart-axis-label", "text-anchor": "middle" });
    label.textContent = formatChartDay(rows[index].day);
    svg.append(label);
  });

  series.forEach((item) => {
    const points = rows.map((row, index) => {
      const x = getChartX(index, rows.length, padding.left, chartWidth);
      const y = padding.top + chartHeight - (Number(row[item.key] || 0) / yMax) * chartHeight;
      return { x, y, value: Number(row[item.key] || 0), day: row.day };
    });
    svg.append(createSvgElement("polyline", {
      points: points.map((point) => `${point.x},${point.y}`).join(" "),
      fill: "none",
      stroke: item.color,
      class: "chart-series-line",
    }));
    points.forEach((point) => {
      const circle = createSvgElement("circle", { cx: point.x, cy: point.y, r: 3.5, fill: item.color, class: "chart-point" });
      const title = createSvgElement("title");
      title.textContent = `${point.day} ${item.label}：${formatNumber(point.value)}`;
      circle.append(title);
      svg.append(circle);
    });
  });

  container.append(svg);
}

function createSvgElement(name, attributes = {}) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
  return element;
}

function getChartX(index, length, left, chartWidth) {
  return length === 1 ? left + chartWidth / 2 : left + (index / (length - 1)) * chartWidth;
}

function getChartMaximum(value) {
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude) * magnitude;
}

function getChartLabelIndexes(length) {
  const count = Math.min(6, length);
  return [...new Set(Array.from({ length: count }, (_, index) => Math.round((index * (length - 1)) / Math.max(1, count - 1))))];
}

function formatChartDay(day) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day || "") ? day.slice(5).replace("-", "/") : day;
}

function renderTable(table, columns, rows) {
  clear(table);
  const thead = document.createElement("thead");
  const headerRow = document.createElement("tr");
  columns.forEach((column) => {
    const cell = document.createElement("th");
    cell.textContent = column.header;
    if (column.align === "right") {
      cell.className = "is-right";
    }
    headerRow.append(cell);
  });
  thead.append(headerRow);

  const tbody = document.createElement("tbody");
  if (!rows.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = columns.length;
    cell.textContent = "暂无数据";
    row.append(cell);
    tbody.append(row);
  } else {
    rows.forEach((record) => {
      const row = document.createElement("tr");
      columns.forEach((column) => {
        const cell = document.createElement("td");
        cell.textContent = column.value(record) || "--";
        if (column.align === "right") {
          cell.className = "is-right";
        }
        row.append(cell);
      });
      tbody.append(row);
    });
  }

  table.append(thead, tbody);
}

function renderEmptyState() {
  clear(elements.summaryGrid);
  [
    elements.originBars,
    elements.lineBars,
    elements.hourBars,
    elements.dayBars,
  ].forEach((element) => {
    clear(element);
    element.append(createEmptyText("暂无数据"));
  });
  [elements.trafficChart, elements.userChart].forEach((element) => {
    clear(element);
    element.append(createEmptyText("暂无数据"));
  });
  renderTable(elements.departureTable, [{ header: "状态", value: () => "暂无数据" }], []);
  renderTable(elements.recentTable, [{ header: "状态", value: () => "暂无数据" }], []);
  renderRideChoiceStats({
    totals: { rideChoices: 0 },
    rideChoices: { period: 0, users: 0, departures: [], recent: [] },
  });
  renderUserPool({
    total: 0,
    todayNew: 0,
    activeInPeriod: 0,
    todayActive: 0,
    recentUsers: [],
  });
}

function createEmptyText(text) {
  const element = document.createElement("p");
  element.className = "stats-empty";
  element.textContent = text;
  return element;
}

function setLoading(isLoading) {
  elements.refreshStats.disabled = isLoading;
  elements.refreshStats.textContent = isLoading ? "加载中" : "刷新";
}

function setManagementLoading(isLoading) {
  elements.pruneData.disabled = isLoading;
  elements.clearData.disabled = isLoading;
  elements.pruneData.textContent = isLoading ? "处理中" : "删除旧数据";
  elements.clearData.textContent = isLoading ? "处理中" : "清空所选数据";
}

function setExportLoading(isLoading) {
  elements.downloadExport.disabled = isLoading;
  elements.downloadExport.textContent = isLoading ? "导出中" : "下载 Excel";
}

function setStatus(message) {
  elements.statusText.textContent = message;
}

function setManagementStatus(message) {
  elements.managementStatus.textContent = message;
}

function setExportStatus(message) {
  elements.exportStatus.textContent = message;
}

function getAdminHeaders() {
  const headers = {};
  const token = elements.tokenInput.value.trim();
  if (token) {
    headers["X-Analytics-Token"] = token;
  }
  return headers;
}

function clear(element) {
  while (element.firstChild) {
    element.firstChild.remove();
  }
}

function getExportRange() {
  const startDate = elements.exportStartDate.value;
  const endDate = elements.exportEndDate.value;
  const start = parseDateInput(startDate);
  const end = parseDateInput(endDate);

  if (!start || !end || end < start) {
    return null;
  }

  const endExclusive = addDays(end, 1);
  return {
    startDate,
    endDate,
    startAt: start.toISOString(),
    endAt: endExclusive.toISOString(),
  };
}

function getStatsRange() {
  const today = new Date();
  const isCustom = elements.daysSelect.value === "custom";
  const endDate = isCustom ? elements.statsEndDate.value : formatDateInput(today);
  const days = isCustom ? null : Number.parseInt(elements.daysSelect.value, 10);
  const startDate = isCustom ? elements.statsStartDate.value : formatDateInput(addDays(today, 1 - days));
  const start = parseDateInput(startDate);
  const end = parseDateInput(endDate);

  if (!start || !end || end < start) {
    return null;
  }
  const periodDays = Math.round((end - start) / 86400000) + 1;
  if (periodDays > 366) {
    return null;
  }

  return {
    days: periodDays,
    startDate,
    endDate,
    startAt: start.toISOString(),
    endAt: addDays(end, 1).toISOString(),
  };
}

function parseDateInput(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) {
    return null;
  }

  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 0, 0, 0, 0);
}

function formatDateInput(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function buildAnalyticsWorkbook(data) {
  return createXlsxBlob([
    {
      name: "访问记录",
      rows: [
        ["ID", "用户ID", "记录时间", "本地时间", "本地日期", "时区", "设备类型", "浏览器类型", "操作系统类型", "访问方式", "路径"],
        ...(data.visits || []).map((row) => [
          row.id,
          row.user_id,
          row.created_at,
          row.local_date_time,
          row.local_day,
          row.timezone,
          row.device_type,
          row.browser_type,
          row.os_type,
          row.access_mode,
          row.path,
        ]),
      ],
    },
    {
      name: "查询需求",
      rows: [
        ["ID", "查询ID", "用户ID", "记录时间", "事件本地时间", "上车点", "目的地", "查询时间", "查询本地时间", "运行日", "匹配线路", "发车", "上车时间", "上车本地时间", "备注", "时区", "设备类型", "浏览器类型", "操作系统类型", "访问方式"],
        ...(data.demands || []).map((row) => [
          row.id,
          row.query_id,
          row.user_id,
          row.created_at,
          row.event_local_date_time,
          row.origin_label || row.origin_stop,
          row.destination_label || row.destination_stop,
          row.query_date_time,
          row.query_date_time_local,
          row.day_profile,
          row.matched_line,
          row.matched_departure,
          row.matched_boarding_at,
          row.matched_boarding_at_local,
          row.matched_note,
          row.timezone,
          row.device_type,
          row.browser_type,
          row.os_type,
          row.access_mode,
        ]),
      ],
    },
    {
      name: "乘车意向",
      rows: [
        ["ID", "查询ID", "用户ID", "首次选择时间", "最后修改时间", "事件本地时间", "上车点", "目的地", "查询时间", "查询本地时间", "选择线路", "选择发车", "选择上车时间", "选择上车本地时间", "预计等待分钟", "备注", "时区", "设备类型", "浏览器类型", "操作系统类型", "访问方式"],
        ...(data.rideChoices || []).map((row) => [
          row.id,
          row.query_id,
          row.user_id,
          row.created_at,
          row.updated_at,
          row.event_local_date_time,
          row.origin_label || row.origin_stop,
          row.destination_label || row.destination_stop,
          row.query_date_time,
          row.query_date_time_local,
          row.selected_line,
          row.selected_departure,
          row.selected_boarding_at,
          row.selected_boarding_at_local,
          row.selected_wait_minutes,
          row.selected_note,
          row.timezone,
          row.device_type,
          row.browser_type,
          row.os_type,
          row.access_mode,
        ]),
      ],
    },
    {
      name: "用户池",
      rows: [
        ["用户ID", "首次使用", "首次本地时间", "首次本地日期", "最后使用", "最后本地时间", "最后本地日期", "访问数", "查询数", "最近路径", "最近时区", "最近设备类型", "最近浏览器类型", "最近操作系统类型", "最近访问方式"],
        ...(data.users || []).map((row) => [
          row.user_id,
          row.first_seen_at,
          row.first_seen_local_date_time,
          row.first_seen_local_day,
          row.last_seen_at,
          row.last_seen_local_date_time,
          row.last_seen_local_day,
          row.visit_count,
          row.demand_count,
          row.last_path,
          row.last_timezone,
          row.last_device_type,
          row.last_browser_type,
          row.last_os_type,
          row.last_access_mode,
        ]),
      ],
    },
  ]);
}

function createXlsxBlob(sheets) {
  const files = [
    { name: "[Content_Types].xml", content: buildContentTypesXml(sheets) },
    { name: "_rels/.rels", content: buildRootRelsXml() },
    { name: "xl/workbook.xml", content: buildWorkbookXml(sheets) },
    { name: "xl/_rels/workbook.xml.rels", content: buildWorkbookRelsXml(sheets) },
    { name: "xl/styles.xml", content: buildStylesXml() },
    ...sheets.map((sheet, index) => ({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      content: buildWorksheetXml(sheet.rows),
    })),
  ];

  return createZipBlob(files, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}

function buildContentTypesXml(sheets) {
  const worksheetTypes = sheets.map((_, index) => (
    `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
  )).join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${worksheetTypes}
</Types>`;
}

function buildRootRelsXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
}

function buildWorkbookXml(sheets) {
  const sheetXml = sheets.map((sheet, index) => (
    `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`
  )).join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheetXml}</sheets>
</workbook>`;
}

function buildWorkbookRelsXml(sheets) {
  const sheetRels = sheets.map((_, index) => (
    `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`
  )).join("");
  const styleRelId = sheets.length + 1;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheetRels}
  <Relationship Id="rId${styleRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;
}

function buildStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
  <borders count="1"><border/></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function buildWorksheetXml(rows) {
  const sheetData = rows.map((row, rowIndex) => {
    const cells = row.map((value, columnIndex) => {
      const ref = `${getColumnName(columnIndex)}${rowIndex + 1}`;
      return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
    }).join("");
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetData}</sheetData>
</worksheet>`;
}

function getColumnName(index) {
  let name = "";
  let current = index + 1;
  while (current > 0) {
    const remainder = (current - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    current = Math.floor((current - 1) / 26);
  }
  return name;
}

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function createZipBlob(files, type) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  const now = getDosDateTime(new Date());
  let offset = 0;
  let centralSize = 0;

  files.forEach((file) => {
    const nameBytes = encoder.encode(file.name);
    const contentBytes = encoder.encode(file.content);
    const crc = crc32(contentBytes);
    const localHeader = createLocalFileHeader(nameBytes, contentBytes, crc, now);
    const centralHeader = createCentralDirectoryHeader(nameBytes, contentBytes, crc, now, offset);

    localParts.push(localHeader, nameBytes, contentBytes);
    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.byteLength + nameBytes.byteLength + contentBytes.byteLength;
    centralSize += centralHeader.byteLength + nameBytes.byteLength;
  });

  const centralOffset = offset;
  const endRecord = createEndOfCentralDirectory(files.length, centralSize, centralOffset);
  return new Blob([...localParts, ...centralParts, endRecord], { type });
}

function createLocalFileHeader(nameBytes, contentBytes, crc, now) {
  const header = new Uint8Array(30);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true);
  view.setUint16(8, 0, true);
  view.setUint16(10, now.time, true);
  view.setUint16(12, now.date, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, contentBytes.byteLength, true);
  view.setUint32(22, contentBytes.byteLength, true);
  view.setUint16(26, nameBytes.byteLength, true);
  view.setUint16(28, 0, true);
  return header;
}

function createCentralDirectoryHeader(nameBytes, contentBytes, crc, now, offset) {
  const header = new Uint8Array(46);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, 0x0800, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, now.time, true);
  view.setUint16(14, now.date, true);
  view.setUint32(16, crc, true);
  view.setUint32(20, contentBytes.byteLength, true);
  view.setUint32(24, contentBytes.byteLength, true);
  view.setUint16(28, nameBytes.byteLength, true);
  view.setUint16(30, 0, true);
  view.setUint16(32, 0, true);
  view.setUint16(34, 0, true);
  view.setUint16(36, 0, true);
  view.setUint32(38, 0, true);
  view.setUint32(42, offset, true);
  return header;
}

function createEndOfCentralDirectory(fileCount, centralSize, centralOffset) {
  const header = new Uint8Array(22);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(4, 0, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, fileCount, true);
  view.setUint16(10, fileCount, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, centralOffset, true);
  view.setUint16(20, 0, true);
  return header;
}

function getDosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createCrc32Table() {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
}

const CRC32_TABLE = createCrc32Table();

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function formatNumber(value) {
  return numberFormat.format(Number(value || 0));
}

function formatLocalDateTime(value) {
  if (!value) {
    return "";
  }
  return value.replace("T", " ");
}

function formatMatchedTrip(row) {
  const line = row.matched_line || "未匹配";
  const departure = row.matched_departure || "--:--";
  return `${line} ${departure}`;
}

function formatDateTime(value) {
  if (!value) {
    return "--";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return formatLocalDateTime(value);
  }

  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatUserDateTime(value) {
  if (!value) {
    return "--";
  }
  if (String(value).endsWith("Z")) {
    return formatDateTime(value);
  }
  return formatLocalDateTime(value);
}

function formatManagementResult(data) {
  const deletedVisits = data.deleted?.visits || 0;
  const deletedDemands = data.deleted?.demands || 0;
  const deletedRideChoices = data.deleted?.rideChoices || 0;
  const totalVisits = data.totals?.visits || 0;
  const totalDemands = data.totals?.demands || 0;
  const totalRideChoices = data.totals?.rideChoices || 0;
  const cutoffText = data.cutoff ? `，删除 ${formatDateTime(data.cutoff)} 之前的数据` : "";

  return `已完成：删除访问 ${formatNumber(deletedVisits)} 条、需求 ${formatNumber(deletedDemands)} 条、乘车意向 ${formatNumber(deletedRideChoices)} 条${cutoffText}。当前剩余访问 ${formatNumber(totalVisits)} 条、需求 ${formatNumber(totalDemands)} 条、乘车意向 ${formatNumber(totalRideChoices)} 条。`;
}

function getTargetLabel(target) {
  if (target === "visits") {
    return "访问数据";
  }
  if (target === "demands") {
    return "需求数据";
  }
  if (target === "ride_choices") {
    return "乘车意向数据";
  }
  return "访问、需求和乘车意向数据";
}
