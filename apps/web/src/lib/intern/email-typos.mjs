/**
 * Suggests a fix for a mistyped email provider ("name@gmail.con" → "name@gmail.com").
 * The browser's type="email" check accepts these, and every email sent to them bounces.
 * The server rejects the certain typos; this also catches near misses and only asks.
 */

const POPULAR = ["gmail.com", "yahoo.com", "yahoo.co.in", "yahoo.in", "outlook.com", "hotmail.com", "icloud.com", "rediffmail.com", "live.com", "protonmail.com", "googlemail.com"];

/** Real providers that sit one or two letters from a popular one: never "correct" these. */
const REAL = new Set([...POPULAR, "mail.com", "gmx.com", "gmx.net", "email.com", "ymail.com", "me.com", "mac.com", "aol.com", "live.in", "outlook.in", "hotmail.co.uk", "yahoo.co.uk", "proton.me", "pm.me", "zoho.com", "zohomail.in", "rocketmail.com", "msn.com", "hey.com"]);

const KNOWN = { "gmail.co": "gmail.com", "gmail.in": "gmail.com", "gmail.co.in": "gmail.com", "gmail.c": "gmail.com" };

/** Optimal string alignment distance: insertions, deletions, substitutions and swaps of neighbours. */
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The corrected address, or "" when the provider looks right or unfamiliar. */
export function suggestEmailFix(value) {
  const email = String(value || "").trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return "";
  const local = email.slice(0, at), domain = email.slice(at + 1).replace(/\.$/, "");
  if (REAL.has(domain)) return "";
  if (KNOWN[domain]) return `${local}@${KNOWN[domain]}`;
  let best = "", bestScore = Infinity;
  for (const candidate of POPULAR) {
    const score = distance(domain, candidate);
    if (score < bestScore) { best = candidate; bestScore = score; }
  }
  // Short domains need a closer match, so an unfamiliar college or company domain isn't flagged.
  return bestScore > 0 && bestScore <= (domain.length >= 9 ? 2 : 1) ? `${local}@${best}` : "";
}
