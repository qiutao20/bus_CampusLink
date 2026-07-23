const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Analytics-Token",
};

const CLEAR_CONFIRMATION = "清空统计";
const PRUNE_CONFIRMATION = "删除旧数据";
const EXPORT_ROW_LIMIT = 10000;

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
    if (url.searchParams.get("export") === "analytics") {
      const authorization = requireConfiguredAdminToken(request, env);
      if (!authorization.ok) {
        return json({ ok: false, error: authorization.error }, authorization.status);
      }

      const range = parseExportRange(url);
      if (!range.ok) {
        return json({ ok: false, error: range.error }, 400);
      }

      return json({ ok: true, ...(await loadAnalyticsExport(env.CAMPUSLINK_DB, range)) });
    }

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
  if (!body || !["visit", "demand", "ride_choice"].includes(body.type)) {
    return json({ ok: false, error: "Invalid analytics event" }, 400);
  }

  if (body.type === "ride_choice") {
    const selectedTrip = body.payload?.selectedTrip || {};
    if (!asEventId(body.payload?.queryId)) {
      return json({ ok: false, error: "Invalid ride choice query ID" }, 400);
    }
    if (!asText(selectedTrip.lineLabel, 40) || !parseIsoDateTime(selectedTrip.boardingDateTime)) {
      return json({ ok: false, error: "Invalid selected ride choice" }, 400);
    }
  }

  if (body.type === "visit") {
    await recordVisit(env.CAMPUSLINK_DB, body.payload || {});
  } else if (body.type === "demand") {
    await recordDemand(env.CAMPUSLINK_DB, body.payload || {});
  } else {
    await recordRideChoice(env.CAMPUSLINK_DB, body.payload || {});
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
        path TEXT,
        user_id TEXT,
        timezone TEXT,
        device_type TEXT,
        browser_type TEXT,
        os_type TEXT,
        access_mode TEXT
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS demands (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        query_id TEXT,
        user_id TEXT,
        timezone TEXT,
        device_type TEXT,
        browser_type TEXT,
        os_type TEXT,
        access_mode TEXT,
        origin_stop TEXT,
        origin_label TEXT,
        destination_stop TEXT,
        destination_label TEXT,
        event_local_date_time TEXT,
        event_local_day TEXT,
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
    db.prepare(`
      CREATE TABLE IF NOT EXISTS ride_choices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        query_id TEXT NOT NULL UNIQUE,
        user_id TEXT,
        timezone TEXT,
        device_type TEXT,
        browser_type TEXT,
        os_type TEXT,
        access_mode TEXT,
        event_local_date_time TEXT,
        event_local_day TEXT,
        origin_stop TEXT,
        origin_label TEXT,
        destination_stop TEXT,
        destination_label TEXT,
        query_date_time TEXT,
        query_date_time_local TEXT,
        selected_line TEXT,
        selected_departure TEXT,
        selected_boarding_at TEXT,
        selected_boarding_at_local TEXT,
        selected_wait_minutes INTEGER,
        selected_note TEXT
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS analytics_users (
        user_id TEXT PRIMARY KEY,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        first_seen_local_date_time TEXT,
        first_seen_local_day TEXT,
        last_seen_local_date_time TEXT,
        last_seen_local_day TEXT,
        last_timezone TEXT,
        last_path TEXT,
        last_device_type TEXT,
        last_browser_type TEXT,
        last_os_type TEXT,
        last_access_mode TEXT,
        visit_count INTEGER NOT NULL DEFAULT 0,
        demand_count INTEGER NOT NULL DEFAULT 0
      )
    `),
  ]);

  await ensureColumns(db);
}

async function ensureColumns(db) {
  await addColumnIfMissing(db, "visits", "user_id", "user_id TEXT");
  await addColumnIfMissing(db, "visits", "timezone", "timezone TEXT");
  await addColumnIfMissing(db, "visits", "device_type", "device_type TEXT");
  await addColumnIfMissing(db, "visits", "browser_type", "browser_type TEXT");
  await addColumnIfMissing(db, "visits", "os_type", "os_type TEXT");
  await addColumnIfMissing(db, "visits", "access_mode", "access_mode TEXT");
  await addColumnIfMissing(db, "demands", "user_id", "user_id TEXT");
  await addColumnIfMissing(db, "demands", "query_id", "query_id TEXT");
  await addColumnIfMissing(db, "demands", "timezone", "timezone TEXT");
  await addColumnIfMissing(db, "demands", "device_type", "device_type TEXT");
  await addColumnIfMissing(db, "demands", "browser_type", "browser_type TEXT");
  await addColumnIfMissing(db, "demands", "os_type", "os_type TEXT");
  await addColumnIfMissing(db, "demands", "access_mode", "access_mode TEXT");
  await addColumnIfMissing(db, "demands", "event_local_date_time", "event_local_date_time TEXT");
  await addColumnIfMissing(db, "demands", "event_local_day", "event_local_day TEXT");
  await addColumnIfMissing(db, "analytics_users", "last_device_type", "last_device_type TEXT");
  await addColumnIfMissing(db, "analytics_users", "last_browser_type", "last_browser_type TEXT");
  await addColumnIfMissing(db, "analytics_users", "last_os_type", "last_os_type TEXT");
  await addColumnIfMissing(db, "analytics_users", "last_access_mode", "last_access_mode TEXT");
}

