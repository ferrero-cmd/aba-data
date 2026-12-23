// node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { abcBehaviors, abcOptions, eventBehaviors, migrateStars, orderOptions, sortByUsage, usageCounts } from "../js/model.js";
import { eventsByPeriod, periodAt, periodExposure, rawTable } from "../js/summary.js";
import { graphData } from "../js/xlsxcharts.js";

const T0 = Date.UTC(2026, 10, 2, 14, 0, 0);
const DAY = 86400000;
const ev = (k, e, more = {}) => ({ k, e, t: T0 + e, ...more });
const ses = (id, day, trackers, extra = {}) => ({
  id, clientId: "c", status: "done", startedAt: T0 + day * DAY, endedAt: T0 + day * DAY + 600000,
  segments: [{ s: T0 + day * DAY, e: T0 + day * DAY + 600000 }], trackers, ...extra,
});

test("ABC behaviors: own list, else the target's own name", () => {
  assert.deepEqual(abcBehaviors({ name: "ABC", config: { behaviors: [" Elopement", "Aggression", "Elopement", ""] } }), ["Elopement", "Aggression"]);
  assert.deepEqual(abcBehaviors({ name: "Elopement", config: {} }), ["Elopement"]);
});

test("ABC events: multiple behaviors kept, old events fall back to b", () => {
  assert.deepEqual(eventBehaviors({ b: "Elopement + Aggression", bs: ["Elopement", "Aggression"] }), ["Elopement", "Aggression"]);
  assert.deepEqual(eventBehaviors({ b: "Elopement" }), ["Elopement"]);
  assert.deepEqual(eventBehaviors({ b: "" }), []);
});

test("starred options come first, list order kept", () => {
  assert.deepEqual(orderOptions(["a", "b", "c", "d"], ["c", "a"]), ["a", "c", "b", "d"]);
});

test("old stars fold into the list order once and are dropped", () => {
  const settings = { abcA: ["x", "y", "z"], abcC: ["p", "q"], abcStar: { a: ["z"], c: ["q"] } };
  const client = { abc: { a: ["m", "n"], c: ["r"], star: { a: ["n"], c: [] } } };
  assert.equal(migrateStars(settings, client), true);
  assert.deepEqual([settings.abcA, settings.abcC, settings.abcStar], [["z", "x", "y"], ["q", "p"], undefined]);
  assert.deepEqual([client.abc.a, client.abc.star], [["n", "m"], undefined]);
  assert.equal(migrateStars(settings, client), false);
  assert.equal(migrateStars(settings, { abc: null }), false);
});

test("client lists override the global lists", () => {
  const settings = { abcA: ["x", "y"], abcC: ["p", "q"], abcStar: { a: ["y"], c: [] } };
  assert.deepEqual(abcOptions(settings, null), { a: ["y", "x"], c: ["p", "q"] });
  const client = { abc: { a: ["m", "n"], c: ["r"], star: { a: ["n"], c: [] } } };
  assert.deepEqual(abcOptions(settings, client), { a: ["n", "m"], c: ["r"] });
});

test("usage counts and one-off sort by most used", () => {
  const abc = { type: "abc", events: [ev("abc", 1, { a: "Transition", c: "Break given" }), ev("abc", 2, { a: "Waiting", c: "Break given" }), ev("abc", 3, { a: "Waiting" })] };
  const counts = usageCounts([{ trackers: [abc] }], "a");
  assert.equal(counts.get("Waiting"), 2);
  assert.deepEqual(sortByUsage(["Demand", "Transition", "Waiting"], counts), ["Waiting", "Transition", "Demand"]);
  // "= function" suffixes are matched by label
  assert.equal(usageCounts([{ trackers: [abc] }], "c").get("Break given"), 2);
  assert.deepEqual(sortByUsage(["Ignored = automatic", "Break given = escape"], usageCounts([{ trackers: [abc] }], "c")), ["Break given = escape", "Ignored = automatic"]);
});

