// Read results belong to the verified account and its current authorization.
// Test mode (an admin working on test accounts) gets its own cached results.
export function internQueryScope(account, testMode = false) {
  if (!account) return "anonymous";
  return JSON.stringify([
    account.id,
    account.role,
    account.sessionVersion,
    // An intern's cached results belong to the application they're working on.
    account.applicationId || null,
    account.staffRole,
    [...(account.permissions || [])].sort(),
    ...(testMode ? ["test"] : []),
  ]);
}
