/**
 * Staff in a mentor role work only with the interns assigned to them: the built-in Mentor, or a
 * custom role an admin marked as a mentor role (the server sets `mentoring` on the account).
 */
export const isMentorAccount = (account) => account?.role === "company" && account.staffRole !== "admin" && (account.staffRole === "mentor" || account.mentoring === true);
