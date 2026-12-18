import test from "node:test";
import assert from "node:assert/strict";
import {
  CLOSED, DEFAULT_STATE, EXPORT_COLUMNS, acceptanceRate, agreementItems, clearedFilters, deadlineInfo, deliveryTally, exportRow, filterChips, letterDetails, listParams,
  lookupParams, money, offerTiles, outsideNotice, parseOfferId, pickListing, readListState, resolveOffer, searchItems, statusTabs, termsInfo, termsLabel, termsTile,
  typeItems, writeListState,
} from "../src/lib/intern/offers-model.mjs";

test("the list state round-trips through the address bar and keeps the schedule", () => {
  const state = { ...DEFAULT_STATE, status: "closed", type: "instant", search: "pillai", sort: "start", current: true, page: 3, size: 50, offer: "OL-1:v2" };
  const query = writeListState(state, "?schedule=part_time");
  assert.match(query, /schedule=part_time/);
  assert.match(query, /current=1/);
  assert.deepEqual(readListState(query), state);
  // Defaults stay out of the address bar.
  assert.equal(writeListState(DEFAULT_STATE, "?schedule=full_time"), "?schedule=full_time");
  assert.equal(writeListState(DEFAULT_STATE), "");
});

test("bad address-bar values fall back to the defaults", () => {
  const state = readListState("?status=Lost&type=gift&sort=random&size=7&page=-2&current=nope");
  assert.deepEqual(state, { ...DEFAULT_STATE });
  assert.equal(readListState(`?q=${"x".repeat(400)}`).search.length, 120);
});

test("request parameters match what the page has always sent", () => {
  assert.deepEqual(listParams({ ...DEFAULT_STATE }, "all", ""), { search: "", sort: "newest", currentOnly: false });
  const closed = listParams({ ...DEFAULT_STATE, status: "closed", type: "direct", current: true, sort: "name" }, "full_time", "neha");
  assert.deepEqual(closed, { schedule: "full_time", search: "neha", status: CLOSED, type: "direct", sort: "name", currentOnly: true });
  assert.equal(listParams({ ...DEFAULT_STATE, status: "Accepted" }, "part_time", "").status, "Accepted");
});

test("chips name each filter in use and clear only that filter", () => {
  const chips = filterChips({ ...DEFAULT_STATE, search: " ravi ", status: "Open", type: "formal", current: true });
  assert.deepEqual(chips.map((chip) => chip.label), ["“ravi”", "Awaiting answer", "Formal offer", "Current versions only"]);
  assert.deepEqual(chips[1].patch, { status: "all" });
  assert.equal(filterChips({ ...DEFAULT_STATE, status: "closed" })[0].label, "Declined or expired");
  assert.deepEqual(filterChips({ ...DEFAULT_STATE }), []);
  const cleared = { ...DEFAULT_STATE, sort: "name", size: 100, ...clearedFilters() };
  assert.equal(cleared.sort, "name");
  assert.equal(cleared.size, 100);
  assert.deepEqual(filterChips(cleared), []);
});

test("tabs, types and tiles add up from the counts", () => {
  const counts = { all: 34, statuses: { Open: 6, Accepted: 21, Declined: 1, Expired: 2, Withdrawn: 2, Superseded: 2 }, types: { formal: 26, instant: 7, direct: 1 } };
  const tabs = statusTabs(counts);
  assert.equal(tabs[0].count, 34);
  assert.equal(tabs.find((tab) => tab.value === "Superseded").count, 2);
  assert.equal(statusTabs(null)[0].count, undefined, "no counts yet: no numbers rather than zeros");
  assert.deepEqual(typeItems(counts).map((item) => [item.value, item.count]), [["all", 34], ["formal", 26], ["instant", 7], ["direct", 1]]);
  const tiles = offerTiles(counts.statuses, counts.all);
  assert.deepEqual(tiles.map((tile) => tile.value), [34, 6, 21, 3, 88]);
  assert.equal(tiles[3].footnote, "1 declined · 2 expired");
  assert.equal(tiles[4].filter, undefined, "the rate tile isn't a filter");
  assert.equal(tiles[0].footnote, "incl. 2 replaced versions");
});

test("acceptance rate leaves out offers that are still waiting, withdrawn or replaced", () => {
  assert.equal(acceptanceRate({ Accepted: 3, Declined: 1 }), 75);
  assert.equal(acceptanceRate({ Open: 9, Withdrawn: 2, Superseded: 4 }), null);
  assert.equal(acceptanceRate({}), null);
  const tiles = offerTiles({}, 0);
  assert.equal(tiles[4].empty, true);
  assert.equal(tiles[1].footnote, null, "no share of nothing");
});

