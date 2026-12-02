/**
 * The applications an intern account holds. One person can apply once per internship role, and
 * all of their applications live on one account. Older accounts only have `applicationId`.
 */
export function accountApplicationIds(row: Record<string, any> | null | undefined): string[] {
  const ids: unknown[] = [...(Array.isArray(row?.applicationIds) ? row!.applicationIds : []), row?.applicationId];
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
}
