const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Analytics-Token",
};

const CLEAR_CONFIRMATION = "清空统计";
const PRUNE_CONFIRMATION = "删除旧数据";

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: JSON_HEADERS });
  }

  if (!env.CAMPUSLINK_DB) {
    return json({ ok: false, error: "CAMPUSLINK_DB is not configured" }, 503);
  }

  await ensureSchema(env.CAMPUSLINK_DB);

  const url = new URL(request.url);

  if (request.method === "GET") {
    if (url.searchParams.get("summary") === "demands") {
      if (!isAuthorized(request, env)) {
        return json({ ok: false, error: "Unauthorized analytics summary request" }, 401);
      }

      return json({ ok: true, ...(await loadDemandSummary(env.CAMPUSLINK_DB, url)) });
    }

    return json({ ok: true, ...(await loadSummary(env.CAMPUSLINK_DB)) });
  }

  if (request.method === "DELETE") {
    return handleDataManagement(request, env.CAMPUSLINK_DB, env);
  }

  if (request.method !== "POST") {
    return json({ ok: false, error: "Method not allowed" }, 405);
  }

  const body = await readJsonBody(request);
  if (!body || !["visit", "demand"].includes(body.type)) {
    return json({ ok: false, error: "Invalid analytics event" }, 400);
  }

  if (body.type === "visit") {
    await recordVisit(env.CAMPUSLINK_DB, body.payload || {});
  } else {
    await recordDemand(env.CAMPUSLINK_DB, body.payload || {});
  }

  return json({ ok: true, ...(await loadSummary(env.CAMPUSLINK_DB)) });
}

async function handleDataManagement(request, db, env) {
  const authorization = requireConfiguredAdminToken(request, env);
  if (!authorization.ok) {
    return json({ ok: false, error: authorization.error }, authorization.status);
  }

  const body = await readJsonBody(request);
  if (!body) {
    return json({ ok: false, error: "Invalid data management request" }, 400);
  }

  const action = asText(body.action, 24);
  const target = parseDataTarget(body.target);

  if (!target) {
    return json({ ok: false, error: "Invalid data management target" }, 400);
  }

  if (action === "clear") {
    if (asText(body.confirmation, 24) !== CLEAR_CONFIRMATION) {
      return json({ ok: false, error: "Clear confirmation is required" }, 400);
    }

    return json({
      ok: true,
      action,
      target,
      ...(await clearAnalyticsData(db, target)),
    });
  }

  if (action === "prune") {
    const retentionDays = parseRetentionDays(body.retentionDays);
    if (!retentionDays) {
      return json({ ok: false, error: "Invalid retention days" }, 400);
    }
    if (asText(body.confirmation, 24) !== PRUNE_CONFIRMATION) {
      return json({ ok: false, error: "Prune confirmation is required" }, 400);
    }

    return json({
      ok: true,
      action,
      target,
      retentionDays,
      ...(await pruneAnalyticsData(db, target, retentionDays)),
    });
  }

  return json({ ok: false, error: "Invalid data management action" }, 400);
}

async function ensureSchema(db) {
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS visits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        local_date_time TEXT,
        local_day TEXT,
        path TEXT
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS demands (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        origin_stop TEXT,
        origin_label TEXT,
        destination_stop TEXT,
        destination_label TEXT,
        query_date_time TEXT,
        query_date_time_local TEXT,
        day_profile TEXT,
        matched_line TEXT,
        matched_departure TEXT,
        matched_boarding_at TEXT,
        matched_boarding_at_local TEXT,
        matched_note TEXT
      )
    `),
  ]);
}

async function recordVisit(db, payload) {
  const localDateTime = asText(payload.localDateTime, 32);
  await db.prepare(`
    INSERT INTO visits (created_at, local_date_time, local_day, path)
    VALUES (?, ?, ?, ?)
  `).bind(
    new Date().toISOString(),
    localDateTime,
    localDateTime.slice(0, 10),
    asText(payload.path, 180),
  ).run();
}

async function recordDemand(db, payload) {
  const matchedTrip = payload.matchedTrip || {};

  await db.prepare(`
    INSERT INTO demands (
      created_at,
      origin_stop,
      origin_label,
      destination_stop,
      destination_label,
      query_date_time,
      query_date_time_local,
      day_profile,
      matched_line,
      matched_departure,
      matched_boarding_at,
      matched_boarding_at_local,
      matched_note
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    new Date().toISOString(),
    asText(payload.originStop, 24),
    asText(payload.originLabel, 24),
    asText(payload.destinationStop, 24),
    asText(payload.destinationLabel, 24),
    asText(payload.queryDateTime, 40),
    asText(payload.queryDateTimeLocal, 32),
    asText(payload.dayProfile, 24),
    asText(matchedTrip.lineLabel, 40),
    asText(matchedTrip.departureTime, 16),
    asText(matchedTrip.boardingDateTime, 40),
    asText(matchedTrip.boardingDateTimeLocal, 32),
    asText(matchedTrip.note, 120),
  ).run();
}

