import test from "node:test";
import assert from "node:assert/strict";
import { linkedInAddUrl, verifyUrl } from "../src/lib/intern/certificate-share.mjs";

const certificate = (program) => ({ program, certificateNumber: "OLENTRA-1", issuedOn: "2026-11-30" });
const link = (program) => new URL(linkedInAddUrl(certificate(program), "https://example.test/"));

test("the LinkedIn certification is named after the role without doubling up on \"Intern\"", () => {
  assert.equal(link("Software Engineer Intern").searchParams.get("name"), "Software Engineer Internship");
  assert.equal(link("SEO & Organic Growth Intern").searchParams.get("name"), "SEO & Organic Growth Internship");
  assert.equal(link("Tech Explorer").searchParams.get("name"), "Tech Explorer Internship");
  assert.equal(link(undefined).searchParams.get("name"), "Internship");
});

test("the LinkedIn link carries the verification link, the certificate ID and the issue month", () => {
  const url = link("Software Engineer Intern");
  assert.equal(url.origin + url.pathname, "https://www.linkedin.com/profile/add");
  assert.equal(url.searchParams.get("organizationName"), "Olentra Technologies");
  assert.equal(url.searchParams.get("certUrl"), "https://example.test/certificates/verify/OLENTRA-1");
  assert.equal(url.searchParams.get("certId"), "OLENTRA-1");
  assert.equal(url.searchParams.get("issueYear"), "2026");
  assert.equal(url.searchParams.get("issueMonth"), "11");
  assert.equal(verifyUrl("OLENTRA 1", "https://example.test"), "https://example.test/certificates/verify/OLENTRA%201");
});