async function addColumnIfMissing(db, tableName, columnName, definition) {
  const columns = await allResults(db.prepare(`PRAGMA table_info(${tableName})`));
  if (columns.some((column) => column.name === columnName)) {
    return;
  }

  await db.prepare(`ALTER TABLE ${tableName} ADD COLUMN ${definition}`).run();
}

async function recordVisit(db, payload) {
  const localDateTime = asText(payload.eventLocalDateTime || payload.localDateTime, 32);
  const userId = asUserId(payload.userId);
  const timezone = asText(payload.timezone, 64);
  const path = asText(payload.path, 180);
  const clientContext = getClientContext(payload);

  await db.prepare(`
    INSERT INTO visits (
      created_at,
      local_date_time,
      local_day,
      path,
      user_id,
      timezone,
      device_type,
      browser_type,
      os_type,
      access_mode
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    new Date().toISOString(),
    localDateTime,
    localDateTime.slice(0, 10),
    path,
    userId,
    timezone,
    clientContext.deviceType,
    clientContext.browserType,
    clientContext.osType,
    clientContext.accessMode,
  ).run();

  await recordUserActivity(db, {
    userId,
    eventType: "visit",
    localDateTime,
    timezone,
    path,
    ...clientContext,
  });
}

async function recordDemand(db, payload) {
  const matchedTrip = payload.matchedTrip || {};
  const userId = asUserId(payload.userId);
  const timezone = asText(payload.timezone, 64);
  const eventLocalDateTime = asText(payload.eventLocalDateTime, 32);
  const clientContext = getClientContext(payload);

  await db.prepare(`
    INSERT INTO demands (
      created_at,
      query_id,
      user_id,
      timezone,
      device_type,
      browser_type,
      os_type,
      access_mode,
      origin_stop,
      origin_label,
      destination_stop,
      destination_label,
      event_local_date_time,
      event_local_day,
      query_date_time,
      query_date_time_local,
      day_profile,
      matched_line,
      matched_departure,
      matched_boarding_at,
      matched_boarding_at_local,
      matched_note
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    new Date().toISOString(),
    asEventId(payload.queryId),
    userId,
    timezone,
    clientContext.deviceType,
    clientContext.browserType,
    clientContext.osType,
    clientContext.accessMode,
    asText(payload.originStop, 24),
    asText(payload.originLabel, 24),
    asText(payload.destinationStop, 24),
    asText(payload.destinationLabel, 24),
    eventLocalDateTime,
    eventLocalDateTime.slice(0, 10),
    asText(payload.queryDateTime, 40),
    asText(payload.queryDateTimeLocal, 32),
    asText(payload.dayProfile, 24),
    asText(matchedTrip.lineLabel, 40),
    asText(matchedTrip.departureTime, 16),
    asText(matchedTrip.boardingDateTime, 40),
    asText(matchedTrip.boardingDateTimeLocal, 32),
    asText(matchedTrip.note, 120),
  ).run();

  await recordUserActivity(db, {
    userId,
    eventType: "demand",
    localDateTime: eventLocalDateTime,
    timezone,
    ...clientContext,
  });
}

async function recordRideChoice(db, payload) {
  const selectedTrip = payload.selectedTrip || {};
  const queryId = asEventId(payload.queryId);
  const userId = asUserId(payload.userId);
  const timezone = asText(payload.timezone, 64);
  const eventLocalDateTime = asText(payload.eventLocalDateTime, 32);
  const clientContext = getClientContext(payload);
  const now = new Date().toISOString();

  await db.prepare(`
    INSERT INTO ride_choices (
      created_at,
      updated_at,
      query_id,
      user_id,
      timezone,
      device_type,
      browser_type,
      os_type,
      access_mode,
      event_local_date_time,
      event_local_day,
      origin_stop,
      origin_label,
      destination_stop,
      destination_label,
      query_date_time,
      query_date_time_local,
      selected_line,
      selected_departure,
      selected_boarding_at,
      selected_boarding_at_local,
      selected_wait_minutes,
      selected_note
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(query_id) DO UPDATE SET
      updated_at = excluded.updated_at,
      user_id = excluded.user_id,
      timezone = excluded.timezone,
      device_type = excluded.device_type,
      browser_type = excluded.browser_type,
      os_type = excluded.os_type,
      access_mode = excluded.access_mode,
      event_local_date_time = excluded.event_local_date_time,
      event_local_day = excluded.event_local_day,
      origin_stop = excluded.origin_stop,
      origin_label = excluded.origin_label,
      destination_stop = excluded.destination_stop,
      destination_label = excluded.destination_label,
      query_date_time = excluded.query_date_time,
      query_date_time_local = excluded.query_date_time_local,
      selected_line = excluded.selected_line,
      selected_departure = excluded.selected_departure,
      selected_boarding_at = excluded.selected_boarding_at,
      selected_boarding_at_local = excluded.selected_boarding_at_local,
      selected_wait_minutes = excluded.selected_wait_minutes,
      selected_note = excluded.selected_note
  `).bind(
    now,
    now,
    queryId,
    userId,
    timezone,
    clientContext.deviceType,
    clientContext.browserType,
    clientContext.osType,
    clientContext.accessMode,
    eventLocalDateTime,
    eventLocalDateTime.slice(0, 10),
    asText(payload.originStop, 24),
    asText(payload.originLabel, 24),
    asText(payload.destinationStop, 24),
    asText(payload.destinationLabel, 24),
    asText(payload.queryDateTime, 40),
    asText(payload.queryDateTimeLocal, 32),
    asText(selectedTrip.lineLabel, 40),
    asText(selectedTrip.departureTime, 16),
    asText(selectedTrip.boardingDateTime, 40),
    asText(selectedTrip.boardingDateTimeLocal, 32),
    asBoundedInteger(selectedTrip.waitMinutes, 0, 20160),
    asText(selectedTrip.note, 120),
  ).run();
}

async function recordUserActivity(db, payload) {
  const userId = asUserId(payload.userId);
  if (!userId) {
    return;
  }

  const now = new Date().toISOString();
  const localDateTime = asText(payload.localDateTime, 32);
  const localDay = localDateTime.slice(0, 10);
  const timezone = asText(payload.timezone, 64);
  const path = asText(payload.path, 180);
  const clientContext = getClientContext(payload);
  const visitIncrement = payload.eventType === "visit" ? 1 : 0;
  const demandIncrement = payload.eventType === "demand" ? 1 : 0;

  await db.prepare(`
    INSERT INTO analytics_users (
      user_id,
      first_seen_at,
      last_seen_at,
      first_seen_local_date_time,
      first_seen_local_day,
      last_seen_local_date_time,
      last_seen_local_day,
      last_timezone,
      last_path,
      last_device_type,
      last_browser_type,
      last_os_type,
      last_access_mode,
      visit_count,
      demand_count
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      last_seen_at = excluded.last_seen_at,
      last_seen_local_date_time = COALESCE(NULLIF(excluded.last_seen_local_date_time, ''), analytics_users.last_seen_local_date_time),
      last_seen_local_day = COALESCE(NULLIF(excluded.last_seen_local_day, ''), analytics_users.last_seen_local_day),
      last_timezone = COALESCE(NULLIF(excluded.last_timezone, ''), analytics_users.last_timezone),
      last_path = COALESCE(NULLIF(excluded.last_path, ''), analytics_users.last_path),
      last_device_type = COALESCE(NULLIF(excluded.last_device_type, ''), analytics_users.last_device_type),
      last_browser_type = COALESCE(NULLIF(excluded.last_browser_type, ''), analytics_users.last_browser_type),
      last_os_type = COALESCE(NULLIF(excluded.last_os_type, ''), analytics_users.last_os_type),
      last_access_mode = COALESCE(NULLIF(excluded.last_access_mode, ''), analytics_users.last_access_mode),
      visit_count = analytics_users.visit_count + ?,
      demand_count = analytics_users.demand_count + ?
  `).bind(
    userId,
    now,
    now,
    localDateTime,
    localDay,
    localDateTime,
    localDay,
    timezone,
    path,
    clientContext.deviceType,
    clientContext.browserType,
    clientContext.osType,
    clientContext.accessMode,
    visitIncrement,
    demandIncrement,
    visitIncrement,
    demandIncrement,
  ).run();
}

function getClientContext(payload) {
  return {
    deviceType: asAnalyticsCategory(payload.deviceType, 24),
    browserType: asAnalyticsCategory(payload.browserType, 32),
    osType: asAnalyticsCategory(payload.osType, 32),
    accessMode: asAnalyticsCategory(payload.accessMode, 32),
  };
}

async function loadSummary(db) {
  const [visitRow, demandRow, rideChoiceRow] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS count FROM visits").first(),
    db.prepare("SELECT COUNT(*) AS count FROM demands").first(),
    db.prepare("SELECT COUNT(*) AS count FROM ride_choices").first(),
  ]);

  return {
    visitCount: Number(visitRow?.count || 0),
    demandCount: Number(demandRow?.count || 0),
    rideChoiceCount: Number(rideChoiceRow?.count || 0),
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
  if (includesTarget(target, "ride_choices")) {
    statements.push(db.prepare("DELETE FROM ride_choices"));
    statements.push(db.prepare("DELETE FROM sqlite_sequence WHERE name = 'ride_choices'"));
  }

  await db.batch(statements);
  if (target === "all") {
    await db.prepare("DELETE FROM analytics_users").run();
  } else {
    await rebuildUserSummary(db);
  }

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
  if (includesTarget(target, "ride_choices")) {
    statements.push(db.prepare("DELETE FROM ride_choices WHERE created_at < ?").bind(cutoff));
  }

  await db.batch(statements);
  await rebuildUserSummary(db);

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
      rideChoices: Math.max(0, Number(before.rideChoiceCount || 0) - Number(after.rideChoiceCount || 0)),
    },
    totals: {
      visits: Number(after.visitCount || 0),
      demands: Number(after.demandCount || 0),
      rideChoices: Number(after.rideChoiceCount || 0),
    },
  };
}

