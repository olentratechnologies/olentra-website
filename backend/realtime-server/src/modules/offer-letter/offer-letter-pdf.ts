import type { OfferPolicy, PolicyAcceptance } from "../lifecycle/offer-agreement";
import { buildOfferLetterPdfBytes } from "./offer-letter-layout.mjs";

export type OfferLetterDetails = {
  name: string;
  email: string;
  college?: string;
  program: string;
  startOn?: string;
  endOn?: string;
  stipend?: number;
  stipendPeriod?: string;
  applicationId: string;
  issueDate?: string;
  durationLabel?: string;
  offerVersion?: number;
  workMode?: string;
  payType?: string;
  policy?: OfferPolicy;
  policyAcceptance?: PolicyAcceptance;
};

export function generateOfferLetterPdf(details: OfferLetterDetails): Buffer {
  return Buffer.from(buildOfferLetterPdfBytes(details));
}