test("periods: lookup, exposure, per-period counts and Period column", () => {
  const tr = { type: "frequency", name: "Elopement", events: [ev("tap", 1000, { p: "Math" }), ev("tap", 400000, { p: "Recess" }), ev("tap", 500000, { p: "Recess" })] };
  const s = ses("s1", 0, [tr], { periodLog: [{ e: 0, name: "Math" }, { e: 300000, name: "Recess" }] });
  assert.equal(periodAt(s, 100), "Math");
  assert.equal(periodAt(s, 300000), "Recess");
  assert.deepEqual(periodExposure(s), { Math: 300000, Recess: 300000 });
  assert.deepEqual(eventsByPeriod(tr, s), { Math: 1, Recess: 2 });
  const t = rawTable(tr, s);
  assert.deepEqual(t.columns, ["#", "Time", "Session time", "Period", "Seconds since previous (IRT)"]);
  assert.equal(t.rows[1][3], "Recess");
  // No period log → no Period column
  assert.ok(!rawTable(tr, ses("s2", 0, [tr])).columns.includes("Period"));
});

test("graph data: every session to date, split by phase, phase line between sessions", () => {
  const freq = (n) => ({ targetId: "t1", name: "Elopement", type: "frequency", config: {}, events: Array.from({ length: n }, (_, i) => ev("tap", i * 1000)) });
  const all = [ses("a", 0, [freq(2)]), ses("b", 1, [freq(4)]), ses("c", 3, [freq(1)]), ses("d", 4, [freq(3)]), ses("later", 9, [freq(9)])];
  const d3 = new Date(T0 + 3 * DAY);
  const iso = `${d3.getFullYear()}-${String(d3.getMonth() + 1).padStart(2, "0")}-${String(d3.getDate()).padStart(2, "0")}`;
  const client = { targets: [{ id: "t1", name: "Elopement", type: "frequency" }], phases: [{ id: "p", name: "Token board", date: iso, targetIds: [] }] };
  const [b] = graphData(client, [all[3]], all);
  assert.equal(b.rows.length, 4); // "later" is after the exported session
  assert.deepEqual(b.rows.map((r) => r.seg), [0, 0, 1, 1]);
  assert.deepEqual(b.segments.map((x) => x.name), ["Before Token board", "Token board"]);
  assert.deepEqual(b.phaseLines, [{ name: "Token board", x: 2.5 }]);
  assert.deepEqual(b.rows.map((r) => r.inFile), [false, false, false, true]);
  assert.equal(b.rows[1].vals.rateHr, 24); // 4 taps in 10 min
});

test("restoring settings: newer record wins, older backups fill in defaults only", async () => {
  const { mergeSettings } = await import("../js/db.js");
  const { defaultSettings } = await import("../js/model.js");
  const fresh = { ...defaultSettings(), sort: "az" }; // new phone: only the sort was changed
  const backup = { ...defaultSettings(), abcA: ["Custom A"], observer: "Amanda", sort: "recent" };
  const m = mergeSettings(fresh, backup);
  assert.deepEqual([m.abcA, m.observer, m.sort], [["Custom A"], "Amanda", "az"]);
  // Phone already customised: an undated backup doesn't overwrite what was changed here.
  const kept = mergeSettings({ ...defaultSettings(), abcA: ["Mine"], observer: "Bea" }, backup);
  assert.deepEqual([kept.abcA, kept.observer, kept.sort], [["Mine"], "Bea", "recent"]);
  assert.equal(mergeSettings({ ...backup }, backup), null);
  // A newer dated backup wins.
  assert.deepEqual(mergeSettings({ ...defaultSettings(), abcA: ["Mine"], updatedAt: 5 }, { ...backup, updatedAt: 9 }).abcA, ["Custom A"]);
  assert.equal(mergeSettings(null, backup).id, "main");
});