async function rebuildUserSummary(db) {
  await db.prepare("DELETE FROM analytics_users").run();
  await db.prepare(`
    INSERT INTO analytics_users (
      user_id,
      first_seen_at,
      last_seen_at,
      first_seen_local_date_time,
      first_seen_local_day,
      last_seen_local_date_time,
      last_seen_local_day,
      last_timezone,
      last_path,
      last_device_type,
      last_browser_type,
      last_os_type,
      last_access_mode,
      visit_count,
      demand_count
    )
    WITH events AS (
      SELECT user_id,
             created_at,
             COALESCE(NULLIF(local_date_time, ''), created_at) AS local_date_time,
             COALESCE(NULLIF(local_day, ''), substr(local_date_time, 1, 10), substr(created_at, 1, 10)) AS local_day,
             timezone,
             path,
             device_type,
             browser_type,
             os_type,
             access_mode,
             1 AS visit_count,
             0 AS demand_count
      FROM visits
      WHERE user_id IS NOT NULL AND user_id != ''
      UNION ALL
      SELECT user_id,
             created_at,
             COALESCE(NULLIF(event_local_date_time, ''), NULLIF(query_date_time_local, ''), created_at) AS local_date_time,
             COALESCE(NULLIF(event_local_day, ''), substr(event_local_date_time, 1, 10), substr(query_date_time_local, 1, 10), substr(created_at, 1, 10)) AS local_day,
             timezone,
             '' AS path,
             device_type,
             browser_type,
             os_type,
             access_mode,
             0 AS visit_count,
             1 AS demand_count
      FROM demands
      WHERE user_id IS NOT NULL AND user_id != ''
    ),
    bounds AS (
      SELECT user_id,
             MIN(created_at) AS first_seen_at,
             MAX(created_at) AS last_seen_at,
             SUM(visit_count) AS visit_count,
             SUM(demand_count) AS demand_count
      FROM events
      GROUP BY user_id
    )
    SELECT b.user_id,
           b.first_seen_at,
           b.last_seen_at,
           (SELECT local_date_time FROM events WHERE user_id = b.user_id ORDER BY created_at ASC LIMIT 1) AS first_seen_local_date_time,
           (SELECT local_day FROM events WHERE user_id = b.user_id ORDER BY created_at ASC LIMIT 1) AS first_seen_local_day,
           (SELECT local_date_time FROM events WHERE user_id = b.user_id ORDER BY created_at DESC LIMIT 1) AS last_seen_local_date_time,
           (SELECT local_day FROM events WHERE user_id = b.user_id ORDER BY created_at DESC LIMIT 1) AS last_seen_local_day,
           (SELECT timezone FROM events WHERE user_id = b.user_id AND timezone != '' ORDER BY created_at DESC LIMIT 1) AS last_timezone,
           (SELECT path FROM events WHERE user_id = b.user_id AND path != '' ORDER BY created_at DESC LIMIT 1) AS last_path,
           (SELECT device_type FROM events WHERE user_id = b.user_id AND device_type != '' ORDER BY created_at DESC LIMIT 1) AS last_device_type,
           (SELECT browser_type FROM events WHERE user_id = b.user_id AND browser_type != '' ORDER BY created_at DESC LIMIT 1) AS last_browser_type,
           (SELECT os_type FROM events WHERE user_id = b.user_id AND os_type != '' ORDER BY created_at DESC LIMIT 1) AS last_os_type,
           (SELECT access_mode FROM events WHERE user_id = b.user_id AND access_mode != '' ORDER BY created_at DESC LIMIT 1) AS last_access_mode,
           b.visit_count,
           b.demand_count
    FROM bounds b
  `).run();
}

