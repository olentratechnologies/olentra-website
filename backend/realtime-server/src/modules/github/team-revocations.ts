import type { ClientSession, Collection } from "mongodb";
import type { InternshipRow } from "../../infrastructure/database/collections";
import { id } from "../../shared/ids";
import { parseGithubRepo } from "./github-app";

export const grantKey = (owner: string, repo: string, applicationId: string) => `${owner}/${repo}#${applicationId}`;

/**
 * Called in the same transaction that takes a link away from these recipients.
 * Keep the intent on the particular managed grant until GitHub can be reached.
 * It never overrides another source of access during reconciliation.
 */
export async function markTeamRevocations(
  collection: (name: string) => Collection<InternshipRow>,
  session: ClientSession,
  project: Record<string, any>,
  link: Record<string, any>,
  applicationIds: string[],
) {
  if (!applicationIds.length || project.test || link.kind !== "repository") return;
  const repo = parseGithubRepo(link.url);
  if (!repo) return;
  const keys = applicationIds.map(applicationId => grantKey(repo.owner, repo.repo, applicationId));
  await collection("github_grants").updateMany(
    { _id: { $in: keys }, status: { $in: ["invited", "granted", "error"] } },
    { $set: { teamRevocation: { token: id("REV"), projectId: project._id, linkId: link.id } } },
    { session },
  );
}
