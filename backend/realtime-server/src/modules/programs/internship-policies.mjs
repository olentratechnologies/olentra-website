// This module is also consumed in the browser. Never put internal handbook material here.
// A released edition includes its clauses AND acknowledgement. Add a new edition for changes.
import { POLICY_VERSION, policyEffectiveDate, policyIssuer, policyPath } from "./policy-manifest.mjs";
export * from "./policy-manifest.mjs";

const section = (heading, ...paragraphs) => ({ heading, paragraphs });
const support = "intern.support@olentratechnologies.com";
const waiver = "Notice may be shortened or waived only with written approval from an authorized Olentra manager, where lawful.";
const resignation = "For extended or Team Lead offers that expressly include this provision, give 15 calendar days' written notice of resignation. " + waiver;
const termination = "For those offers, Olentra will give seven calendar days' written notice of early termination, or longer where required by law. Any mandatory grounds, process, notice or pay in lieu apply.";
const handover = "Before departure, complete reasonable handover and clearance steps, update documentation, transfer responsibilities and return company assets by the agreed date.";
const settlement = "Olentra will pay earned amounts within applicable legal deadlines. Handover does not delay earned pay. There is no automatic forfeiture or exit penalty.";
const ip = "Protect confidential information during and after the internship. Assign rights in project deliverables to the issuer under the written assignment, subject to applicable law and third-party rights. Continuing obligations survive departure.";
const acknowledgement = "I have read, understood and agree to this offer and the five internship policies identified here, in the versions shown. I understand which terms apply to my offer.";