test("restore leaves out things deleted on this phone after their last change", async () => {
  const { wasDeleted } = await import("../js/db.js");
  const deleted = { a: 2000 };
  assert.equal(wasDeleted(deleted, { id: "a", updatedAt: 1500 }), true);
  assert.equal(wasDeleted(deleted, { id: "a", updatedAt: 2500 }), false); // changed later elsewhere: keep it
  assert.equal(wasDeleted(deleted, { id: "b", updatedAt: 1 }), false);
});

test("backup reminder: only when there's unsaved data and it's been a while", async () => {
  const { backupDue } = await import("../js/model.js");
  const DAY = 86400000;
  const now = Date.UTC(2026, 11, 7);
  const done = (n, ageDays, updatedAgo = ageDays) => Array.from({ length: n }, (_, i) => ({ status: "done", startedAt: now - ageDays * DAY - i, updatedAt: now - updatedAgo * DAY }));
  assert.equal(backupDue({}, [], [], now), false); // nothing to lose
  assert.equal(backupDue({}, done(2, 1), [], now), false); // brand new user
  assert.equal(backupDue({}, done(3, 1), [], now), true); // never backed up, 3 sessions
  assert.equal(backupDue({}, done(1, 8), [], now), true); // never backed up, a week in
  assert.equal(backupDue({ lastBackupAt: now - 20 * DAY }, done(5, 30, 25), [], now), false); // nothing new since
  assert.equal(backupDue({ lastBackupAt: now - 20 * DAY }, done(5, 2), [], now), true);
  assert.equal(backupDue({ lastBackupAt: now - 5 * DAY }, done(5, 2), [], now), false); // recent enough
  assert.equal(backupDue({ lastBackupAt: now - 20 * DAY, backupSnoozeUntil: now + DAY }, done(5, 2), [], now), false); // Later
});

test("session timer: length comes from the intervals only when every target has a set number", async () => {
  const { intervalsLength, fmtLength } = await import("../js/model.js");
  const iv = (intervalSec, intervalCount) => ({ type: "mts", config: { intervalSec, intervalCount } });
  assert.equal(intervalsLength([iv(15, 40), iv(60, 5)]), 600000); // the longest
  assert.equal(intervalsLength([iv(15, 40), iv(60, 0)]), null);
  assert.equal(intervalsLength([iv(15, 40), { type: "frequency", config: {} }]), null);
  assert.equal(intervalsLength([]), null);
  assert.deepEqual([1800000, 3600000, 7200000, 5400000, 200000].map(fmtLength), ["30 min", "1 hour", "2 hours", "1 h 30 min", "3:20"]);
});

test("session timer: when the time ran out, skipping pauses, and what counts as recorded after it", async () => {
  const { wallAt, recordedAfter } = await import("../js/model.js");
  const s = { segments: [{ s: 1000, e: 11000 }, { s: 50000 }], trackers: [] };
  assert.equal(wallAt(s, 10000, 90000), 11000);
  assert.equal(wallAt(s, 15000, 90000), 55000);
  assert.equal(wallAt(s, 15000, 52000), null);
  const after = (tr, extra = {}) => recordedAfter({ trackers: [{ events: [], iv: {}, config: { intervalSec: 10 }, ...tr }], ...extra }, 60000);
  assert.equal(after({ type: "frequency", events: [ev("tap", 60000)] }), false);
  assert.equal(after({ type: "frequency", events: [ev("tap", 60001)] }), true);
  assert.equal(after({ type: "dbr", events: [ev("dbr", 70000)] }), false);
  assert.equal(after({ type: "mts", iv: { 5: 1 } }), false); // answer to the last interval, tapped after time
  assert.equal(after({ type: "mts", iv: { 6: 1 } }), true);
  assert.equal(after({ type: "pir", iv: { 5: 1 } }), false);
  assert.equal(after({ type: "pir", iv: { 6: 1 } }), true);
  assert.equal(after({ type: "frequency" }, { periodLog: [{ e: 61000, name: "Math" }] }), true);
});
