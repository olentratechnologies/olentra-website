import { expect, test } from "bun:test";
import { createInternshipDomain } from "../../src/app/command-dispatcher";

const base = { name: "Test Candidate", email: "candidate@example.test", programId: "sales-intern", schedule: "part_time", resumeAttachmentId: "resume", resumeAccessToken: "resume-token" };

/** A role whose published application form uses `form`; everything else is open and valid. */
function fixture(form?: Record<string, string>, terms?: Record<string, unknown>) {
  let application: any = null;
  const commands = new Map<string, any>();
  const collection = (name: string) => ({
    collectionName: name,
    findOne: async (filter: any) => {
      if (name === "test_applications") return filter?._id ? application : null;
      if (name === "test_commands") return commands.get(filter._id) || null;
      if (name === "test_programs") return { _id: "sales-intern", status: "published", enabled: true, fee: 0, stipend: 0, name: "Sales Intern", ...(terms ? { terms } : {}) };
      if (name === "test_program_content") return form ? { _id: "sales-intern", published: { form } } : null;
      if (name === "test_settings") return { programEnabled: true, compensationMode: "both", applicationAlerts: false };
      if (name === "test_files") return { _id: "resume" };
      return null;
    },
    find: () => ({ toArray: async () => [] }),
    insertOne: async (row: any) => { if (name === "test_applications") application = row; if (name === "test_commands") commands.set(row._id, row); },
    updateOne: async () => ({ matchedCount: 1 }),
  });
  const session = { withTransaction: async (run: any) => run(), endSession: async () => {} };
  const domain = createInternshipDomain({ db: { collection } as any, client: { startSession: () => session } as any, prefix: "test_", intakeOpen: async () => true });
  let seq = 0;
  const submit = (fields: Record<string, string>) => domain.execute("application.submit", { ...base, ...fields }, null, `form-mode-request-${++seq}`);
  return { submit, stored: () => application };
}

test("without a role form, LinkedIn stays required and the others optional (today's rules)", async () => {
  const f = fixture();
  await expect(f.submit({})).rejects.toThrow("LinkedIn");
  expect((await f.submit({ linkedin: "https://www.linkedin.com/in/test" })).received).toBe(true);
});

test("a role can require GitHub and hide LinkedIn; hidden fields are never stored", async () => {
  const f = fixture({ linkedin: "hidden", github: "required", videoUrl: "optional" });
  await expect(f.submit({})).rejects.toThrow("GitHub");
  await expect(f.submit({ github: "not a url" })).rejects.toThrow("GitHub");
  expect((await f.submit({ github: "https://github.com/test", linkedin: "https://www.linkedin.com/in/ignored" })).received).toBe(true);
  expect(f.stored()).toMatchObject({ github: "https://github.com/test", linkedin: "" });
});

test("a role that renames its link field is asked for that link by name, not for GitHub", async () => {
  const f = fixture({ linkedin: "optional", github: "required", githubLabel: "Portfolio or work samples", videoUrl: "optional" });
  // Left out, or not a link: the message names the role's own field.
  await expect(f.submit({})).rejects.toThrow("Enter a valid http or https link for: Portfolio or work samples.");
  const invalid = await f.submit({ github: "not a url" }).catch(error => error);
  expect(invalid.message).toBe("Enter a valid http or https link for: Portfolio or work samples.");
  expect(invalid.message).not.toContain("GitHub");
  expect((await f.submit({ github: "https://www.behance.net/test" })).received).toBe(true);
  expect(f.stored()).toMatchObject({ github: "https://www.behance.net/test", linkedin: "" });
  // An optional renamed field may be left out, but a bad link is still named after the field.
  const optional = fixture({ linkedin: "hidden", github: "optional", githubLabel: "Website, blog or SEO work sample", videoUrl: "hidden" });
  await expect(optional.submit({ github: "ftp://example.test/site" })).rejects.toThrow("Enter a valid http or https link for: Website, blog or SEO work sample.");
  expect((await optional.submit({})).received).toBe(true);
});

test("an optional LinkedIn may be left out but must be a LinkedIn link when given; a required video must be present", async () => {
  const f = fixture({ linkedin: "optional", github: "hidden", videoUrl: "required" });
  await expect(f.submit({})).rejects.toThrow("video");
  await expect(f.submit({ videoUrl: "https://youtu.be/x", linkedin: "https://example.com/me" })).rejects.toThrow("LinkedIn");
  expect((await f.submit({ videoUrl: "https://youtu.be/x" })).received).toBe(true);
  expect(f.stored()).toMatchObject({ videoUrl: "https://youtu.be/x", linkedin: "", github: "" });
});

test("a role can offer one schedule and set its own duration", async () => {
  const f = fixture(undefined, { schedules: ["full_time"], durationSpec: { quantity: 3, unit: "months" } });
  await expect(f.submit({ linkedin: "https://www.linkedin.com/in/test" })).rejects.toThrow("full-time only");
  expect((await f.submit({ linkedin: "https://www.linkedin.com/in/test", schedule: "full_time" })).received).toBe(true);
  expect(f.stored()).toMatchObject({ schedule: "full_time", duration: "3 calendar months" });
});
