import { expect, test } from "bun:test";
import { generateOfferLetterPdf } from "../../src/modules/offer-letter/offer-letter-pdf";

test("generateOfferLetterPdf produces valid %PDF-1.4 binary with correct letterhead and terms", () => {
  const pdf = generateOfferLetterPdf({
    name: "Alex Kumar",
    email: "alex@example.test",
    college: "National Institute of Technology",
    program: "Software Engineer Intern",
    startOn: "2026-12-01T00:00:00.000Z",
    endOn: "2026-12-31T00:00:00.000Z",
    stipend: 5000,
    stipendPeriod: "month",
    applicationId: "OL-90f2b987-3dde-4867-9c31-883bcdd497a0",
    issueDate: "November 17, 2026",
  });

  expect(pdf).toBeInstanceOf(Buffer);
  expect(pdf.length).toBeGreaterThan(1000);
  const text = pdf.toString("utf-8");
  expect(text.startsWith("%PDF-1.4")).toBe(true);
  expect(text.includes("%%EOF")).toBe(true);
  expect(text.includes("xref")).toBe(true);
  expect(text.includes("trailer")).toBe(true);
  expect(text.includes("Olentra Technologies")).toBe(true);
  expect(text.includes("Internship Offer Letter")).toBe(true);
  expect(text.includes("Alex Kumar")).toBe(true);
  expect(text.includes("Software Engineer Intern")).toBe(true);
  expect(text.includes("Intern Role")).toBe(false);
  expect(text.includes("National Institute of Technology")).toBe(true);
});


test("browser download and emailed PDF have identical layouts and format ISO issue dates", async () => {
  const { buildOfferLetterPdfBytes } = await import("../../../../apps/web/src/lib/intern/offer-letter-pdf.js");
  const details = { name: "Chinachin", email: "candidate@example.test", program: "Software Engineer Intern", applicationId: "OL-123", issueDate: "2026-11-17T12:34:31.191Z" };
  const pdf = generateOfferLetterPdf(details);
  expect(pdf.equals(Buffer.from(buildOfferLetterPdfBytes(details)))).toBe(true);
  expect(pdf.toString()).toContain("17 Nov 2026");
  expect(pdf.toString()).not.toContain("12:34:31");
  expect(pdf.toString()).not.toContain("APPOINTMENT LETTER");
  expect(pdf.toString()).toContain("support@olentratechnologies.com");
  expect(pdf.toString()).not.toContain("careers@olentratechnologies.com");
  expect(pdf.toString()).toContain("/Count 1");
  expect(pdf.toString()).toContain("/Signature 6 0 R");
  expect(pdf.toString()).toContain("/Signature Do Q");
});

test("long recipient and offer fields wrap onto additional pages rather than clipping", () => {
  const pdf = generateOfferLetterPdf({ name: "Alex ".repeat(24), email: "candidate@example.test", college: "University ".repeat(40), program: "Engineering ".repeat(30), applicationId: "OL-123", issueDate: "2026-11-17" }).toString();
  expect(pdf).not.toContain("/Count 1 ");
  const match = pdf.match(/startxref\n(\d+)/);
  expect(match).not.toBeNull();
  expect(pdf.slice(Number(match![1]), Number(match![1]) + 4)).toBe("xref");
});


test("offer letters show the dynamic duration without exposing the internal version", () => {
  const pdf=generateOfferLetterPdf({name:"China Chin",email:"candidate@example.test",program:"Software Engineer Intern",applicationId:"OL-SCHEDULE",durationLabel:"1 calendar month",offerVersion:2,startOn:"2026-11-24",endOn:"2026-12-23",issueDate:"2026-11-17"}).toString();
  expect(pdf).not.toContain("Offer version:");
  expect(pdf).toContain("1.1 Tc 2 Tw");
  expect(pdf).toContain("(INTERNSHIP PROGRAM) Tj");
  expect(pdf).toContain("Duration");
  expect(pdf).toContain("1 month");
  expect(pdf).not.toContain("1 calendar month");
  expect(pdf).not.toContain("Duration: 1 calendar month | Offer version: 2");
  expect(pdf).toContain("24 Nov 2026");
  expect(pdf).toContain("23 Dec 2026");
  expect(pdf).toContain("/Count 1");
});

test("offer letter duration follows the selected schedule quantity and unit", () => {
  const pdf=generateOfferLetterPdf({name:"Alex Kumar",email:"alex@example.test",program:"Software Engineer Intern",applicationId:"OL-SCHEDULE",durationLabel:"6 weeks"}).toString();
  expect(pdf).toContain("6 weeks");
  expect(pdf).not.toContain("calendar");
});