async function loadDemandSummary(db, url) {
  const range = parseSummaryRange(url);
  const userSort = parseUserSort(url);
  const { periodDays, startAt: since, endAt, startDate, endDate } = range;
  const localDay = parseLocalDay(url.searchParams.get("localDay")) || new Date().toISOString().slice(0, 10);

  const [
    totals,
    visitPeriodRow,
    demandPeriodRow,
    origins,
    lines,
    departures,
    queryHours,
    queryDays,
    dailyVisits,
    dailyDemands,
    dailyUsers,
    recentDemands,
    users,
    rideChoices,
  ] = await Promise.all([
    loadSummary(db),
    db.prepare("SELECT COUNT(*) AS count FROM visits WHERE created_at >= ? AND created_at < ?").bind(since, endAt).first(),
    db.prepare("SELECT COUNT(*) AS count FROM demands WHERE created_at >= ? AND created_at < ?").bind(since, endAt).first(),
    allResults(db.prepare(`
      SELECT COALESCE(NULLIF(origin_label, ''), origin_stop, '未知') AS label,
             COUNT(*) AS count
      FROM demands
      WHERE created_at >= ? AND created_at < ?
      GROUP BY label
      ORDER BY count DESC, label ASC
    `).bind(since, endAt)),
    allResults(db.prepare(`
      SELECT COALESCE(NULLIF(matched_line, ''), '未匹配') AS label,
             COUNT(*) AS count
      FROM demands
      WHERE created_at >= ? AND created_at < ?
      GROUP BY label
      ORDER BY count DESC, label ASC
    `).bind(since, endAt)),
    allResults(db.prepare(`
      SELECT COALESCE(NULLIF(origin_label, ''), origin_stop, '未知') AS origin_label,
             COALESCE(NULLIF(matched_line, ''), '未匹配') AS matched_line,
             COALESCE(NULLIF(matched_departure, ''), '--:--') AS matched_departure,
             COUNT(*) AS count
      FROM demands
      WHERE created_at >= ? AND created_at < ?
      GROUP BY 1, 2, 3
      ORDER BY count DESC, origin_label ASC, matched_departure ASC
      LIMIT 12
    `).bind(since, endAt)),
    allResults(db.prepare(`
      SELECT substr(query_date_time_local, 12, 2) AS hour,
             COUNT(*) AS count
      FROM demands
      WHERE created_at >= ? AND created_at < ?
        AND length(query_date_time_local) >= 13
      GROUP BY hour
      ORDER BY hour ASC
    `).bind(since, endAt)),
    allResults(db.prepare(`
      SELECT substr(query_date_time_local, 1, 10) AS day,
             COUNT(*) AS count
      FROM demands
      WHERE created_at >= ? AND created_at < ?
        AND length(query_date_time_local) >= 10
      GROUP BY day
      ORDER BY day DESC
      LIMIT 14
    `).bind(since, endAt)),
    allResults(db.prepare(`
      SELECT COALESCE(NULLIF(local_day, ''), substr(created_at, 1, 10)) AS day, COUNT(*) AS count
      FROM visits
      WHERE created_at >= ? AND created_at < ?
      GROUP BY day ORDER BY day ASC
    `).bind(since, endAt)),
    allResults(db.prepare(`
      SELECT COALESCE(NULLIF(event_local_day, ''), substr(event_local_date_time, 1, 10), substr(created_at, 1, 10)) AS day, COUNT(*) AS count
      FROM demands
      WHERE created_at >= ? AND created_at < ?
      GROUP BY day ORDER BY day ASC
    `).bind(since, endAt)),
    allResults(db.prepare(`
      SELECT day, COUNT(DISTINCT user_id) AS count FROM (
        SELECT COALESCE(NULLIF(local_day, ''), substr(created_at, 1, 10)) AS day, user_id
        FROM visits WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL AND user_id != ''
        UNION ALL
        SELECT COALESCE(NULLIF(event_local_day, ''), substr(event_local_date_time, 1, 10), substr(created_at, 1, 10)) AS day, user_id
        FROM demands WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL AND user_id != ''
      ) events
      GROUP BY day ORDER BY day ASC
    `).bind(since, endAt, since, endAt)),
    allResults(db.prepare(`
      SELECT created_at,
             origin_label,
             destination_label,
             query_date_time_local,
             matched_line,
             matched_departure,
             matched_boarding_at_local
      FROM demands
      WHERE created_at >= ? AND created_at < ?
      ORDER BY id DESC
      LIMIT 10
    `).bind(since, endAt)),
    loadUserSummary(db, since, endAt, localDay, userSort),
    loadRideChoiceSummary(db, since, endAt),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    periodDays,
    since,
    range: { startDate, endDate },
    totals: {
      visits: Number(totals.visitCount || 0),
      demands: Number(totals.demandCount || 0),
      rideChoices: Number(totals.rideChoiceCount || 0),
    },
    period: {
      visits: Number(visitPeriodRow?.count || 0),
      demands: Number(demandPeriodRow?.count || 0),
      rideChoices: rideChoices.period,
    },
    origins: normalizeCountRows(origins),
    lines: normalizeCountRows(lines),
    departures: normalizeCountRows(departures),
    queryHours: normalizeCountRows(queryHours),
    queryDays: normalizeCountRows(queryDays),
    trends: mergeDailyTrends(startDate, endDate, dailyVisits, dailyDemands, dailyUsers),
    recentDemands,
    users,
    rideChoices,
  };
}

async function loadRideChoiceSummary(db, since, endAt) {
  const [periodRow, departures, recent] = await Promise.all([
    db.prepare(`
      SELECT COUNT(*) AS count,
             COUNT(DISTINCT NULLIF(user_id, '')) AS users
      FROM ride_choices
      WHERE created_at >= ? AND created_at < ?
    `).bind(since, endAt).first(),
    allResults(db.prepare(`
      SELECT COALESCE(NULLIF(origin_label, ''), origin_stop, '未知') AS origin_label,
             COALESCE(NULLIF(selected_line, ''), '未知线路') AS selected_line,
             COALESCE(NULLIF(selected_departure, ''), '--:--') AS selected_departure,
             COUNT(*) AS count
      FROM ride_choices
      WHERE created_at >= ? AND created_at < ?
      GROUP BY 1, 2, 3
      ORDER BY count DESC, origin_label ASC, selected_departure ASC
      LIMIT 12
    `).bind(since, endAt)),
    allResults(db.prepare(`
      SELECT updated_at,
             origin_label,
             destination_label,
             query_date_time_local,
             selected_line,
             selected_departure,
             selected_boarding_at_local,
             selected_wait_minutes
      FROM ride_choices
      WHERE created_at >= ? AND created_at < ?
      ORDER BY updated_at DESC
      LIMIT 10
    `).bind(since, endAt)),
  ]);

  return {
    period: Number(periodRow?.count || 0),
    users: Number(periodRow?.users || 0),
    departures: normalizeCountRows(departures),
    recent: recent.map((row) => ({
      ...row,
      selected_wait_minutes: Number(row.selected_wait_minutes || 0),
    })),
  };
}

async function loadUserSummary(db, since, endAt, localDay, userSort) {
  const [totalRow, periodRow, todayNewRow, todayActiveRow, recentUsers] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS count FROM analytics_users").first(),
    db.prepare(`
      SELECT COUNT(DISTINCT user_id) AS count FROM (
        SELECT user_id FROM visits WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL AND user_id != ''
        UNION ALL
        SELECT user_id FROM demands WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL AND user_id != ''
      )
    `).bind(since, endAt, since, endAt).first(),
    db.prepare("SELECT COUNT(*) AS count FROM analytics_users WHERE first_seen_local_day = ?").bind(localDay).first(),
    db.prepare("SELECT COUNT(*) AS count FROM analytics_users WHERE last_seen_local_day = ?").bind(localDay).first(),
    allResults(db.prepare(`
      SELECT user_id,
             first_seen_at,
             first_seen_local_date_time,
             first_seen_local_day,
             last_seen_at,
             last_seen_local_date_time,
             last_seen_local_day,
             last_timezone,
             last_path,
             last_device_type,
             last_browser_type,
             last_os_type,
             last_access_mode,
             visit_count,
             demand_count
      FROM analytics_users
      ORDER BY ${userSort.column} ${userSort.direction}, user_id ASC
      LIMIT 20
    `)),
  ]);

  return {
    total: Number(totalRow?.count || 0),
    activeInPeriod: Number(periodRow?.count || 0),
    todayNew: Number(todayNewRow?.count || 0),
    todayActive: Number(todayActiveRow?.count || 0),
    localDay,
    recentUsers: recentUsers.map((row) => ({
      ...row,
      visit_count: Number(row.visit_count || 0),
      demand_count: Number(row.demand_count || 0),
    })),
  };
}

