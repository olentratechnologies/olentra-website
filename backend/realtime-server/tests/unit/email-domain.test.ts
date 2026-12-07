import { describe, expect, test } from "bun:test";
import { applicantEmailProblem, domainCannotReceiveMail, knownTypoFix, type EmailDomainResolver } from "../../src/shared/email-domain";
import { emailDomainCheckEnabled } from "../../src/config/env";

const fail = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));
const ok = () => Promise.resolve([{}]);
const resolver = (over: Partial<EmailDomainResolver>): EmailDomainResolver => ({ resolveMx: ok, resolve4: ok, resolve6: ok, ...over });

describe("applicant email domains", () => {
  test("corrects common provider typos and leaves real domains alone", () => {
    expect(knownTypoFix("harshinidubbaka01@gmail.con")).toBe("harshinidubbaka01@gmail.com");
    expect(knownTypoFix("a@GMIAL.com")).toBe("a@gmail.com");
    expect(knownTypoFix("a@yahoo.con")).toBe("a@yahoo.com");
    for (const real of ["a@gmail.com", "a@mail.com", "a@yahoo.co.in", "a@college.ac.in", "a@example.test"]) expect(knownTypoFix(real)).toBeNull();
  });

  test("a domain that doesn't exist can't receive mail", async () => {
    expect(await domainCannotReceiveMail("a@gmail.con", resolver({ resolveMx: fail("ENOTFOUND"), resolve4: fail("ENOTFOUND"), resolve6: fail("ENOTFOUND") }))).toBe(true);
  });

  test("an address record stands in for a missing MX record", async () => {
    expect(await domainCannotReceiveMail("a@small.org", resolver({ resolveMx: fail("ENODATA") }))).toBe(false);
  });

  test("DNS outages and timeouts never block an applicant", async () => {
    expect(await domainCannotReceiveMail("a@gmail.com", resolver({ resolveMx: fail("ESERVFAIL") }))).toBe(false);
    expect(await domainCannotReceiveMail("a@gmail.com", resolver({ resolveMx: () => new Promise(() => {}) }), 20)).toBe(false);
  });

  test("the applicant sees a suggestion, and DNS runs only when enabled", async () => {
    let lookups = 0;
    const counting = resolver({ resolveMx: () => { lookups++; return Promise.resolve([]); }, resolve4: fail("ENODATA"), resolve6: fail("ENODATA") });
    expect(await applicantEmailProblem("a@gmail.con", { checkDns: true, resolver: counting })).toBe("Check your email address. Did you mean a@gmail.com?");
    expect(await applicantEmailProblem("a@nomail.example", { checkDns: false, resolver: counting })).toBeNull();
    expect(lookups).toBe(0);
    expect(await applicantEmailProblem("a@nomail.example", { checkDns: true, resolver: counting })).toContain("We can't send email to a@nomail.example");
  });

  test("the DNS check is on in production and can be switched", () => {
    expect(emailDomainCheckEnabled({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBe(true);
    expect(emailDomainCheckEnabled({ NODE_ENV: "test" } as NodeJS.ProcessEnv)).toBe(false);
    expect(emailDomainCheckEnabled({ NODE_ENV: "production", EMAIL_DOMAIN_CHECK: "off" } as NodeJS.ProcessEnv)).toBe(false);
  });
});
