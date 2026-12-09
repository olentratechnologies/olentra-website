import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { PortalError, type Portal } from "./portal";

export const SERVER_NAME = "olentra-internship-portal";
export const SERVER_VERSION = "1.1.0";

/** Sent to every client on connect; agents read it before using the tools. */
export const SERVER_INSTRUCTIONS = `Olentra internship portal: write reusable real-world projects for the intern project library.

How it works:
- You add projects to a library. Staff review each one in the portal, then the portal matches approved projects to suitable interns by skills and creates their tasks. You never pick interns.

How to work:
1. Call get_program_context first: your internship roles and their length, today's date (Asia/Kolkata), the skill list (use these slugs only), limits, and demand: interns without work, joiners coming soon, and idle interns' skills the library doesn't cover yet.
2. Call list_library and list_recent_projects so new projects don't repeat existing ones.
3. Build where demand shows gaps. Call submit_library_projects with one entry per project:
   - required and nice-to-have skills from the skill list;
   - solo, or team with a team size;
   - which schedules it suits;
   - durationDays within the role's internship length;
   - tasks with dayOffset = days after the project starts.
   Give each project a stable externalRef; sending it again returns the existing project.
4. Later, call list_library to see what staff approved or rejected. A rejection has a reason: use it, then resubmit with the same externalRef.

Project requests (one intern, chosen by staff):
- Staff can ask for a project for one intern who has no work. Call list_project_requests: each request has an anonymised brief (role, skills, schedule, days left, the exact length) and either the category staff chose with its lead, or a list to choose from.
- Report progress with update_project_request: routed (the Director gave it to a lead), researching (the lead is researching), writing (the Planner is writing), or failed with a reason.
- The Planner submits exactly one solo project with submit_library_projects, durationDays equal to the request's lengthDays, skills from the brief, and requestId set to the request's id. Staff then review it and assign it to that intern.

Rules:
- Never give interns access to Olentra's own website, portals or internal systems, and never ask for passwords or keys.
- Links may only be documents, designs, boards or references (kind docs, design, board or other).`;

const id = z.string().min(1).max(80);
const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const skill = z.string().regex(/^[a-z0-9-]{1,60}$/, "Use a skill slug from get_program_context.");

const task = z.object({
  title: z.string().min(3).max(200).describe("What to do, as a short imperative title."),
  description: z.string().min(1).max(5000).describe("Clear instructions, the expected deliverable and how it will be reviewed."),
  dayOffset: z.number().int().min(1).max(120).describe("Due this many days after the project starts (1..durationDays)."),
  required: z.boolean().optional().describe("Whether the task counts toward completing the internship. Default true."),
  reminderAfterDays: z.number().int().min(1).max(30).nullable().optional().describe("Days after assignment to remind the intern if they haven't started; null turns reminders off. Default 1."),
});
const libraryProject = z.object({
  requestId: z.string().regex(/^PRQ-[0-9a-f-]{36}$/, "Use a request id from list_project_requests.").optional().describe("Only when this project answers a project request: the request's id. The project must then be solo and run exactly the request's lengthDays."),
  externalRef: z.string().min(1).max(80).describe("Your own stable ID for this project (for example a task ID like OLE-24). Re-sending it returns the same project."),
  programIds: z.array(id).min(1).max(10).describe("Internship role IDs from get_program_context."),
  title: z.string().min(3).max(200).describe("Project name interns will see."),
  summary: z.string().min(12).max(5000).describe("What the project is, why it matters to Olentra, and what interns will deliver."),
  plan: z.string().max(100_000).optional().describe("Full project plan in Markdown: goals, milestones, deliverables, resources, how success is measured."),
  category: z.string().max(60).optional().describe("Your category for this project, for example AI Product Studio."),
  skills: z.object({ required: z.array(skill).max(8), nice: z.array(skill).max(8).optional() }).describe("Skill slugs from the skill list: what an intern needs, and what helps."),
  level: z.enum(["beginner", "intermediate", "advanced"]).optional(),
  mode: z.enum(["solo", "team"]).optional().describe("solo (default) or team."),
  teamSize: z.object({ min: z.number().int().min(2).max(8), max: z.number().int().min(2).max(8) }).optional().describe("For team projects."),
  schedules: z.array(z.enum(["full_time", "part_time"])).min(1).max(2).optional().describe("Which interns it suits. Default both."),
  hoursPerWeek: z.number().int().min(2).max(60).optional(),
  durationDays: z.number().int().min(7).max(120).describe("How long the project runs; within the role's internship length."),
  maxPerBatch: z.number().int().min(1).max(50).optional().describe("How many interns or teams in one batch may get it. Default 3."),
  links: z.array(z.object({
    kind: z.enum(["docs", "design", "board", "other"]).optional(),
    label: z.string().min(1).max(120),
    url: z.string().url().max(2000),
    note: z.string().max(500).optional(),
  })).max(20).optional().describe("Reference links (documents, designs, boards, sources). No repositories, credentials or private systems."),
  tasks: z.array(task).min(1).max(20).describe("The tasks every assigned intern gets, in order."),
});