async function loadAnalyticsExport(db, range) {
  const [visits, demands, rideChoices, users] = await Promise.all([
    allResults(db.prepare(`
      SELECT id,
             created_at,
             user_id,
             local_date_time,
             local_day,
             timezone,
             device_type,
             browser_type,
             os_type,
             access_mode,
             path
      FROM visits
      WHERE created_at >= ? AND created_at < ?
      ORDER BY id ASC
      LIMIT ${EXPORT_ROW_LIMIT}
    `).bind(range.startAt, range.endAt)),
    allResults(db.prepare(`
      SELECT id,
             created_at,
             query_id,
             user_id,
             timezone,
             device_type,
             browser_type,
             os_type,
             access_mode,
             origin_stop,
             origin_label,
             destination_stop,
             destination_label,
             event_local_date_time,
             event_local_day,
             query_date_time,
             query_date_time_local,
             day_profile,
             matched_line,
             matched_departure,
             matched_boarding_at,
             matched_boarding_at_local,
             matched_note
      FROM demands
      WHERE created_at >= ? AND created_at < ?
      ORDER BY id ASC
      LIMIT ${EXPORT_ROW_LIMIT}
    `).bind(range.startAt, range.endAt)),
    allResults(db.prepare(`
      SELECT id,
             created_at,
             updated_at,
             query_id,
             user_id,
             timezone,
             device_type,
             browser_type,
             os_type,
             access_mode,
             event_local_date_time,
             event_local_day,
             origin_stop,
             origin_label,
             destination_stop,
             destination_label,
             query_date_time,
             query_date_time_local,
             selected_line,
             selected_departure,
             selected_boarding_at,
             selected_boarding_at_local,
             selected_wait_minutes,
             selected_note
      FROM ride_choices
      WHERE created_at >= ? AND created_at < ?
      ORDER BY id ASC
      LIMIT ${EXPORT_ROW_LIMIT}
    `).bind(range.startAt, range.endAt)),
    allResults(db.prepare(`
      SELECT user_id,
             first_seen_at,
             first_seen_local_date_time,
             first_seen_local_day,
             last_seen_at,
             last_seen_local_date_time,
             last_seen_local_day,
             last_timezone,
             last_path,
             last_device_type,
             last_browser_type,
             last_os_type,
             last_access_mode,
             visit_count,
             demand_count
      FROM analytics_users
      WHERE first_seen_at < ? AND last_seen_at >= ?
      ORDER BY last_seen_at DESC
      LIMIT ${EXPORT_ROW_LIMIT}
    `).bind(range.endAt, range.startAt)),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    startAt: range.startAt,
    endAt: range.endAt,
    startDate: range.startDate,
    endDate: range.endDate,
    limit: EXPORT_ROW_LIMIT,
    truncated: visits.length >= EXPORT_ROW_LIMIT || demands.length >= EXPORT_ROW_LIMIT || rideChoices.length >= EXPORT_ROW_LIMIT || users.length >= EXPORT_ROW_LIMIT,
    counts: {
      visits: visits.length,
      demands: demands.length,
      rideChoices: rideChoices.length,
      users: users.length,
    },
    visits,
    demands: demands.map((row) => ({
      ...row,
      origin_label: row.origin_label || row.origin_stop || "",
      destination_label: row.destination_label || row.destination_stop || "",
    })),
    rideChoices: rideChoices.map((row) => ({
      ...row,
      origin_label: row.origin_label || row.origin_stop || "",
      destination_label: row.destination_label || row.destination_stop || "",
      selected_wait_minutes: Number(row.selected_wait_minutes || 0),
    })),
    users: users.map((row) => ({
      ...row,
      visit_count: Number(row.visit_count || 0),
      demand_count: Number(row.demand_count || 0),
    })),
  };
}

async function allResults(statement) {
  const result = await statement.all();
  return result.results || [];
}

function normalizeCountRows(rows) {
  return rows.map((row) => ({ ...row, count: Number(row.count || 0) }));
}

function mergeDailyTrends(startDate, endDate, visitRows, demandRows, userRows) {
  const visits = new Map(visitRows.map((row) => [row.day, Number(row.count || 0)]));
  const demands = new Map(demandRows.map((row) => [row.day, Number(row.count || 0)]));
  const users = new Map(userRows.map((row) => [row.day, Number(row.count || 0)]));
  const rows = [];
  let current = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);

  while (current <= end) {
    const day = current.toISOString().slice(0, 10);
    rows.push({ day, visits: visits.get(day) || 0, demands: demands.get(day) || 0, users: users.get(day) || 0 });
    current = new Date(current.getTime() + 86400000);
  }
  return rows;
}