const documents = [
  {
    id: "POL-INT-001", slug: "program", title: "Internship Program Terms",
    summary: "How the program works, what your offer covers and how you qualify for a certificate.",
    applies: "Everyone who applies for, accepts or holds an Olentra internship. Your individual offer sets your compensation, duration and other engagement-specific terms, subject to applicable law.",
    sections: [
      section("Who these terms cover",
        "These policies apply to Olentra Technologies internships when incorporated into an offer. Your offer identifies the issuing entity, role, dates, working arrangements and applicable policy edition. A Team Lead title alone does not change your agreement.",
        "Mandatory local law takes priority. Your agreed offer and written amendments control individual terms. A later website update does not change an accepted agreement. Material changes require fresh agreement."),
      section("Applications and eligibility",
        "Check the requirements for your chosen role. Provide accurate information and original work samples, and obtain any required permission from your institution. There is no application, participation or certificate fee.",
        "Applying does not mean you have accepted an offer. Review your offer and its linked policies before deciding. Ask the internship team about any discrepancy before accepting."),
      section("Your responsibilities",
        "Follow your offer, these policies and your mentor's reasonable instructions. Attend scheduled sessions, report progress, delays and absences promptly, and keep accurate work and time records.",
        "Protect confidential information, use only approved accounts and systems, and keep your work in company-controlled locations. When your internship ends, hand over your work and return company assets."),
      section("Dates, schedule and attendance",
        "Follow the start date, end date, location and working schedule in your offer. Agree on availability with your mentor, attend scheduled sessions and report absences or access issues promptly. Request leave or schedule changes through the portal or your mentor."),
      section("Compensation",
        "Roles can be unpaid, commission-based or stipend-based where permitted. Your individual offer and any applicable written compensation schedule set out the arrangement. A commission arrangement does not promise a fixed stipend. Confirm the calculation and payment terms before accepting.",
        "No trial period, unpaid interval or increase is implied by these policies. Applicable statutory entitlements remain in effect."),
      section("Mentorship and evaluation",
        "Agree on milestones with your mentor. Submit work through approved channels, document progress and respond to feedback. For extended or Team Lead offers incorporating the initial review, the first 30 days in the role are an evaluation period. This does not change compensation or statutory rights."),
      section("Completing the program",
        "Successful completion of the required milestones and evaluations qualifies you for a free, verifiable completion certificate. Early departure is covered by the Exit and Termination Policy.",
        "Completion does not guarantee an extension or permanent employment. Olentra may invite interns to apply for open positions. Any employment is offered separately, in writing, under its own terms."),
      section("Questions and records",
        "Keep a copy of your offer and policy edition. The portal records the offer version, policies, identity and time of digital acceptance. Contact " + support + " to ask about your terms or report an error."),
    ],
  },
  {
    id: "POL-INT-002", slug: "exit-and-termination", title: "Exit and Termination Policy",
    summary: "Notice, early departure, handover, final payments and records of service.",
    applies: "All Olentra internships. The 15-day and 7-day notice periods and the 30-day initial evaluation apply only to offers designated Extended / Team Lead in writing. Other offers follow the notice terms in the offer and applicable law.",
    sections: [
      {
        heading: "At a glance",
        paragraphs: ["This summary does not replace the sections below. Where a row refers to Extended / Team Lead offers, it applies only to offers designated that way in writing. Your offer and applicable law prevail."],
        rows: [
          ["Voluntary resignation", "Extended / Team Lead: 15 calendar days' written notice. Standard: as stated in your offer and applicable law."],
          ["Termination by Olentra", "Extended / Team Lead: 7 calendar days' written notice, or longer where required by law."],
          ["Initial evaluation", "Extended / Team Lead: the first 30 days in the role."],
          ["Performance concerns", "Documented feedback and a reasonable opportunity to improve."],
          ["Serious misconduct", "Immediate restriction of access, a review of the facts and appropriate disciplinary action under applicable procedures."],
          ["Waiving notice", "Only with written approval from an authorized Olentra manager, where lawful."],
          ["Knowledge transfer", "Document your work and transfer your responsibilities before your final day."],
          ["Company assets", "Returned by the agreed departure date."],
          ["Confidentiality", "Continues after you leave."],
          ["Intellectual property", "Governed by your written assignment, subject to applicable law."],
          ["Final settlement", "Earned amounts paid within applicable statutory timelines. No automatic forfeiture, exit penalty or withholding of earned pay pending clearance."],
          ["Completion certificate", "Issued on successful completion of the program requirements."],
          ["Leaving early", "An experience letter reflecting your actual tenure."],
          ["Permanent employment", "No automatic entitlement."],
        ],
      },
      section("How an internship ends",
        "Completion: the internship ends on the agreed completion date unless extended in writing. No resignation is needed.",
        "Withdrawal before joining: before accepting, decline in the candidate portal. If you have accepted but cannot start, tell the internship team promptly. No notice period or penalty applies before your start date.",
        "Resignation: you decide to leave before the completion date and give written notice under this policy and your offer.",
        "Termination: Olentra ends the internship early for performance or genuine business reasons, with notice under this policy, your offer and applicable law.",
        "Disciplinary action: Olentra responds to misconduct after reviewing the facts. Action can range from guidance to termination, as described under Serious concerns."),
      section("Giving notice",
        "Send written notice to " + support + " from your registered email, copying your mentor where practicable. Include your application reference and proposed final working date. The team will confirm arrangements in writing.",
        "For standard offers, follow the notice provisions in your agreement and applicable law. The extended notice periods below do not automatically apply to standard roles.",
        resignation, termination),
      section("Performance and business reasons",
        "For Extended / Team Lead offers, the first 30 days in the role are an initial evaluation period. This does not change compensation or statutory rights.",
        "Where lawful, an internship may end early for unresolved performance concerns, failure to fulfil agreed responsibilities or genuine business needs. For performance concerns, Olentra will give documented feedback and a reasonable opportunity to improve before a decision."),
      section("Serious concerns",
        "Suspected serious misconduct, unauthorized disclosure or misuse of systems may require immediate access restrictions. A restriction is a protective step. Olentra will review the facts, provide the required opportunity to respond and follow applicable procedures before disciplinary action, including termination."),
      section("Handover and return of assets", handover,
        "Identify open work, risks and the next owner. Transfer files through approved company systems without sharing passwords. If access has been restricted, request a supervised handover. Follow written instructions for the return or secure removal of company data."),
      section("Settlement and documentation", settlement,
        "Successful completion qualifies for a completion certificate. For early departure, an experience letter will reflect actual tenure. Neither completion nor early departure creates an entitlement to permanent employment. Contact " + support + " about final payments, documents or a disputed decision."),
      section("After departure", ip, "Do not access company systems after authorization ends. Report any remaining access to the internship team immediately."),
    ],
  },
  {
    id: "POL-INT-003", slug: "code-of-conduct", title: "Code of Conduct",
    summary: "Expectations for respectful collaboration, integrity and reporting concerns.",
    applies: "All interns, from accepting an offer until the internship ends, in every setting connected with the work, including remote and online settings.",
    sections: [
      section("Professional behaviour",
        "Treat colleagues, candidates, clients and partners with respect in meetings, messages, shared documents and other work settings. Harassment, bullying, discrimination, intimidation and retaliation are prohibited."),
      section("Communication and attendance",
        "Meet agreed commitments, give timely status updates and tell your mentor about delays or absences. Represent Olentra externally only with authorization. Do not make commitments to clients on the company's behalf without approval."),
      section("Integrity and conflicts",
        "Submit accurate work and time records. Credit sources and collaborators. Disclose personal or financial interests that could affect your work. Do not misuse company access, confidential information or your role for personal benefit."),
      section("Responsible AI use",
        "Use approved tools for authorized tasks. Keep sensitive material out of unapproved tools. Verify accuracy, permissions and attribution, and disclose material AI assistance to your reviewer. You remain responsible for your submissions."),
      section("Raising concerns",
        "Report concerns to your mentor or write directly to " + support + " if your mentor is involved. Share relevant facts through a private channel. You may use applicable statutory reporting channels. Good-faith reports must not lead to retaliation.",
        "Olentra will limit sharing to those who need to know, review reports fairly and follow applicable procedures. Responses can include guidance, corrective action, restricted access or termination under the exit policy."),
    ],
  },
  {
    id: "POL-INT-004", slug: "confidentiality-and-ip", title: "Confidentiality and Intellectual Property",
    summary: "How to handle private information, original work, third-party material and portfolio requests.",
    applies: "All interns, during and after the internship, for information and work connected with Olentra, its clients and its partners.",
    sections: [
      section("Confidential information",
        "Protect non-public information received through your work, including code, designs, research, financial information, client records, personal data, credentials, project plans and internal conversations. Use it only for authorized assignments and share it only with approved recipients."),
      section("Permitted disclosures",
        "These restrictions do not cover information lawfully public, independently developed without confidential material or lawfully obtained without a duty of confidence. Nothing here limits protected reporting, lawful disclosures or access to independent advice. Disclose only what is necessary and notify the company where permitted."),
      section("Project work and ownership",
        "Identify project deliverables and contributors in company records. Complete the written assignment of applicable rights in commissioned work, including software, designs, documents, research and campaign materials. The signed assignment governs the rights transferred, scope, territory, duration and consideration. This page alone does not transfer rights."),
      section("Existing work and third-party rights",
        "Identify any pre-existing materials before using them. Obtain approval for their use and document the applicable permissions. Respect licences, attribution requirements and third-party ownership. Do not include material you lack permission to use."),
      section("Publication and departure",
        "Obtain written approval before publishing project work in a portfolio, demonstration or public repository. Return confidential materials and follow authorized deletion instructions when access ends, subject to lawful retention duties. Confidentiality and applicable assignment obligations continue after departure."),
    ],
  },
  {
    id: "POL-INT-005", slug: "information-security", title: "Information Security Policy",
    summary: "Safe use of accounts, devices, company data and collaboration tools.",
    applies: "All interns who use Olentra accounts, systems, repositories or data, on any device, until all of their access has been removed.",
    sections: [
      section("Accounts and permissions",
        "Use assigned accounts and the minimum access needed for your work. Enable required multi-factor authentication. Keep credentials and recovery codes private. Never ask a colleague to share a password or approve a sign-in on your behalf."),
      section("Devices and data",
        "Keep devices updated and locked when unattended. Use approved storage, repositories and communication tools. Collect and retain only the data needed for the task. Do not forward work to personal accounts or upload company material to unauthorized services."),
      section("Project access",
        "Store work in company-controlled systems. Keep documentation current and ensure an authorized backup can continue critical tasks. Company infrastructure must remain under company administration. Obtain approval before changing access or production systems."),
      section("Reporting an incident",
        "Immediately report suspected exposure, lost devices, suspicious messages or unexpected access to your supervisor and " + support + ". Describe what happened and when. Do not email passwords, private keys or sensitive records. Preserve relevant evidence and follow response instructions."),
      section("When responsibilities change",
        "Return company assets and transfer ownership through approved tools. Administrators must remove access when authorization ends. Report any remaining access without using it. Follow the internal handbook for operational steps."),
    ],
  },
];

