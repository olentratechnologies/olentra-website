/**
 * A role's name for a sentence that already says "internship": "Software Engineer Intern" becomes
 * "Software Engineer", so a certificate reads "the Software Engineer internship program" instead of
 * "the Software Engineer Intern internship program". Any other name is returned as it is.
 */
export function internshipRoleName(name) {
  return String(name ?? "").trim().replace(/\s+Intern$/i, "");
}