function parseSummaryRange(url) {
  const startDate = parseLocalDay(url.searchParams.get("start"));
  const endDate = parseLocalDay(url.searchParams.get("end"));
  const startAt = parseIsoDateTime(url.searchParams.get("startAt"));
  const endAt = parseIsoDateTime(url.searchParams.get("endAt"));

  if (startDate && endDate && startAt && endAt) {
    const periodDays = Math.round((new Date(`${endDate}T00:00:00Z`) - new Date(`${startDate}T00:00:00Z`)) / 86400000) + 1;
    if (periodDays >= 1 && periodDays <= 366 && new Date(endAt) > new Date(startAt)) {
      return { periodDays, startDate, endDate, startAt, endAt };
    }
  }

  const periodDays = parsePeriodDays(url.searchParams.get("days"));
  const end = new Date();
  const start = new Date(end.getTime() - (periodDays - 1) * 86400000);
  return {
    periodDays,
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
    startAt: new Date(end.getTime() - periodDays * 86400000).toISOString(),
    endAt: end.toISOString(),
  };
}

function parseUserSort(url) {
  const columns = {
    firstSeen: "first_seen_at",
    lastSeen: "last_seen_at",
    visits: "visit_count",
    demands: "demand_count",
  };
  const field = asText(url.searchParams.get("userSort"), 24);
  const order = asText(url.searchParams.get("userOrder"), 8).toLowerCase();
  return {
    column: columns[field] || columns.lastSeen,
    direction: order === "asc" ? "ASC" : "DESC",
  };
}

