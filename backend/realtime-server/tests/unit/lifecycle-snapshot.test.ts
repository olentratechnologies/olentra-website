import { expect, test } from "bun:test";
import { createLifecycle } from "./lifecycle";
import type { Principal } from "./domain";

const account = (staffRole: string, permissions: string[]): Principal => ({ id: staffRole, role: "company", staffRole, permissions, name: "Staff", email: "staff@example.test", applicationId: null, sessionVersion: 1 });

function fixture() {
  const calls: { name: string; projection?: Record<string, unknown> }[] = [];
  const collection = (name: string) => ({
    find(_filter: unknown, options?: { projection?: Record<string, unknown> }) {
      calls.push({ name, projection: options?.projection });
      const cursor = {
        limit() { return cursor; }, sort() { return cursor; },
        async toArray() {
          if (name !== "projects") return [];
          return options?.projection ? [{ _id: "project", name: "Example", status: "In progress", progress: 50 }] : [{ _id: "project", name: "Example", team: ["intern"], description: "Private detail" }];
        },
      };
      return cursor;
    },
  });
  return { calls, lifecycle: createLifecycle({ outbox: { enqueue: async () => {}, enqueueMany: async () => {} }, collection: collection as any, transact: (async () => { throw new Error("Unexpected write"); }) as any }) };
}

test("summary-only staff do not query private workflow records", async () => {
  const { calls, lifecycle } = fixture();
  const result = await lifecycle.snapshot(account("viewer", ["overview.read", "projects.summary"]));
  // "applications" is only the list of test-account IDs, so test accounts stay out of real views.
  expect(calls.map(call => call.name)).toEqual(["applications", "projects"]);
  expect(calls.find(call => call.name === "projects")?.projection).toEqual({ _id: 1, name: 1, status: 1, progress: 1, dueOn: 1, program: 1 });
  expect(result.projects[0]).toEqual({ id: "project", name: "Example", status: "In progress", progress: 50 });
  expect(result.offers).toEqual([]); expect(result.onboarding).toEqual([]); expect(result.submissions).toEqual([]);
});

test("manager snapshot queries only authorized workflow collections", async () => {
  const { calls, lifecycle } = fixture();
  await lifecycle.snapshot(account("manager", ["interns.read", "projects.read", "tasks.read"]));
  expect(calls.map(call => call.name).sort()).toEqual(["applications", "interns", "projects", "tasks"]);
});

test("a mentor's snapshot asks only for their interns' projects and leaves other mentors' interns out of them", async () => {
  const projectFilters: any[] = [];
  const shared = { _id: "p1", name: "Shared", team: ["intern1", "intern2"], teamSources: { intern1: "TEAM-a", intern2: "TEAM-b" },
    links: [{ id: "L1", kind: "repository", url: "https://github.com/o/r", members: ["intern1", "intern2"], access: { intern1: { status: "granted" }, intern2: { status: "granted" } }, overrides: { intern2: { paused: true } } }] };
  const collection = (name: string) => ({
    find(filter: any) {
      if (name === "projects") projectFilters.push(filter);
      const cursor = {
        limit() { return cursor; }, sort() { return cursor; }, project() { return cursor; },
        async toArray() {
          if (name === "interns" && filter?.mentorId === "M1") return [{ applicationId: "intern1" }];
          return name === "projects" ? [shared] : [];
        },
      };
      return cursor;
    },
  });
  const lifecycle = createLifecycle({ outbox: { enqueue: async () => {}, enqueueMany: async () => {} }, collection: collection as any, transact: (async () => { throw new Error("Unexpected write"); }) as any });
  const result = await lifecycle.snapshot({ ...account("mentor", ["interns.read", "projects.read", "tasks.read"]), id: "M1" });
  expect(JSON.stringify(projectFilters[0])).toContain('"team":{"$in":["intern1"]}');
  const [project] = result.projects as any[];
  expect(project.team).toEqual(["intern1"]);
  expect(project.teamSources).toEqual({ intern1: "TEAM-a" });
  expect(project.links[0].members).toEqual(["intern1"]);
  expect(Object.keys(project.links[0].access)).toEqual(["intern1"]);
  expect(project.links[0].overrides).toEqual({});
});
