import test from "node:test";
import assert from "node:assert/strict";
import {
  ALL_BATCHES, batchLabel, batchParams, dashboardSection, describeScope, isBatchScoped, parseBatch, resolveBatch, scopeParams, scopeTrail, withBatchParam,
} from "../src/lib/intern/batch-scope.mjs";

test("a batch from the address bar or storage", () => {
  assert.equal(parseBatch(" Batch 2 "), "Batch 2");
  assert.equal(parseBatch("ALL"), ALL_BATCHES);
  assert.equal(parseBatch(""), null);
  assert.equal(parseBatch(null), null);
  assert.equal(parseBatch(7), null);
});

test("the batch shown: the one asked for if it exists, else the current one", () => {
  const known = ["Batch 1", "Batch 2"];
  assert.equal(resolveBatch("Batch 1", { current: "Batch 2", known }), "Batch 1");
  assert.equal(resolveBatch("Batch 9", { current: "Batch 2", known }), "Batch 2");
  assert.equal(resolveBatch(null, { current: "Batch 2", known }), "Batch 2");
  assert.equal(resolveBatch("all", { current: "Batch 2", known }), ALL_BATCHES);
  // Before the list loads a shared link's batch is kept.
  assert.equal(resolveBatch("Batch 9", { current: "Batch 2", known: [] }), "Batch 9");
  // No current batch configured: everything.
  assert.equal(resolveBatch(null, { current: "", known: [] }), ALL_BATCHES);
});

test("list params cover both levels, and leave out 'all'", () => {
  assert.deepEqual(batchParams("Batch 1"), { batch: "Batch 1" });
  assert.deepEqual(batchParams(ALL_BATCHES), {});
  assert.deepEqual(batchParams(null), {});
  assert.deepEqual(scopeParams({ batch: "Batch 1", schedule: "part_time" }), { batch: "Batch 1", schedule: "part_time" });
  assert.deepEqual(scopeParams({ batch: ALL_BATCHES, schedule: "all" }), {});
  assert.deepEqual(scopeParams(), {});
});

test("the scope in words, widest first", () => {
  assert.equal(batchLabel("Batch 2"), "Batch 2");
  assert.equal(batchLabel(ALL_BATCHES), "All batches");
  assert.equal(describeScope({ batch: "Batch 2", schedule: "full_time" }), "Batch 2 · Full-time");
  assert.equal(describeScope({ batch: ALL_BATCHES, schedule: "part_time" }), "All batches · Part-time");
  assert.equal(describeScope({ batch: "Batch 2", schedule: "all" }), "Batch 2");
  assert.deepEqual(scopeTrail({ batch: "Batch 1", schedule: "full_time", role: " Software Engineer " }), ["Batch 1", "Full-time", "Software Engineer"]);
  assert.deepEqual(scopeTrail({ batch: ALL_BATCHES }), []);
});

test("which pages follow the top-bar batch", () => {
  assert.equal(dashboardSection("/intern/dashboard"), "");
  assert.equal(dashboardSection("/intern/dashboard/offers?schedule=full_time"), "offers");
  assert.equal(dashboardSection("/intern/portal/projects"), null);
  assert.equal(isBatchScoped("/intern/dashboard"), true);
  assert.equal(isBatchScoped("/intern/dashboard/applications/APP-1"), true);
  assert.equal(isBatchScoped("/intern/dashboard/teams/T-1"), true);
  for (const page of ["settings", "roles", "staff", "custom-email"]) assert.equal(isBatchScoped(`/intern/dashboard/${page}`), false, page);
});

test("the address keeps the batch, except the current one", () => {
  assert.equal(withBatchParam("/intern/dashboard/offers?schedule=full_time", "Batch 1", "Batch 2"), "/intern/dashboard/offers?schedule=full_time&batch=Batch+1");
  assert.equal(withBatchParam("/intern/dashboard/offers?batch=Batch+1", "Batch 2", "Batch 2"), "/intern/dashboard/offers");
  assert.equal(withBatchParam("/intern/dashboard/interns", ALL_BATCHES, "Batch 2"), "/intern/dashboard/interns?batch=all");
});
