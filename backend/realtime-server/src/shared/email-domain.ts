import { promises as dns } from "node:dns";

/**
 * Catches applicant email addresses that can never receive mail, before an
 * application is saved. The shape check (`name@domain.tld`) lets typos such as
 * `gmail.con` through, and the emails sent to them bounce silently.
 */

/** Misspellings of the providers applicants use most, each with the domain they meant. */
const KNOWN_TYPOS: Record<string, string> = {
  "gmail.con": "gmail.com", "gmail.co": "gmail.com", "gmail.cm": "gmail.com", "gmail.om": "gmail.com",
  "gmail.comm": "gmail.com", "gmail.coom": "gmail.com", "gmail.cmo": "gmail.com", "gmail.ocm": "gmail.com",
  "gmail.vom": "gmail.com", "gmail.xom": "gmail.com", "gmail.c": "gmail.com", "gmail.in": "gmail.com",
  "gmail.co.in": "gmail.com", "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gamil.com": "gmail.com",
  "gmaill.com": "gmail.com", "gmal.com": "gmail.com", "gnail.com": "gmail.com", "gmali.com": "gmail.com",
  "gmil.com": "gmail.com", "gimail.com": "gmail.com", "gmaail.com": "gmail.com", "gmsil.com": "gmail.com",
  "googlemail.con": "googlemail.com",
  "yahoo.con": "yahoo.com", "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com", "yhoo.com": "yahoo.com",
  "hotmail.con": "hotmail.com", "hotmial.com": "hotmail.com", "hotmal.com": "hotmail.com", "hotmai.com": "hotmail.com",
  "outlook.con": "outlook.com", "outlok.com": "outlook.com", "outllook.com": "outlook.com",
  "icloud.con": "icloud.com", "iclod.com": "icloud.com", "icoud.com": "icloud.com",
  "rediffmail.con": "rediffmail.com", "redifmail.com": "rediffmail.com",
};

export type EmailDomainResolver = {
  resolveMx(domain: string): Promise<unknown[]>;
  resolve4(domain: string): Promise<unknown[]>;
  resolve6(domain: string): Promise<unknown[]>;
};

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase().replace(/\.$/, "");

/** The address with its misspelled provider corrected, or null when it isn't a known typo. */
export function knownTypoFix(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const fixed = KNOWN_TYPOS[domainOf(email)];
  return fixed ? `${email.slice(0, at)}@${fixed}` : null;
}

const NO_SUCH_DOMAIN = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);
const withTimeout = <T>(work: Promise<T>, ms: number) => Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(Object.assign(new Error("DNS timeout"), { code: "ETIMEOUT" })), ms))]);

/**
 * True only when DNS says for certain that the domain cannot receive mail: it
 * has no mail (MX) record and no address record to fall back on. Timeouts and
 * DNS server failures count as deliverable, so an outage never blocks applicants.
 */
export async function domainCannotReceiveMail(email: string, resolver: EmailDomainResolver = dns, timeoutMs = 3000): Promise<boolean> {
  const domain = domainOf(email);
  if (!domain) return true;
  const definitelyEmpty = async (lookup: () => Promise<unknown[]>) => {
    try { return (await withTimeout(lookup(), timeoutMs)).length === 0; }
    catch (error) { return NO_SUCH_DOMAIN.has(String((error as { code?: string })?.code)); }
  };
  if (!(await definitelyEmpty(() => resolver.resolveMx(domain)))) return false;
  // RFC 5321: without an MX record, mail goes to the domain's own address.
  if (!(await definitelyEmpty(() => resolver.resolve4(domain)))) return false;
  return definitelyEmpty(() => resolver.resolve6(domain));
}

/**
 * The message to show an applicant whose address can't receive mail, or null.
 * `checkDns` is off outside production so tests and local runs never wait on the network.
 */
export async function applicantEmailProblem(email: string, { checkDns, resolver }: { checkDns: boolean; resolver?: EmailDomainResolver }): Promise<string | null> {
  const fix = knownTypoFix(email);
  if (fix) return `Check your email address. Did you mean ${fix}?`;
  if (checkDns && await domainCannotReceiveMail(email, resolver)) return `We can't send email to ${email}. Check the part after the @ for typos.`;
  return null;
}
