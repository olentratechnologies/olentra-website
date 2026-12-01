// Structured data for one internship role: a schema.org JobPosting (Google Jobs) and the
// role's FAQPage. Pure functions so they can be tested without rendering.
import { deadlineTime } from "./application-deadline.mjs";
import { isProgramAvailable } from "./program-availability.mjs";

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

/** Whether people can apply for this role right now, from the catalog's live values. */
export function roleAcceptsApplications(role, settings = {}, now = Date.now()) {
  const deadline = deadlineTime(settings.applicationDeadline);
  return Boolean(isProgramAvailable(role, settings) && (deadline === null || deadline > now));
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
  const list = (title, items) => (items?.length ? `<p><strong>${title}</strong></p><ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "");
  const description = [
    details && `<p>${escapeHtml(details).replace(/\n\n/g, "</p><p>")}</p>`,
    list("What you'll work on", content.workAreas),
    list("What you'll gain", role.stipend > 0 ? [...(content.benefits || []), ...(content.paidBenefits || [])] : content.benefits),
    list("Helpful skills", content.skills),
  ].filter(Boolean).join("");
  const deadline = deadlineTime(settings.applicationDeadline);
  const remote = /remote/i.test(content.labels?.workMode || "remote");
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
      ? { jobLocationType: "TELECOMMUTE", applicantLocationRequirements: { "@type": "Country", name: "India" } }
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