test("deadlines show the time left, and turn urgent near the end", () => {
  const now = Date.parse("2026-12-07T10:00:00Z");
  const open = (hours) => deadlineInfo({ status: "Open", expiresOn: new Date(now + hours * 3_600_000).toISOString() }, now);
  assert.deepEqual([open(0.4).label, open(0.4).tone], ["Less than 1 h left", "danger"]);
  assert.deepEqual([open(20).label, open(20).tone], ["20 h left", "danger"]);
  assert.deepEqual([open(47.9).label, open(47.9).tone], ["47 h left", "warning"]);
  assert.deepEqual([open(100).label, open(100).tone], ["4 days left", "neutral"]);
  assert.equal(deadlineInfo({ status: "Open" }, now).label, "No deadline");
  // Extended offers keep their old date on the row; it isn't shown as a countdown.
  const extended = deadlineInfo({ status: "Open", expiresOn: "2026-12-04T10:00:00Z" }, now, now - 60_000);
  assert.deepEqual(extended, { at: null, label: "Deadline extended", tone: "neutral", stale: true });
  // A deadline that passes after the list loaded has really closed.
  const closing = deadlineInfo({ status: "Open", expiresOn: new Date(now - 60_000).toISOString() }, now, now - 3_600_000);
  assert.deepEqual([closing.label, closing.tone], ["Deadline passed", "danger"]);
  assert.deepEqual(deadlineInfo({ status: "Expired", expiresOn: "2026-12-01T00:00:00Z" }, now), { at: "2026-12-01T00:00:00Z", label: "Expired unanswered", tone: "warning" });
  assert.deepEqual(deadlineInfo({ status: "Accepted", decidedOn: "2026-12-02T00:00:00Z" }, now), { at: "2026-12-02T00:00:00Z", label: "Accepted", tone: "green" });
  assert.equal(deadlineInfo({ status: "Superseded" }, now).label, "Replaced");
});

test("letters and exports carry the offer's own version and dates", () => {
  const row = { id: "A:v2", applicationId: "A", version: 2, current: true, type: "instant", status: "Open", name: "Asha", email: "a@example.com", college: "IIT", program: "SE", scheduleId: "part_time", startOn: "2026-12-14", endOn: "2027-01-13", durationLabel: "1 calendar month", stipend: 5000, stipendPeriod: "month", sentOn: "2026-12-05T10:00:00Z", issueDate: null, expiresOn: "2026-12-09T10:00:00Z", decidedOn: null };
  assert.equal(letterDetails(row).offerVersion, 2);
  assert.equal(letterDetails(row).issueDate, row.sentOn, "falls back to the sent date");
  const exported = exportRow(row);
  assert.equal(exported.length, EXPORT_COLUMNS.length);
  assert.deepEqual(exported.slice(3, 8), ["Part-time", "Instant offer", 2, "Yes", "Open"]);
  assert.equal(money(5000, "month"), "₹5,000/mo");
  assert.equal(money(0, "month"), "Unpaid");
});

test("delivery tallies and checklist search", () => {
  const items = [{ name: "Asha Rao", email: "asha@example.com", delivery: { status: "failed" } }, { name: "Ravi", email: "ravi@example.com", delivery: { status: "queued" } }, { name: "Meena", email: "m@example.com", program: "Design", delivery: null }];
  assert.deepEqual(deliveryTally(items), { counts: { failed: 1, queued: 1 }, inFlight: true });
  assert.deepEqual(deliveryTally([]), { counts: {}, inFlight: false });
  assert.deepEqual(searchItems(items, "  RAO ").map((item) => item.name), ["Asha Rao"]);
  assert.equal(searchItems(items, "design").length, 0);
  assert.equal(searchItems(items, "design", ["program"]).length, 1);
  assert.equal(searchItems(items, "").length, 3);
});

test("offer IDs from links are checked before anything is looked up", () => {
  assert.deepEqual(parseOfferId("OL-CTRL-FT-01:v2"), { applicationId: "OL-CTRL-FT-01", version: 2 });
  for (const bad of ["", "OL-1", "OL-1:v", "OL-1:vx", ":v1", "OL 1:v1", "a:b:v1", null, undefined, `${"x".repeat(101)}:v1`]) assert.equal(parseOfferId(bad), null, String(bad));
});

