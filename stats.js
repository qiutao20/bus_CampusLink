const ANALYTICS_ENDPOINT = window.CAMPUS_LINK_ANALYTICS_ENDPOINT || "./api/analytics";
const TOKEN_STORAGE_KEY = "campus-link-analytics-token";

const elements = {
  daysSelect: document.getElementById("daysSelect"),
  tokenInput: document.getElementById("tokenInput"),
  refreshStats: document.getElementById("refreshStats"),
  statusText: document.getElementById("statusText"),
  summaryGrid: document.getElementById("summaryGrid"),
  originBars: document.getElementById("originBars"),
  lineBars: document.getElementById("lineBars"),
  hourBars: document.getElementById("hourBars"),
  dayBars: document.getElementById("dayBars"),
  departureTable: document.getElementById("departureTable"),
  recentTable: document.getElementById("recentTable"),
};

const numberFormat = new Intl.NumberFormat("zh-CN");

elements.tokenInput.value = window.localStorage.getItem(TOKEN_STORAGE_KEY) || "";
elements.refreshStats.addEventListener("click", loadStats);
elements.daysSelect.addEventListener("change", loadStats);
elements.tokenInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    loadStats();
  }
});

loadStats();

async function loadStats() {
  setLoading(true);
  setStatus("正在加载统计...");

  try {
    const data = await fetchStats();
    const token = elements.tokenInput.value.trim();
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    }

    renderStats(data);
    setStatus(`已更新：${formatDateTime(data.generatedAt)}，范围：最近 ${data.periodDays} 天。`);
  } catch (error) {
    renderEmptyState();
    setStatus(error.message || "统计加载失败。");
  } finally {
    setLoading(false);
  }
}

async function fetchStats() {
  const url = new URL(ANALYTICS_ENDPOINT, window.location.href);
  url.searchParams.set("summary", "demands");
  url.searchParams.set("days", elements.daysSelect.value);

  const headers = {};
  const token = elements.tokenInput.value.trim();
  if (token) {
    headers["X-Analytics-Token"] = token;
  }

  const response = await fetch(url, {
    headers,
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

function renderStats(data) {
  renderMetrics(data);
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

function renderMetrics(data) {
  clear(elements.summaryGrid);
  [
    ["总访问", data.totals.visits, "上线以来打开页面次数"],
    ["总需求", data.totals.demands, "上线以来点击查询次数"],
    ["周期访问", data.period.visits, `最近 ${data.periodDays} 天`],
    ["周期需求", data.period.demands, `最近 ${data.periodDays} 天`],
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
  renderTable(elements.departureTable, [{ header: "状态", value: () => "暂无数据" }], []);
  renderTable(elements.recentTable, [{ header: "状态", value: () => "暂无数据" }], []);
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

function setStatus(message) {
  elements.statusText.textContent = message;
}

function clear(element) {
  while (element.firstChild) {
    element.firstChild.remove();
  }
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
