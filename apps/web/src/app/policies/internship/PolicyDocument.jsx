import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Link2 } from "lucide-react";
import { documentDigest, policyDocuments, policyUrl } from "@/lib/intern/internship-policies.mjs";
import { POLICY_VERSION, POLICY_VERSIONS, policyPath, policyEffectiveDate, policyIssuer } from "@/lib/intern/policy-manifest.mjs";
import { policyVisibility, showPolicyLinks } from "@/lib/intern/policy-routes.mjs";
import { center, internships, policyMetadata, PolicyHeader, InternshipSupport } from "../PolicyHeader";
import PrintButton from "./PrintButton";

function getPolicy({ slug, version }) {
  if (policyVisibility(version) === "hidden") notFound();
  const policy = policyDocuments(version).find((entry) => entry.slug === slug);
  if (!policy) notFound();
  return {
    ...policy,
    path: policyPath(slug, version),
    description: policy.summary,
    title: version ? `${policy.title} · Version ${version}` : policy.title,
    version,
  };
}

export async function documentMetadata({ params }) {
  return policyMetadata(getPolicy(await params));
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const sectionNumber = (index) => String(index + 1).padStart(2, "0");

function Contents({ sections }) {
  return (
    <nav aria-label="On this page" className="mt-4">
      <ol className="space-y-1.5">
        {sections.map(({ heading }, i) => (
          <li key={heading}>
            <a href={`#section-${i + 1}`} className="flex gap-3 py-1 text-sm font-medium text-slate-700 hover:text-blue-700 hover:underline">
              <span className="font-mono text-xs leading-5 text-blue-700">{sectionNumber(i)}</span>{heading}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export default async function PolicyDocument({ params }) {
  const page = getPolicy(await params);
  const { slug, id, version, sections, applies } = page;
  const edition = version || POLICY_VERSION;
  const effective = policyEffectiveDate(edition);
  const datedPath = policyPath(slug, edition);
  const digest = await documentDigest(slug, edition);
  const documents = policyDocuments(edition);
  const versions = POLICY_VERSIONS.filter((v) => policyVisibility(v) === "published" && policyDocuments(v).some((p) => p.slug === slug));
  const hasCurrent = showPolicyLinks && policyDocuments().some((p) => p.slug === slug);
  const crumbs = showPolicyLinks ? [center, internships, page] : [page];

  return (
    <>
      <PolicyHeader pages={crumbs} version={version}>
        <div className="mt-6 flex flex-wrap items-center justify-between gap-5 border-t border-slate-200 pt-5">
          <dl className="flex flex-wrap gap-x-7 gap-y-3 text-sm text-slate-600 print:text-xs [&_dd]:mt-1 [&_dd]:font-semibold [&_dd]:text-slate-900">
            <div><dt>Reference</dt><dd className="font-mono">{id}</dd></div>
            <div><dt>Version</dt><dd>{edition}</dd></div>
            <div><dt>Effective date</dt><dd>{effective ? <time dateTime={effective}>{dateFormat.format(new Date(effective))}</time> : "Pending approval"}</dd></div>
            <div><dt>Issuer</dt><dd>{policyIssuer(edition) || "Pending confirmation"}</dd></div>
            <div><dt>Content digest</dt><dd className="font-mono" title={"SHA-256 " + digest}>{digest.slice(0, 12)}<span className="hidden print:inline">{digest.slice(12)}</span></dd></div>
          </dl>
          <div className="flex flex-wrap items-center gap-5 print:hidden">
            {version ? hasCurrent && (
              <Link href={policyPath(slug)} className="text-sm font-semibold text-blue-700 hover:underline">Latest version</Link>
            ) : (
              <Link href={datedPath} className="inline-flex items-center gap-2 text-sm font-semibold text-blue-700 hover:underline">
                <Link2 size={16} aria-hidden="true" /> Version permalink
              </Link>
            )}
            <PrintButton />
          </div>
        </div>
        {applies && (
          <section aria-labelledby="policy-scope" className="mt-6 rounded-xl border border-slate-200 bg-slate-50 px-5 py-4 print:mt-3 print:border-slate-400 print:bg-white print:px-3 print:py-2">
            <h2 id="policy-scope" className="text-sm font-bold text-slate-950">Applicability and scope</h2>
            <p className="mt-1.5 max-w-4xl text-sm leading-relaxed text-slate-700 print:text-xs print:text-black">{applies}</p>
          </section>
        )}
      </PolicyHeader>
      <div className="mx-auto grid max-w-6xl items-start gap-5 px-5 py-8 sm:px-8 lg:grid-cols-[minmax(14rem,1fr)_minmax(0,2.7fr)] lg:gap-10 lg:py-12 print:block print:px-0 print:py-3">
        <aside className="rounded-xl border border-slate-200 bg-white p-5 lg:sticky lg:top-28 lg:max-h-[calc(100vh-9rem)] lg:overflow-y-auto print:hidden" data-lenis-prevent="">
          <div className="hidden lg:block">
            <h2 className="text-sm font-bold text-slate-950">On this page</h2>
            <Contents sections={sections} />
          </div>
          <details className="lg:hidden">
            <summary className="cursor-pointer text-sm font-bold">On this page</summary>
            <Contents sections={sections} />
          </details>
        </aside>
        <article className="min-w-0 [overflow-wrap:anywhere]">
          {version && version !== POLICY_VERSION && (
            <p className="mb-6 border-l-4 border-blue-600 bg-blue-50 p-4 text-sm text-blue-950">
              This is a previous version. Check the version listed in your offer for the terms that apply to you.
            </p>
          )}
          <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white px-6 sm:px-10 print:divide-none print:border-none print:px-0">
            {sections.map(({ heading, paragraphs, rows }, i) => (
              <section key={heading} id={`section-${i + 1}`} data-theme="light" className="scroll-mt-28 py-8 print:py-3">
                <h2 className="mb-4 flex items-baseline gap-3 text-balance text-xl font-bold tracking-tight sm:text-2xl print:mb-2 print:break-after-avoid print:text-base">
                  <span className="font-mono text-sm text-blue-700">{sectionNumber(i)}</span>{heading}
                </h2>
                {paragraphs.map((paragraph) => (
                  <p key={paragraph} className="mt-3 leading-7 text-slate-700 print:mt-2 print:text-sm print:text-black">{paragraph}</p>
                ))}
                {rows && (
                  <table className="mt-5 w-full border-collapse text-left text-sm print:mt-2 print:text-xs">
                    <caption className="sr-only">{heading}</caption>
                    <thead className="border-b-2 border-slate-300 text-slate-950">
                      <tr><th scope="col" className="w-2/5 py-2 pr-4 font-bold">Provision</th><th scope="col" className="py-2 font-bold">What applies</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {rows.map(([term, detail]) => (
                        <tr key={term} className="align-top print:break-inside-avoid">
                          <th scope="row" className="py-3 pr-4 font-semibold text-slate-950 print:py-1">{term}</th>
                          <td className="py-3 leading-6 text-slate-700 print:py-1 print:text-black">{detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            ))}
          </div>
          <p className="mt-6 hidden text-xs leading-relaxed text-black print:block">
            {id} · Version {edition} · {effective ? "Effective " + dateFormat.format(new Date(effective)) : "Draft pending approval"} · SHA-256 {digest}
            <br />Permanent text: {policyUrl(slug, edition)}
          </p>
          <div className="mt-9 print:hidden">
            {versions.length > 1 && (
              <nav aria-label="Version history" className="mb-7 flex flex-wrap items-center gap-4 text-sm">
                <h2 className="font-bold">Version history</h2>
                {versions.map((v) => (
                  <Link key={v} href={policyPath(slug, v)} aria-current={edition === v ? "true" : undefined} className="text-blue-700 hover:underline">
                    Version {v} · {dateFormat.format(new Date(policyEffectiveDate(v)))}
                  </Link>
                ))}
              </nav>
            )}
            <h2 className="mb-3 text-lg font-bold">Related policies</h2>
            <ul className="divide-y divide-slate-200 text-sm">
              {documents.filter((p) => p.slug !== slug).map((related) => (
                <li key={related.slug}>
                  <Link href={policyPath(related.slug, version)} className="flex items-center justify-between gap-3 py-3 font-semibold text-blue-700 hover:underline">
                    {related.title} <ArrowRight size={16} aria-hidden="true" className="shrink-0" />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <InternshipSupport />
        </article>
      </div>
    </>
  );
}
