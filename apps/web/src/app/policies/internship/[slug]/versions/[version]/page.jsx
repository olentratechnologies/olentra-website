import { POLICY_SLUGS, POLICY_VERSIONS } from "@/lib/intern/policy-manifest.mjs";
export { default, documentMetadata as generateMetadata } from "../../../PolicyDocument";

export const dynamicParams = false;
export function generateStaticParams() {
  return POLICY_VERSIONS.flatMap((version) => POLICY_SLUGS.map((slug) => ({ slug, version })));
}