/** One portal answer as an MCP result; portal refusals come back as fixable tool errors. */
async function answer(work: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const data = await work();
    const structured = data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : { result: data };
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: structured };
  } catch (error) {
    const text = error instanceof PortalError ? `${error.code}: ${error.message}` : "The tool failed unexpectedly. Try again shortly.";
    return { isError: true, content: [{ type: "text", text }] };
  }
}

export function createOlentraMcpServer(portal: Portal) {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: SERVER_INSTRUCTIONS });

  server.registerTool("get_program_context", {
    title: "Program context",
    description: "Your internship roles (with their length), real or test scope, today's date in Asia/Kolkata, the skill list, limits, the rules, and demand: interns without work, joiners coming soon, and uncovered skills. Call this first.",
    annotations: read,
  }, async () => answer(() => portal.get("/context")));

  server.registerTool("list_library", {
    title: "List library projects",
    description: "This key's library projects with their status (pending, approved, rejected with the reviewer's reason, retired, withdrawn, expired) and how many times each was assigned.",
    inputSchema: {
      refs: z.array(z.string().max(80)).max(100).optional().describe("Your externalRefs."),
      status: z.enum(["pending", "approved", "rejected", "retired", "withdrawn", "expired"]).optional(),
      cursor: z.string().max(20).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    annotations: read,
  }, async args => answer(() => portal.get("/library", args)));

  server.registerTool("list_recent_projects", {
    title: "List recent projects",
    description: "Projects created recently in this key's roles, so new library projects stay original.",
    inputSchema: {
      sinceDays: z.number().int().min(1).max(365).optional().describe("How far back to look. Default 180."),
      cursor: z.string().max(20).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
    annotations: read,
  }, async args => answer(() => portal.get("/projects", args)));

  server.registerTool("submit_library_projects", {
    title: "Submit library projects",
    description: "Add 1 to 20 reusable projects to the library for staff review. Each is checked on its own: the result lists accepted ones (with libraryId) and rejected ones (with every problem to fix).",
    inputSchema: { projects: z.array(libraryProject).min(1).max(20) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async args => answer(() => portal.post("/library", { projects: args.projects })));

  server.registerTool("list_project_requests", {
    title: "List project requests",
    description: "Open requests from staff for a project for one intern, for this key's program: an anonymised brief (role, skills, schedule, days left, exact length), the chosen category and lead (or the categories to choose from), and who writes it. Empty when there are none.",
    annotations: read,
  }, async () => answer(() => portal.get("/requests")));

  server.registerTool("update_project_request", {
    title: "Update a project request",
    description: "Report progress on a project request so staff can follow it: routed (given to a lead), researching, writing, or failed with a reason when no good project is possible. Submitting the project itself marks the request ready.",
    inputSchema: {
      requestId: z.string().regex(/^PRQ-[0-9a-f-]{36}$/, "Use a request id from list_project_requests."),
      status: z.enum(["routed", "researching", "writing", "failed"]),
      note: z.string().max(500).optional().describe("A short note for staff, for example which lead has it. Required for failed."),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async args => answer(() => portal.post(`/requests/${args.requestId}/status`, { status: args.status, note: args.note })));

  server.registerTool("withdraw_library_project", {
    title: "Withdraw a library project",
    description: "Withdraw one of this key's library projects that is still waiting for review.",
    inputSchema: { libraryId: z.string().regex(/^LIB-[0-9a-f-]{36}$/, "Use a libraryId from submit_library_projects.") },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async args => answer(() => portal.post(`/library/${args.libraryId}/withdraw`)));

  return server;
}
