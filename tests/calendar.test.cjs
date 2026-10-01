const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

// Load actual schedule data and functions without starting UI or analytics.
const source = fs.readFileSync(path.join(__dirname, "../app.js"), "utf8");
const context = vm.createContext({ window: {}, Date, Intl });
vm.runInContext(
  source.slice(0, source.indexOf("const elements ="))
  + source.slice(source.indexOf("function resolveDayProfile(")),
  context,
);
const date = (value) => new Date(`${value}T00:00:00`);
const stops = ["one", "three", "garden", "threeGarden"];
const holidayRanges = [
  ["2026-01-01", 3], ["2026-02-15", 9], ["2026-04-04", 3],
  ["2026-05-01", 5], ["2026-06-19", 3], ["2026-09-25", 3], ["2026-10-01", 7],
];
const makeupDays = ["2026-01-04", "2026-02-14", "2026-02-28", "2026-05-09", "2026-09-20", "2026-10-10"];

test("all 33 official holidays have zero trips in both directions", () => {
  for (const [start, length] of holidayRanges) {
    for (let offset = 0; offset < length; offset++) {
      const day = context.addDays(date(start), offset);
      assert.equal(context.resolveDayProfile(day).key, "holiday");
      assert.equal(context.isWeekday(day), false);
      for (const stop of stops) assert.equal(context.buildTripsForDate(day, stop).length, 0);
    }
  }
});

test("all six makeup days exactly match Monday services, including college shuttles", () => {
  for (const value of makeupDays) {
    assert.equal(context.resolveDayProfile(date(value)).key, "monThu");
    assert.match(context.resolveDayProfile(date(value)).label, /调休上班/);
    assert.equal(context.isWeekday(date(value)), true);
    for (const stop of stops) {
      assert.deepEqual(context.getServicesForDate(date(value), stop), context.getServicesForDate(date("2026-09-21"), stop));
    }
  }
});

test("ordinary weekday and weekend schedules are preserved", () => {
  for (const [value, key, weekday] of [
    ["2026-09-21", "monThu", true], ["2026-09-24", "monThu", true],
    ["2026-09-18", "friday", true], ["2026-09-19", "saturday", false],
    ["2026-09-13", "sunday", false],
  ]) {
    assert.equal(context.resolveDayProfile(date(value)).key, key);
    assert.equal(context.isWeekday(date(value)), weekday);
    for (const stop of ["one", "three"]) assert.ok(context.buildTripsForDate(date(value), stop).length > 0);
  }
});

test("holiday queries do not return trips from a later date", () => {
  for (const stop of stops) {
    for (const query of ["2026-02-15", "2026-09-25", "2026-10-01"]) {
      assert.equal(context.getUpcomingTrips(date(query), stop).length, 0);
    }
  }
});

test("queries stop at midnight and include departures at the query time", () => {
  for (const stop of stops) {
    const dayTrips = context.buildTripsForDate(date("2026-09-21"), stop);
    const last = dayTrips[dayTrips.length - 1];
    const trips = context.getUpcomingTrips(last.boardingDate, stop);
    assert.ok(trips.length > 0);
    assert.ok(trips.every((trip) => trip.boardingDate.getTime() === last.boardingDate.getTime()));
    assert.equal(context.getUpcomingTrips(new Date(last.boardingDate.getTime() + 1), stop).length, 0);
    assert.equal(context.getUpcomingTrips(new Date("2026-12-31T23:59:00"), stop).length, 0);
  }
});

test("manual queries can retrieve another date without spilling into subsequent days", () => {
  for (const stop of stops) {
    const query = new Date("2026-10-08T09:00:00");
    const trips = context.getUpcomingTrips(query, stop);
    assert.ok(trips.length > 0);
    assert.ok(trips.every((trip) => trip.boardingDate >= query));
    assert.ok(trips.every((trip) => context.formatDateTimeLocal(trip.boardingDate).slice(0, 10) === "2026-10-08"));
  }
});

test("2027 is explicitly pending when manually queried", () => {
  assert.equal(context.resolveCalendarDay(date("2027-01-01")), "unknown");
  assert.match(context.resolveDayProfile(date("2027-01-01")).label, /2027年节假日安排待更新/);
  const trips = context.getUpcomingTrips(date("2027-01-01"), "one");
  assert.ok(trips.length > 0);
  assert.ok(trips.every((trip) => /2027年节假日安排待更新/.test(trip.note)));
});

test("route two matches the supplied departures and separates the two destinations", () => {
  for (const day of ["2026-09-21", "2026-09-18", "2026-10-10"]) {
    for (const [stop, times, origin, destination] of [
      ["garden", ["07:05", "07:20", "14:00"], "garden", "three"],
      ["threeGarden", ["12:05", "17:35"], "three", "garden"],
    ]) {
      const trips = context.buildTripsForDate(date(day), stop).filter((trip) => trip.lineLabel === "2号线");
      assert.deepEqual(Array.from(trips, (trip) => trip.departureTime), times);
      assert.ok(trips.every((trip) => trip.lineLabel === "2号线" && trip.originStop === origin && trip.destinationStop === destination));
    }
    assert.ok(context.buildTripsForDate(date(day), "three").every((trip) => trip.destinationStop === "one" && trip.lineLabel !== "2号线"));
  }
  for (const day of ["2026-09-13", "2026-10-01"]) {
    for (const stop of ["garden", "threeGarden"]) assert.equal(context.buildTripsForDate(date(day), stop).filter((trip) => trip.lineLabel === "2号线").length, 0);
  }
});

test("garden-bound selection includes all trips towards campus one plus route two", () => {
  for (const day of ["2026-09-21", "2026-09-18", "2026-09-19", "2026-09-13", "2026-10-10"]) {
    const original = context.buildTripsForDate(date(day), "three");
    const combined = context.buildTripsForDate(date(day), "threeGarden");
    assert.deepEqual(combined.filter((trip) => trip.lineLabel !== "2号线"), original);
    assert.equal(combined.length, original.length + (context.isWeekday(date(day)) ? 2 : 0));
    for (const trip of combined) {
      const reminder = context.renderGardenDriverReminder(trip, "threeGarden");
      if (["2号线", "8号线"].includes(trip.lineLabel)) assert.equal(reminder, "");
      else assert.match(reminder, /乘车时请提醒司机科大佳园有下/);
      for (const stop of ["one", "three", "garden"]) assert.equal(context.renderGardenDriverReminder(trip, stop), "");
    }
  }
});

test("Saturday route two departs garden at 07:23, respecting holidays and makeup days", () => {
  const trips = context.buildTripsForDate(date("2026-09-19"), "garden");
  assert.equal(trips.length, 1);
  assert.equal(trips[0].lineLabel, "2号线");
  assert.equal(trips[0].departureTime, "07:23");
  assert.equal(trips[0].destinationStop, "three");
  assert.equal(context.getUpcomingTrips(new Date("2026-09-19T07:23:00"), "garden").length, 1);
  assert.equal(context.getUpcomingTrips(new Date("2026-09-19T07:24:00"), "garden").length, 0);
  assert.equal(context.buildTripsForDate(date("2026-10-03"), "garden").length, 0);
  assert.deepEqual(Array.from(context.buildTripsForDate(date("2026-10-10"), "garden"), (trip) => trip.departureTime), ["07:05", "07:20", "14:00"]);
  assert.equal(context.buildTripsForDate(date("2026-09-19"), "threeGarden").filter((trip) => trip.lineLabel === "2号线").length, 0);
});
