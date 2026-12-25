import type { Collection } from "mongodb";
import { ID } from "./param-check";
import type { RecordKind } from "./read-table";

/** Proves that a person or a record belongs to Test mode, from the stored markers. Used by lookups and by changes. */
export function createTestWall(collection: (name: string) => Collection<any>) {
  const applications = collection("applications"), projects = collection("projects"), teams = collection("teams"), tasks = collection("tasks");
  const series = collection("attendance_series"), sessions = collection("attendance_sessions"), handIns = collection("applicant_assignments");

  const isTestPerson = async (id: unknown) => typeof id === "string" && ID.test(id) && Boolean(await applications.findOne({ _id: id, test: true }, { projection: { _id: 1 } }));

  /**
   * True only for a list that is not empty and holds nothing but test accounts. The portal calls
   * a project or team "test" when any member is one; here every member must be, and an id with no
   * application behind it counts as not proven.
   */
  async function allTestPeople(ids: unknown) {
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === "string" && ID.test(id))) return false;
    const unique = [...new Set(ids as string[])];
    const found = await applications.find({ _id: { $in: unique }, test: true }, { projection: { _id: 1 } }).toArray();
    return found.length === unique.length;
  }

  const isTestSeries = async (id: unknown) => typeof id === "string" && ID.test(id) && Boolean(await series.findOne({ _id: id, audience: "test" }, { projection: { _id: 1 } }));

  /** Looks the record up and decides from its own stored marker, never from anything the caller says about it. */
  async function isTestRecord(kind: RecordKind, id: unknown): Promise<boolean> {
    if (typeof id !== "string" || !ID.test(id)) return false;
    switch (kind) {
      case "project": {
        const row = await projects.findOne({ _id: id }, { projection: { test: 1, team: 1 } });
        return !!row && (row.test === true || await allTestPeople(row.team));
      }
      case "team": {
        const row = await teams.findOne({ _id: id }, { projection: { test: 1, members: 1 } });
        return !!row && (row.test === true || await allTestPeople(row.members));
      }
      case "series":
        return isTestSeries(id);
      case "session": {
        const row = await sessions.findOne({ _id: id }, { projection: { seriesId: 1 } });
        return !!row && await isTestSeries(row.seriesId);
      }
      case "task": {
        const row = await tasks.findOne({ _id: id }, { projection: { applicationId: 1 } });
        return !!row && await isTestPerson(row.applicationId);
      }
      case "handIn": {
        const row = await handIns.findOne({ _id: id }, { projection: { applicationId: 1 } });
        return !!row && await isTestPerson(row.applicationId);
      }
      default:
        return false;
    }
  }

  return { isTestPerson, allTestPeople, isTestRecord };
}
export type TestWall = ReturnType<typeof createTestWall>;
