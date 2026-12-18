# Internship policies and versioned offer terms

Public internship policies, versioned offer terms and the candidate's digital acceptance share one registry. The website, offer letters (browser and server), emails, the candidate portal and the admin dashboard all read from it.

## Source of truth

| File | Holds |
|---|---|
| `backend/realtime-server/src/modules/programs/policy-manifest.mjs` | Editions (`POLICY_VERSION`, `POLICY_VERSIONS`), each edition's approved **issuer** and **effective date**, and the policy URL paths |
| `backend/realtime-server/src/modules/programs/internship-policies.mjs` | Approved text of POL-INT-001…005, the offer-letter clauses for the Standard and Extended / Team Lead profiles, the acknowledgement wording, content digests and `policyRegistry()` |
| `backend/realtime-server/src/modules/programs/internship-policy-release.ts` | The issuance gate for new offers (`policyForIssue`) |
| `apps/web/src/lib/intern/policy-manifest.mjs`, `internship-policies.mjs` | Re-exports of the two backend files. Never edit these copies. |
| `apps/web/src/lib/intern/policy-routes.mjs` | Whether pages are published, draft (preview only) or hidden |

Every document carries a reference ID, version, effective date, applicability and scope, numbered sections, and a SHA-256 **content digest** (`documentDigest`). Each offer stores a **policy digest** (`policyDigest`), which binds the profile, edition, issuer, effective date, all five documents, the offer clauses and the acknowledgement wording.

## Two separate gates

1. **Publishing (website).** An edition is published once it has both an `issuer` and an `effectiveDate` in `policy-manifest.mjs`. Until then the `/policies` routes return 404 in production. They render as "Draft · Pending approval" (noindex) in development, or where `NEXT_PUBLIC_INTERNSHIP_POLICY_PREVIEW=1`. Only published canonical URLs go into the sitemap. Version permalinks (`/versions/<v>`) are always noindex.
2. **Issuance (backend).** Offers include versioned terms only when `INTERNSHIP_POLICY_VERSION` equals `POLICY_VERSION` and that edition is published and already in effect. Without the flag, offers are issued exactly as before: no policy snapshot, legacy letter wording.

The issuer and effective date are a reviewed source change, not an environment setting. That way the public text, the letters and the digests cannot drift between servers.

## What an offer records

- **Offer snapshot**, on `offers` and the immutable `offer_versions` row: `policy {profile, version, issuer, effectiveDate, digest}`, plus `payType` (stipend or commission).
- **Acceptance receipt** (`policyAcceptance`), written once, in the same transaction as the decision:
  - application ID, offer ID and offer version;
  - policy version, policy IDs and digest;
  - the exact acknowledgement wording;
  - the authenticated account ID and typed name;
  - a server UTC timestamp (shown to people in IST);
  - the IP address and browser of the connection, set by the server for `offer.accept`, `offer.revision.accept` and `offer.confirmPolicy` (any value the browser sends is dropped);
  - `method: "portal"`.
- The server rejects:
  - a missing checkbox or a name that doesn't match the offer;
  - a stale digest or a revised offer;
  - another candidate's offer;
  - a staff account acting for the candidate.
- **Revisions.** An admin may keep the original terms or choose a new profile. The candidate must accept a revision that carries policy terms with a fresh signature. The accepted terms stay in force until then; decline, expiry and withdrawal leave them unchanged.
- **In-person (direct) enrolment.** The agreement note stays on the enrolment record. The intern must still confirm the versioned terms in My application (`offer.confirmPolicy`) before onboarding can be submitted or approved. An onboarding draft or acknowledgement is never treated as contractual acceptance. Confirming sends the "Internship terms confirmed & letter" email with the signed offer letter attached. A revision the intern later accepts keeps the record that they enrolled in person.
- **Links.** Letters and emails link to each document's version permalink for the edition in the offer, on the website named by `INTERNSHIP_SITE_ORIGIN` (letters downloaded in the browser use that site's own address).
- **Assistant.** The Olentra Assistant cannot accept an offer or a revision that carries policy terms; it directs the candidate to My application.

## Operational handbook

Operational procedures stay out of the public policies. They cover:

- company-controlled repositories;
- daily progress and weekly reports;
- backup ownership;
- handover;
- credentials and access removal;
- asset return.

They are provided as the **Project ownership and handover** template in Dashboard → Handbooks → New. An admin reviews, targets and publishes it. Handbook acknowledgements are separate from offer acceptance.

## Releasing an edition (first release or a new one)

1. **Legal review.** Before activation, get sign-off on:
   - notice periods (15 / 7 days) and the 30-day evaluation;
   - worker classification for unpaid, stipend and commission roles;
   - the IP assignment wording and settlement timelines;
   - Code of Conduct reporting channels, including any Internal Committee required under applicable anti-harassment law.
2. **Contracting entity.** Confirm the legal entity. The website footer currently says "Olentra Ltd."; older letters and the onboarding agreement say "Olentra Technologies Pvt. Ltd.".
3. **Approve the edition.** In `policy-manifest.mjs`, set the edition's `issuer` and `effectiveDate` (YYYY-MM-DD). Commit it as its own reviewed change.
4. **Deploy the website first.** Check that every `/policies` URL returns 200, that `/versions/<v>` is noindex and that the sitemap lists the seven canonical URLs.
5. **Deploy the backend**, then set `INTERNSHIP_POLICY_VERSION=<v>` and restart it.
6. **Run a full lifecycle with test accounts:**
   1. a Standard offer;
   2. an Extended offer;
   3. a commission offer;
   4. a revision with a new profile;
   5. a direct enrolment followed by portal confirmation.

   Check the email, the PDF attachment, the dashboard status and the stored receipt for each.
7. **Monitor** routing errors (404s under `/policies`), `CONFLICT` and `INVALID_REQUEST` errors on `offer.accept`, `offer.revision.accept` and `offer.confirmPolicy`, PDF generation and the email outbox.

### Changing text after release

Never edit a released edition. Copy it as a new edition: add it to `releases` with `issuer: null` and `effectiveDate: null`, add it to `editions` in `internship-policies.mjs`, then bump `POLICY_VERSION`. Keep every existing digest vector in `tests/unit/internship-policies.test.ts` and add vectors for the new edition. The earlier edition stays at its `/versions/<v>` URL, and existing offers keep citing it.

### Rollback

- Unset `INTERNSHIP_POLICY_VERSION` and restart the backend. New offers revert to the legacy flow. Issued offers, receipts and letters are unchanged, and open versioned offers can still be accepted against their stored edition.
- Never remove a published edition from `policy-manifest.mjs`, and never clear its issuer or date. Offers and letters link to its permanent URL.

## Tests

- `npm run realtime:test`: backend unit and contract tests, including locked digests and letter bytes.
- The integration suites (`tests/integration/offer-agreement.test.ts` covers consent, revisions, direct enrolment and legacy offers) run automatically in CI on every push to `main`. To run them locally:
  1. Set `INTERNSHIP_TEST_MONGODB_URI` to a separate MongoDB Atlas test database. Never use the production database: the tests create and drop collections.
  2. Run `npm run realtime:test`.

  Bun loads `backend/realtime-server/.env` into tests, so blank any real storage, email or AI credentials in your shell first.
- `node --test scripts/naming-and-routes.test.mjs` checks that routes match the registry.
- In `apps/web`, `node --test scripts/offer-agreement.test.mjs scripts/intern-offers-model.test.mjs` covers the portal and dashboard behaviour.
