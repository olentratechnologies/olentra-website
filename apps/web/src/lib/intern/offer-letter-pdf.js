// The letter layout is shared with the backend, so emailed copies and portal views match. A change to it
// rebuilds this site on deploy (scripts/deploy/autodeploy.sh).
import { buildOfferLetterPdfBytes } from "../../../../../backend/realtime-server/src/modules/offer-letter/offer-letter-layout.mjs";

export { buildOfferLetterPdfBytes };

export function downloadOfferLetterPdf(details) {
  // Policy links point at the site the letter was downloaded from (production, staging or local).
  const bytes = buildOfferLetterPdfBytes({ siteOrigin: window.location.origin, ...details });
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Olentra_Offer_Letter_${(details.applicationId || "intern").slice(0, 16)}${details.offerVersion ? `_v${details.offerVersion}` : ""}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