async function loadSummary(db) {
  const [visitRow, demandRow] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS count FROM visits").first(),
    db.prepare("SELECT COUNT(*) AS count FROM demands").first(),
  ]);

  return {
    visitCount: Number(visitRow?.count || 0),
    demandCount: Number(demandRow?.count || 0),
  };
}

async function clearAnalyticsData(db, target) {
  const before = await loadSummary(db);
  const statements = [];

  if (includesTarget(target, "visits")) {
    statements.push(db.prepare("DELETE FROM visits"));
    statements.push(db.prepare("DELETE FROM sqlite_sequence WHERE name = 'visits'"));
  }
  if (includesTarget(target, "demands")) {
    statements.push(db.prepare("DELETE FROM demands"));
    statements.push(db.prepare("DELETE FROM sqlite_sequence WHERE name = 'demands'"));
  }

  await db.batch(statements);

  const after = await loadSummary(db);
  return buildManagementResult(before, after);
}

async function pruneAnalyticsData(db, target, retentionDays) {
  const before = await loadSummary(db);
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const statements = [];

  if (includesTarget(target, "visits")) {
    statements.push(db.prepare("DELETE FROM visits WHERE created_at < ?").bind(cutoff));
  }
  if (includesTarget(target, "demands")) {
    statements.push(db.prepare("DELETE FROM demands WHERE created_at < ?").bind(cutoff));
  }

  await db.batch(statements);

  const after = await loadSummary(db);
  return {
    cutoff,
    ...buildManagementResult(before, after),
  };
}

function buildManagementResult(before, after) {
  return {
    generatedAt: new Date().toISOString(),
    deleted: {
      visits: Math.max(0, Number(before.visitCount || 0) - Number(after.visitCount || 0)),
      demands: Math.max(0, Number(before.demandCount || 0) - Number(after.demandCount || 0)),
    },
    totals: {
      visits: Number(after.visitCount || 0),
      demands: Number(after.demandCount || 0),
    },
  };
}