const clauses = [
  { heading: "Program and completion", body: "Work with your mentor, attend scheduled sessions and complete assigned milestones and evaluations for a completion certificate. No extension or permanent position is guaranteed." },
  { heading: "Conduct and security", body: "Follow the Code of Conduct and Information Security Policy. Use approved systems, protect access and report incidents promptly." },
  { heading: "Confidentiality and intellectual property", body: ip },
  { heading: "Handover and settlement", body: handover + " " + settlement },
];
const review = "For performance concerns, Olentra will give written feedback and a reasonable opportunity to improve. Serious concerns may lead to immediate access restrictions and a review under applicable procedures.";
const editions = {
  "1.0": {
    documents, acknowledgement,
    standard: [...clauses, { heading: "Exit and termination", body: "Give written notice of early departure to " + support + ". Notice and termination are governed by this offer and applicable law. Extended notice periods do not apply. " + review }],
    extended: [...clauses, { heading: "Evaluation and exit", body: "The first 30 days in this role are an evaluation period. " + review },
      { heading: "Written notice", body: "Give 15 calendar days' written notice of resignation to " + support + ". " + waiver + " Olentra will give 7 calendar days' written notice of early termination or longer where required by law. Mandatory procedures and any required pay in lieu apply." }],
  },
};

function freezeTree(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeTree);
    Object.freeze(value);
  }
  return value;
}
freezeTree(editions);
export function policyDocuments(version = POLICY_VERSION) {
  return editions[version]?.documents ?? [];
}
export function policyClauses(policy) {
  if (!["standard", "extended"].includes(policy?.profile)) return [];
  return editions[policy.version]?.[policy.profile] ?? [];
}
export function policyAcknowledgement(policy) {
  return policyClauses(policy).length ? editions[policy.version].acknowledgement : "";
}
export const POLICY_SITE_ORIGIN = "https://www.olentratechnologies.com";
/** `origin` lets emails and letters from a staging server link to that server's own website. */
export function policyUrl(slug, version, origin = POLICY_SITE_ORIGIN) {
  return String(origin || POLICY_SITE_ORIGIN).replace(/\/+$/, "") + policyPath(slug, version);
}

const istParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
/** A signing time as interns and staff read it, e.g. "18 December 2026, 14:05 IST". */
export function istTimestamp(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const part = Object.fromEntries(istParts.formatToParts(date).map(({ type, value: text }) => [type, text]));
  return `${part.day} ${part.month} ${part.year}, ${part.hour}:${part.minute} IST`;
}
export function compensationLabel(offer) {
  if (offer?.payType === "commission") return "Commission-based (no fixed stipend)";
  return Number(offer?.stipend) > 0
    ? "INR " + Number(offer.stipend).toLocaleString("en-IN") + " / " + (offer.stipendPeriod || "month")
    : "No stipend";
}

async function sha256(text) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Only explicit, ordered fields are signed into the content digest. The reference itself
// always comes from the stored offer, never from a candidate-supplied policy document.
export async function policyDigest(policy) {
  if (!policyClauses(policy).length || !policy.issuer || !policy.effectiveDate) throw new Error("Incomplete internship policy");
  const { profile, version, issuer, effectiveDate } = policy;
  return sha256(JSON.stringify({ profile, version, issuer, effectiveDate, documents: policyDocuments(version),
    clauses: policyClauses(policy), acknowledgement: policyAcknowledgement(policy) }));
}

/** Fingerprint of one published document's approved text, independent of issuer and offer. */
export async function documentDigest(slug, version = POLICY_VERSION) {
  const document = policyDocuments(version).find(entry => entry.slug === slug);
  if (!document) throw new RangeError("Unknown internship policy or version");
  const { id, title, summary, applies, sections } = document;
  return sha256(JSON.stringify({ id, version, title, summary, applies, sections }));
}

/** Registry view of one edition: what each document is, where it lives and whether it is approved. */
export async function policyRegistry(version = POLICY_VERSION) {
  const effectiveDate = policyEffectiveDate(version);
  const status = effectiveDate && policyIssuer(version) ? "published" : "pending-approval";
  return Promise.all(policyDocuments(version).map(async ({ id, slug, title }) => ({
    id, slug, title, version, effectiveDate, status,
    digest: await documentDigest(slug, version),
    url: policyUrl(slug, version),
  })));
}
export async function policyMatches(policy) {
  return Boolean(policy?.digest && policy.issuer && policy.effectiveDate && policyClauses(policy).length
    && policy.digest === await policyDigest(policy));
}
