import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, ArrowUpRight, GraduationCap } from "lucide-react";
import { showPolicyLinks } from "@/lib/intern/policy-routes.mjs";
import { center, internships, policyMetadata, PolicyHeader } from "./PolicyHeader";

export const metadata = policyMetadata(center);
const websitePolicies = [
  ["Privacy Policy", "/privacy-policy"],
  ["Terms of Service", "/terms-of-service"],
  ["Cookie Policy", "/cookie-policy"],
  ["Security", "/security"],
  ["Accessibility", "/accessibility"],
];

export default function PolicyCenterPage() {
  if (!showPolicyLinks) notFound();
  return (
    <>
      <PolicyHeader pages={[center]} />
      <div className="mx-auto max-w-6xl px-5 py-10 sm:px-8 md:py-14">
        <Link href={internships.path} className="group flex flex-wrap items-center gap-5 rounded-2xl border border-blue-200 bg-gradient-to-r from-blue-50 to-white p-6 transition-colors hover:border-blue-500 sm:gap-8 sm:p-9">
          <GraduationCap size={44} strokeWidth={1.5} className="text-blue-700" aria-hidden="true" />
          <div className="min-w-0 flex-1 basis-60">
            <h2 className="text-2xl font-extrabold tracking-tight text-blue-950 group-hover:text-blue-700">{internships.title}</h2>
            <p className="mt-2 max-w-xl leading-relaxed text-slate-600">Program terms, leaving an internship, professional conduct, confidentiality, intellectual property and information security.</p>
          </div>
          <span className="inline-flex items-center gap-2 text-sm font-bold text-blue-700">View policies <ArrowRight aria-hidden="true" size={18} /></span>
        </Link>
        <h2 className="mb-4 mt-12 text-xl font-bold">Website policies</h2>
        <ul className="divide-y divide-slate-200 border-y border-slate-200">
          {websitePolicies.map(([title, path]) => (
            <li key={path}>
              <Link href={path} className="flex items-center justify-between py-4 font-semibold text-slate-800 hover:text-blue-700">{title} <ArrowUpRight size={18} aria-hidden="true" /></Link>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