async function loadDemandSummary(db, url) {
  const periodDays = parsePeriodDays(url.searchParams.get("days"));
  const since = new Date(Date.now() - periodDays * 24 * 60 * 60 * 1000).toISOString();

  const [
    totals,
    visitPeriodRow,
    demandPeriodRow,
    origins,
    lines,
    departures,
    queryHours,
    queryDays,
    recentDemands,
  ] = await Promise.all([
    loadSummary(db),
    db.prepare("SELECT COUNT(*) AS count FROM visits WHERE created_at >= ?").bind(since).first(),
    db.prepare("SELECT COUNT(*) AS count FROM demands WHERE created_at >= ?").bind(since).first(),
    allResults(db.prepare(`
      SELECT COALESCE(NULLIF(origin_label, ''), origin_stop, '未知') AS label,
             COUNT(*) AS count
      FROM demands
      WHERE created_at >= ?
      GROUP BY label
      ORDER BY count DESC, label ASC
    `).bind(since)),
    allResults(db.prepare(`
      SELECT COALESCE(NULLIF(matched_line, ''), '未匹配') AS label,
             COUNT(*) AS count
      FROM demands
      WHERE created_at >= ?
      GROUP BY label
      ORDER BY count DESC, label ASC
    `).bind(since)),
    allResults(db.prepare(`
      SELECT COALESCE(NULLIF(origin_label, ''), origin_stop, '未知') AS origin_label,
             COALESCE(NULLIF(matched_line, ''), '未匹配') AS matched_line,
             COALESCE(NULLIF(matched_departure, ''), '--:--') AS matched_departure,
             COUNT(*) AS count
      FROM demands
      WHERE created_at >= ?
      GROUP BY 1, 2, 3
      ORDER BY count DESC, origin_label ASC, matched_departure ASC
      LIMIT 12
    `).bind(since)),
    allResults(db.prepare(`
      SELECT substr(query_date_time_local, 12, 2) AS hour,
             COUNT(*) AS count
      FROM demands
      WHERE created_at >= ?
        AND length(query_date_time_local) >= 13
      GROUP BY hour
      ORDER BY hour ASC
    `).bind(since)),
    allResults(db.prepare(`
      SELECT substr(query_date_time_local, 1, 10) AS day,
             COUNT(*) AS count
      FROM demands
      WHERE created_at >= ?
        AND length(query_date_time_local) >= 10
      GROUP BY day
      ORDER BY day DESC
      LIMIT 14
    `).bind(since)),
    allResults(db.prepare(`
      SELECT created_at,
             origin_label,
             destination_label,
             query_date_time_local,
             matched_line,
             matched_departure,
             matched_boarding_at_local
      FROM demands
      WHERE created_at >= ?
      ORDER BY id DESC
      LIMIT 10
    `).bind(since)),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    periodDays,
    since,
    totals: {
      visits: Number(totals.visitCount || 0),
      demands: Number(totals.demandCount || 0),
    },
    period: {
      visits: Number(visitPeriodRow?.count || 0),
      demands: Number(demandPeriodRow?.count || 0),
    },
    origins: normalizeCountRows(origins),
    lines: normalizeCountRows(lines),
    departures: normalizeCountRows(departures),
    queryHours: normalizeCountRows(queryHours),
    queryDays: normalizeCountRows(queryDays),
    recentDemands,
  };
}

async function allResults(statement) {
  const result = await statement.all();
  return result.results || [];
}

function normalizeCountRows(rows) {
  return rows.map((row) => ({ ...row, count: Number(row.count || 0) }));
}

function parsePeriodDays(value) {
  const parsed = Number.parseInt(value || "30", 10);
  if (!Number.isFinite(parsed)) {
    return 30;
  }
  return Math.min(365, Math.max(1, parsed));
}

function parseRetentionDays(value) {
  const parsed = Number.parseInt(value || "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return null;
  }
  return Math.min(3650, parsed);
}

function parseDataTarget(value) {
  const target = asText(value, 24);
  if (["all", "visits", "demands"].includes(target)) {
    return target;
  }
  return null;
}

function includesTarget(target, table) {
  return target === "all" || target === table;
}

function isAuthorized(request, env) {
  const requiredToken = getRequiredAdminToken(env);
  if (!requiredToken) {
    return true;
  }

  return getSuppliedAdminToken(request) === requiredToken;
}

function requireConfiguredAdminToken(request, env) {
  const requiredToken = getRequiredAdminToken(env);
  if (!requiredToken) {
    return {
      ok: false,
      status: 403,
      error: "ANALYTICS_ADMIN_TOKEN is required for data management",
    };
  }

  if (getSuppliedAdminToken(request) !== requiredToken) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized data management request",
    };
  }

  return { ok: true };
}

function getRequiredAdminToken(env) {
  return asText(env.ANALYTICS_ADMIN_TOKEN, 256);
}

function getSuppliedAdminToken(request) {
  const authHeader = request.headers.get("Authorization") || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  return request.headers.get("X-Analytics-Token") || bearerToken;
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 8192) {
    return null;
  }

  try {
    return await request.json();
  } catch {
    return null;
  }
}

function asText(value, maxLength) {
  return String(value || "").trim().slice(0, maxLength);
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: JSON_HEADERS,
  });
}