test("offer letter terms fit every role from 3 Dec 2026; offers issued earlier keep their original wording", async () => {
  const { buildOfferLetterPdfBytes } = await import("../../../../apps/web/src/lib/intern/offer-letter-pdf.js");
  const base = { name: "Alex Kumar", email: "alex@example.test", program: "Sales Intern", applicationId: "OL-1", startOn: "2026-12-10", endOn: "2027-01-09", durationLabel: "1 calendar month", stipend: 0 };
  const words = (issueDate?: string) => {
    const raw = Buffer.from(buildOfferLetterPdfBytes({ ...base, ...(issueDate ? { issueDate } : {}) })).toString("latin1");
    // Text is drawn in pieces (one per wrapped line); join them to read the sentences.
    return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(match => match[1]!.replace(/\\(.)/g, "$1")).join(" ");
  };
  const current = words("2026-12-03T09:00:00.000Z");
  expect(current).toContain("mentor and team leads");
  expect(current).toContain("sales and marketing materials");
  expect(current).not.toContain("engineering leads");
  expect(words()).toContain("mentor and team leads");
  // The longer clause still fits the letter on one page.
  expect(Buffer.from(buildOfferLetterPdfBytes({ ...base, issueDate: "2026-12-03T09:00:00.000Z" })).toString("latin1")).toMatch(/\/Count 1\b/);
  const earlier = words("2026-11-17");
  expect(earlier).toContain("engineering leads");
  expect(earlier).toContain("technical documentation");
  expect(earlier).not.toContain("sales and marketing materials");
  // Browser download and emailed copy still match for both.
  for (const issueDate of ["2026-11-17", "2026-12-03T09:00:00.000Z"]) expect(generateOfferLetterPdf({ ...base, issueDate } as any).equals(Buffer.from(buildOfferLetterPdfBytes({ ...base, issueDate })))).toBe(true);
});

test("a current offer with a college fits on one page, even when the college name wraps", () => {
  const pages = (college: string) => generateOfferLetterPdf({
    name: "Naga Rohit Vaddepalli", email: "rohitvaddepalli@example.test", college, program: "Software Engineer Intern",
    startOn: "2026-12-22", endOn: "2027-01-21", stipend: 0, stipendPeriod: "month", applicationId: "OL-f9089da7-039f-414c-a91b-9ec5167a2d66",
    issueDate: "2026-12-20T09:00:00.000Z", durationLabel: "1 calendar month", offerVersion: 1, workMode: "remote",
  }).toString("latin1").match(/\/Count (\d+)/)?.[1];
  expect(pages("PSCMR College of Engineering and Technology")).toBe("1");
  expect(pages("Malla Reddy College of Engineering and Technology, Autonomous Institution under UGC, Hyderabad, Telangana")).toBe("1");
  // A short college shares the email's line.
  const raw = generateOfferLetterPdf({ name: "A", email: "a@example.test", college: "NIT Warangal", program: "Software Engineer Intern", applicationId: "OL-1", issueDate: "2026-12-20T09:00:00.000Z" }).toString("latin1");
  expect(raw).toContain("(a@example.test | NIT Warangal) Tj");
});

test("a Batch 2 letter issued before the one-page change opens on one page in the portal, with the same wording", () => {
  const letter = (issueDate: string) => generateOfferLetterPdf({
    name: "Deekshitha Mudam", email: "deekshitha@example.test", college: "Sri Ramakrishna degree college ,Telangana University", program: "Software Engineer Intern",
    startOn: "2026-12-21", endOn: "2027-01-20", stipend: 0, stipendPeriod: "month", applicationId: "OL-382a10d7-2d3a-4bf6-b544-076ca8e363cf",
    issueDate, durationLabel: "1 calendar month", offerVersion: 1, workMode: "remote",
  }).toString("latin1");
  for (const issueDate of ["2026-12-08T10:00:00.000Z", "2026-12-15T10:00:00.000Z", "2026-12-19T12:00:00.000Z"]) {
    const raw = letter(issueDate);
    expect(raw.match(/\/Count (\d+)/)?.[1]).toBe("1");
    expect(raw).toContain("marketing");
    expect(raw).toContain("Authorized Signatory");
  }
  // Letters from before the current wording (3 Dec) are left exactly as they were.
  expect(letter("2026-12-02T10:00:00.000Z")).toContain("architectures");
});
