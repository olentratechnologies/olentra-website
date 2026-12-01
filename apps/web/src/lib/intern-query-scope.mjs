// Read results belong to the verified account and its current authorization.
// Test mode (an admin working on test accounts) gets its own cached results.
export function internQueryScope(account, testMode = false) {
  if (!account) return "anonymous";
  return JSON.stringify([
    account.id,
    account.role,
    account.sessionVersion,
    account.staffRole,
    [...(account.permissions || [])].sort(),
    ...(testMode ? ["test"] : []),
  ]);
}