function parsePeriodDays(value) {
  const parsed = Number.parseInt(value || "30", 10);
  if (!Number.isFinite(parsed)) {
    return 30;
  }
  return Math.min(365, Math.max(1, parsed));
}

function parseExportRange(url) {
  const startDate = parseLocalDay(url.searchParams.get("start"));
  const endDate = parseLocalDay(url.searchParams.get("end"));
  const startAt = parseIsoDateTime(url.searchParams.get("startAt"));
  const endAt = parseIsoDateTime(url.searchParams.get("endAt"));

  if (!startDate || !endDate || !startAt || !endAt) {
    return { ok: false, error: "Invalid export date range" };
  }
  if (new Date(endAt).getTime() <= new Date(startAt).getTime()) {
    return { ok: false, error: "Export end time must be after start time" };
  }

  return {
    ok: true,
    startDate,
    endDate,
    startAt,
    endAt,
  };
}

function parseIsoDateTime(value) {
  const text = asText(value, 40);
  if (!text) {
    return null;
  }

  const date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

function parseLocalDay(value) {
  const text = asText(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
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
  if (["all", "visits", "demands", "ride_choices"].includes(target)) {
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

function asAnalyticsCategory(value, maxLength) {
  return asText(value, maxLength).replace(/[^A-Za-z0-9 _./+-]/g, "");
}

function asUserId(value) {
  const text = asText(value, 80);
  return /^[A-Za-z0-9_-]{6,80}$/.test(text) ? text : "";
}

function asEventId(value) {
  const text = asText(value, 100);
  return /^[A-Za-z0-9_-]{8,100}$/.test(text) ? text : "";
}

function asBoundedInteger(value, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return min;
  }
  return Math.min(max, Math.max(min, parsed));
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: JSON_HEADERS,
  });
}
