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
const stops = ["one", "three"];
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
    for (const stop of stops) assert.ok(context.buildTripsForDate(date(value), stop).length > 0);
  }
});

test("upcoming trips skip holidays and resume on the correct day", () => {
  for (const stop of stops) {
    for (const [query, expected] of [["2026-02-15", "2026-02-24"], ["2026-09-25", "2026-09-28"], ["2026-10-01", "2026-10-08"]]) {
      const trips = context.getUpcomingTrips(date(query), stop);
      assert.equal(trips.length, 6);
      assert.equal(context.formatDateTimeLocal(trips[0].boardingDate).slice(0, 10), expected);
      assert.ok(trips.every((trip) => context.resolveCalendarDay(trip.boardingDate) !== "holiday"));
    }
  }
});

test("2027 is explicitly pending, including results crossing the year boundary", () => {
  assert.equal(context.resolveCalendarDay(date("2027-01-01")), "unknown");
  assert.match(context.resolveDayProfile(date("2027-01-01")).label, /2027年节假日安排待更新/);
  const trips = context.getUpcomingTrips(new Date("2026-12-31T23:59:00"), "one");
  assert.ok(trips.length > 0);
  assert.ok(trips.every((trip) => /2027年节假日安排待更新/.test(trip.note)));
});
