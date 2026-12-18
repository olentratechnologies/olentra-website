import Link from "next/link";
import { ChevronRight, Mail } from "lucide-react";
import JsonLd from "@/components/JsonLd";
import { buildMetadata, breadcrumbSchema } from "@/lib/seo";
import { DEFAULT_CAREERS_CONTENT } from "@/lib/intern/careers-content.mjs";
import { POLICY_CENTER, INTERNSHIP_POLICIES, policyVisibility } from "@/lib/intern/policy-routes.mjs";

export const center = {
  title: "Policy Center",
  path: POLICY_CENTER,
  description: "Find Olentra’s internship policies and the terms that apply when you use our website.",
};
export const internships = {
  title: "Internship Policies",
  path: INTERNSHIP_POLICIES,
  description: "Review the responsibilities you take on when you join Olentra, how we support your work and what happens when your internship ends.",
};

export function policyMetadata({ title, path, description, version }) {
  const metadata = buildMetadata({ title, path, description });
  return {
    ...metadata,
    title: { absolute: metadata.title },
    ...(version || policyVisibility() !== "published" ? { robots: { index: false, follow: true } } : {}),
  };
}

export function PolicyHeader({ pages, version, children }) {
  const { title, description } = pages.at(-1);
  const crumbs = [{ name: "Home", path: "/" }, ...pages.map((page) => ({ name: page.title, path: page.path }))];
  return (
    <section className="border-b border-slate-200 bg-white pb-9 pt-28 md:pb-12 md:pt-36 print:pb-4 print:pt-0" aria-labelledby="policy-title">
      <div className="mx-auto max-w-6xl px-5 sm:px-8 print:px-0">
        <JsonLd data={breadcrumbSchema(crumbs)} />
        <nav aria-label="Breadcrumb" className="mb-8 print:hidden">
          <ol className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-600">
            {crumbs.map(({ name, path }, i) => (
              <li key={path} className="flex items-center gap-2">
                {i > 0 && <ChevronRight className="shrink-0 text-slate-400" size={15} aria-hidden="true" />}
                {i === crumbs.length - 1 ? <span aria-current="page">{name}</span> : (
                  <Link href={path} className="hover:text-blue-700 hover:underline">{name}</Link>
                )}
              </li>
            ))}
          </ol>
        </nav>
        <h1 id="policy-title" className="max-w-4xl text-balance text-3xl font-extrabold tracking-tight text-slate-950 sm:text-4xl md:text-5xl print:text-3xl">{title}</h1>
        <p className="mt-4 max-w-3xl text-pretty leading-relaxed text-slate-600 sm:text-lg print:text-sm">{description}</p>
        {policyVisibility(version) === "draft" && (
          <p className="mt-5 border-l-4 border-amber-500 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-950">
            <strong>Draft · Pending approval</strong> — These proposed internship policies have no effective date. Your current agreement remains unchanged.
          </p>
        )}
        {children}
      </div>
    </section>
  );
}

export function InternshipSupport() {
  const email = DEFAULT_CAREERS_CONTENT.contactEmail;
  return (
    <div className="mt-10 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-t border-slate-200 pt-6 text-sm print:mt-5">
      <h2 className="font-bold">Questions about your internship?</h2>
      <a href={`mailto:${email}`} className="inline-flex min-w-0 items-center gap-2 font-semibold text-blue-700 hover:underline">
        <Mail aria-hidden="true" size={16} className="shrink-0" /><span className="[overflow-wrap:anywhere]">{email}</span>
      </a>
    </div>
  );
}
