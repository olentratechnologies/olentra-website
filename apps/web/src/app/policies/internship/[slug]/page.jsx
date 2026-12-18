import { POLICY_SLUGS } from "@/lib/intern/policy-manifest.mjs";
export { default, documentMetadata as generateMetadata } from "../PolicyDocument";

export const dynamicParams = false;
export function generateStaticParams() {
  return POLICY_SLUGS.map((slug) => ({ slug }));
}