test("the panel's lookup stays inside the chosen schedule and needs an exact ID", () => {
  assert.deepEqual(lookupParams("OL-1", "part_time"), { schedule: "part_time", search: "OL-1", pageSize: 100, sort: "newest" });
  assert.deepEqual(lookupParams("OL-1", "all"), { search: "OL-1", pageSize: 100, sort: "newest" });
  assert.deepEqual(lookupParams("OL-1", "all", "Batch 2"), { batch: "Batch 2", search: "OL-1", pageSize: 100, sort: "newest" });
  assert.equal(listParams({ ...DEFAULT_STATE }, "full_time", "", "Batch 2").batch, "Batch 2");
  assert.ok(!("batch" in listParams({ ...DEFAULT_STATE }, "full_time", "", "all")));
  const otherBatch = outsideNotice("full_time", { name: "Neha", batch: "Batch 1", scheduleId: "full_time" }, { batch: "Batch 2" });
  assert.match(otherBatch.message, /in Batch 1, so it wasn’t opened in Batch 2/);
  assert.deepEqual(otherBatch.batch, { name: "Batch 1", label: "Open it in Batch 1" });
  const items = [
    { id: "OL-1:v1", applicationId: "OL-1", version: 1 },
    { id: "OL-10:v1", applicationId: "OL-10", version: 1 }, // the search also matches this one
    { id: "OL-1:v2", applicationId: "OL-1", version: 2 },
  ];
  const found = resolveOffer(items, "OL-1:v1");
  assert.equal(found.row.id, "OL-1:v1");
  assert.deepEqual(found.versions.map((row) => row.id), ["OL-1:v2", "OL-1:v1"]);
  assert.equal(resolveOffer(items, "OL-1:v9").row, null);
  assert.equal(resolveOffer(items, "OL-10:v1").versions.length, 1);
  assert.deepEqual(resolveOffer(undefined, "OL-1:v1"), { row: null, versions: [] });
  assert.deepEqual(resolveOffer(items, "nonsense"), { row: null, versions: [] });
});

test("a link outside the schedule says where the offer is", () => {
  const partTime = outsideNotice("full_time", { name: "Dev Mehta", scheduleId: "part_time" });
  assert.equal(partTime.message, "Dev Mehta’s offer is part-time, so it wasn’t opened in full-time offers.");
  assert.deepEqual(partTime.open, { view: "part_time", label: "Open it in Part-time offers" });
  assert.deepEqual(outsideNotice("part_time", { name: "X", scheduleId: "" }).open, { view: "all", label: "Open it in All offers" });
  const missing = outsideNotice("all", null);
  assert.match(missing.message, /wasn’t found in these offers.*Test mode/);
  assert.equal(missing.open, undefined);
  assert.match(outsideNotice("full_time", null, { testMode: true }).message, /real records rather than Test mode/);
});

test("results from another scope are never shown; same-scope leftovers are marked stale", () => {
  const last = { scope: "admin|test|full_time", data: { items: [1] } };
  assert.deepEqual(pickListing({ items: [2] }, last, "admin|test|full_time"), { data: { items: [2] }, stale: false });
  assert.deepEqual(pickListing(undefined, last, "admin|test|full_time"), { data: { items: [1] }, stale: true });
  assert.deepEqual(pickListing(undefined, last, "admin|real|full_time"), { data: null, stale: false });
  assert.deepEqual(pickListing(undefined, null, "x"), { data: null, stale: false });
});

const terms = { profile: "extended", version: "1.0", digest: "d-ext", issuer: "Example", effectiveDate: "2026-01-01" };
const receipt = { acceptedAt: "2026-12-02T04:30:00.123Z", typedName: "Asha", method: "portal", policyVersion: "1.0", digest: "d-ext", version: 2 };

test("the terms filter lives in the address bar, the request, the chips and Clear all", () => {
  const state = { ...DEFAULT_STATE, agreement: "confirmation-due" };
  const query = writeListState(state);
  assert.equal(query, "?terms=confirmation-due");
  assert.deepEqual(readListState(query), state);
  assert.equal(readListState("?terms=whatever").agreement, "all");
  assert.equal(listParams(state, "all", "").agreement, "confirmation-due");
  assert.equal(listParams({ ...DEFAULT_STATE, agreement: "revision-pending" }, "all", "").agreement, "revision-pending");
  assert.ok(!("agreement" in listParams({ ...DEFAULT_STATE }, "all", "")));
  const chips = filterChips({ ...state, type: "direct", current: true });
  assert.deepEqual(chips.map((chip) => chip.label), ["Direct enrolment", "Needs confirmation", "Current versions only"]);
  assert.deepEqual(chips[1].patch, { agreement: "all" });
  assert.equal(filterChips({ ...DEFAULT_STATE, agreement: "revision-pending" })[0].label, "New terms pending");
  assert.deepEqual(filterChips({ ...state, ...clearedFilters() }), []);
});

