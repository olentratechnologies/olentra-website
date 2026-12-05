// Structured data for one internship role: a schema.org JobPosting (Google Jobs) and the
// role's FAQPage. Pure functions so they can be tested without rendering.
import { deadlineTime } from "./application-deadline.mjs";
import { isProgramAvailable } from "./program-availability.mjs";
import { roleWindow } from "./role-window.mjs";

const DEFAULT_COUNTRIES = ["India"];
/** Where applicants to the role may live (the role's Search & sharing setting; India if unset). */
export function applicantCountries(content) {
  const names = (content?.seo?.applicantCountries || []).filter((name) => typeof name === "string" && name.trim());
  return names.length ? names : DEFAULT_COUNTRIES;
}
/** "India", "India and Nepal", "India, Nepal and Sri Lanka". */
export const listNames = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
/** Whether the role is fully remote (its work mode label says so; remote unless it says otherwise). */
export const isRemoteRole = (content) => /remote/i.test(content?.labels?.workMode || "remote");

/** Markdown to plain sentences for search snippets (no markup, collapsed spacing). */
export function plainText(markdown = "") {
  return String(markdown)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`|~-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether people can apply for this role right now, from the catalog's live values and the role's own window. */
export function roleAcceptsApplications(role, settings = {}, now = Date.now()) {
  return Boolean(isProgramAvailable(role, settings) && roleWindow({ status: "published", ...role }, settings, now).phase === "open");
}

/**
 * A JobPosting for a published, open role. Google only lists postings people can apply to, so a
 * closed role gets none. HTML in the description is limited to what the role's text contains.
 */
export function jobPostingSchema(role, settings = {}, { now = Date.now(), datePosted, origin, organization } = {}) {
  const site = String(origin || "https://www.olentratechnologies.com").replace(/\/$/, "");
  if (!role?.content || !roleAcceptsApplications(role, settings, now)) return null;
  const content = role.content;
  const details = [content.summary, plainText(content.description)].filter(Boolean).join("\n\n");
  const remote = isRemoteRole(content), countries = applicantCountries(content);
  const list = (title, items) => (items?.length ? `<p><strong>${title}</strong></p><ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "");
  const description = [
    details && `<p>${escapeHtml(details).replace(/\n\n/g, "</p><p>")}</p>`,
    list("What you'll work on", content.workAreas),
    list("What you'll gain", role.stipend > 0 ? [...(content.benefits || []), ...(content.paidBenefits || [])] : content.benefits),
    list("Helpful skills", content.skills),
    // Google asks the description to say where remote applicants may be, matching applicantLocationRequirements.
    remote && `<p>This internship is fully remote and open to applicants located in ${escapeHtml(listNames(countries))}.</p>`,
  ].filter(Boolean).join("");
  // The role's own deadline (or the program's, for a role that follows it).
  const deadline = deadlineTime(roleWindow({ status: "published", ...role }, settings, now).closesAt);
  const locations = countries.map((name) => ({ "@type": "Country", name }));
  return {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: content.name,
    description,
    identifier: { "@type": "PropertyValue", name: organization?.name || "Olentra Technologies", value: role.id },
    datePosted: (datePosted || role.publishedAt || new Date(now).toISOString()).slice(0, 10),
    ...(deadline !== null ? { validThrough: new Date(deadline).toISOString() } : {}),
    employmentType: "INTERN",
    hiringOrganization: { "@type": "Organization", name: organization?.name || "Olentra Technologies", sameAs: site, ...(organization?.logo ? { logo: organization.logo } : {}) },
    ...(remote
      ? { jobLocationType: "TELECOMMUTE", applicantLocationRequirements: locations.length === 1 ? locations[0] : locations }
      : { jobLocation: { "@type": "Place", address: { "@type": "PostalAddress", addressCountry: "IN" } } }),
    ...(role.stipend > 0 ? { baseSalary: { "@type": "MonetaryAmount", currency: "INR", value: { "@type": "QuantitativeValue", value: role.stipend, unitText: "MONTH" } } } : {}),
    directApply: true,
    url: `${site}/careers/intern/${role.id}`,
  };
}

export function roleFaqSchema(content) {
  if (!content?.faq?.length) return null;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: content.faq.map((item) => ({ "@type": "Question", name: item.question, acceptedAnswer: { "@type": "Answer", text: plainText(item.answer) } })),
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}
