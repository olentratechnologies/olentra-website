import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { policyDocuments, policyPath } from "@/lib/intern/internship-policies.mjs";
import { showPolicyLinks } from "@/lib/intern/policy-routes.mjs";
import { center, internships, policyMetadata, PolicyHeader, InternshipSupport } from "../PolicyHeader";

export const metadata = policyMetadata(internships);

export default function InternshipPoliciesPage() {
  if (!showPolicyLinks) notFound();
  return (
    <>
      <PolicyHeader pages={[center, internships]} />
      <div className="mx-auto max-w-6xl px-5 py-9 sm:px-8 md:py-12">
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {policyDocuments().map(({ slug, id, title, summary, applies }) => (
            <li key={slug}>
              <Link href={policyPath(slug)} className="group grid items-center gap-x-5 gap-y-2 p-5 hover:bg-blue-50/60 focus-visible:-outline-offset-4 sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:p-7">
                <span className="font-mono text-xs font-semibold tracking-wider text-blue-700">{id}</span>
                <div>
                  <h2 className="text-xl font-bold tracking-tight text-slate-950 group-hover:text-blue-700">{title}</h2>
                  <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600 sm:text-base">{summary}</p>
                  <p className="mt-2 max-w-2xl text-xs leading-relaxed text-slate-500 sm:text-sm"><span className="font-semibold text-slate-700">Applies to:</span> {applies}</p>
                </div>
                <ArrowRight size={20} aria-hidden="true" className="hidden text-blue-700 sm:block" />
              </Link>
            </li>
          ))}
        </ul>
        <InternshipSupport />
      </div>
    </>
  );
}