test("the needs-confirmation tile and terms menu count from the agreement totals", () => {
  const counts = { agreements: { "confirmation-due": 3, "revision-pending": 1 } };
  assert.deepEqual(agreementItems(counts).map((item) => [item.value, item.count]), [["all", undefined], ["confirmation-due", 3], ["revision-pending", 1]]);
  assert.equal(agreementItems(null)[1].count, undefined, "no counts yet: no numbers rather than zeros");
  const tile = termsTile(counts.agreements);
  assert.deepEqual([tile.agreement, tile.label, tile.value, tile.tone, tile.footnote], ["confirmation-due", "Needs confirmation", 3, "warning", "1 revision with new terms"]);
  assert.equal(tile.filter, undefined, "it filters on terms, not status");
  assert.deepEqual([termsTile({}).value, termsTile({}).tone, termsTile({}).footnote], [0, "green", "all accepted terms confirmed"]);
  assert.equal(termsTile({ "confirmation-due": 2 }).footnote, "accepted, terms not confirmed");
  assert.equal(termsTile(undefined).value, 0);
});

test("the terms column names the edition and whether this version was confirmed", () => {
  const row = { version: 2, status: "Accepted", policy: terms };
  assert.equal(termsLabel(row), "Extended · v1.0");
  assert.equal(termsLabel({ policy: { ...terms, profile: "standard" } }), "Standard · v1.0");
  assert.equal(termsLabel({}), "Legacy");
  assert.deepEqual(termsInfo({ ...row, policyAcceptance: receipt }), { label: "Extended · v1.0", state: "confirmed", stateLabel: "Confirmed", tone: "green", at: receipt.acceptedAt });
  // A receipt for another version or edition isn't this version's confirmation.
  assert.equal(termsInfo({ ...row, version: 3, policyAcceptance: receipt }).state, "unconfirmed");
  assert.equal(termsInfo({ ...row, policy: { ...terms, digest: "d-new" }, policyAcceptance: receipt }).state, "unconfirmed");
  // The server marks the one row that needs renewed consent.
  assert.deepEqual([termsInfo({ ...row, agreement: "confirmation-due" }).state, termsInfo({ ...row, agreement: "confirmation-due" }).stateLabel], ["due", "Confirmation due"]);
  assert.equal(termsInfo({ ...row, status: "Open", agreement: "revision-pending" }).state, "new-terms");
  assert.equal(termsInfo({ ...row, status: "Open" }).stateLabel, "Not confirmed");
  assert.equal(termsInfo({ version: 1, status: "Accepted" }).state, "legacy");
});

test("exports carry the policy edition and the intern's confirmation of it", () => {
  const base = { id: "A:v2", applicationId: "A", version: 2, current: true, type: "formal", status: "Accepted", name: "Asha", email: "a@example.com", scheduleId: "", stipend: 0, stipendPeriod: "month" };
  assert.deepEqual(EXPORT_COLUMNS.slice(-5), ["Policy profile", "Policy version", "Policy digest", "Terms confirmed (UTC)", "Confirmation method"]);
  const confirmed = exportRow({ ...base, policy: terms, policyAcceptance: receipt });
  assert.equal(confirmed.length, EXPORT_COLUMNS.length);
  assert.deepEqual(confirmed.slice(-5), ["Extended", "1.0", "d-ext", "2026-12-02 04:30:00", "Intern portal (typed name)"]);
  assert.deepEqual(exportRow({ ...base, policy: terms }).slice(-5), ["Extended", "1.0", "d-ext", "", ""]);
  assert.deepEqual(exportRow({ ...base, policy: terms, policyAcceptance: { ...receipt, version: 1 } }).slice(-2), ["", ""], "an earlier version's receipt isn't exported as this one's");
  assert.deepEqual(exportRow({ ...base, policy: terms, policyAcceptance: { ...receipt, acceptedAt: "nope", method: "kiosk" } }).slice(-2), ["", "kiosk"]);
  assert.deepEqual(exportRow(base).slice(-5), ["Legacy", "", "", "", ""]);
});
