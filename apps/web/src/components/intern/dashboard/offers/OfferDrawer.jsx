"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowDownToLine, ArrowUpRight, ChevronDown, ChevronUp, Copy, ExternalLink } from "lucide-react";
import OfferPolicyReview from "../../OfferPolicyReview";
import { compensationLabel } from "@/lib/intern/internship-policies.mjs";
import { useDashboard } from "../DashboardProvider";
import { ScheduleBadge } from "../ScheduleSplit";
import { buildOfferLetterPdfBytes, downloadOfferLetterPdf } from "@/lib/intern/offer-letter-pdf.js";
import { AGREEMENT_HELP, OFFER_TYPES, STATUS_HELP, deadlineInfo, letterDetails, termsInfo } from "@/lib/intern/offers-model.mjs";
import { Avatar, Button, Drawer, ErrorState, IconButton, Pill, SkeletonRows, StatusPill, TabSet, cx, formatDay, formatExact, kitStyles, useHotkeys, useNow } from "../kit";
import styles from "./offers-workspace.module.css";

export const TYPE_TONES = { formal: "blue", instant: "purple", direct: "teal" };

/**
 * One offer without leaving the list: its status and deadline, the terms, every version sent to
 * this applicant, and the letter itself (built in the browser, exactly as the student gets it).
 * J / K or the arrows step through the offers on the current page.
 *
 * The workspace looks the offer up inside the chosen schedule (`row`, `versions`). Until that lookup
 * confirms it (`confirmed`), a row from the list can stand in so the panel opens at once, but the
 * letter, download and copy actions stay off. `rows` (for J / K) is empty while the list on screen
 * belongs to an earlier query.
 */
export default function OfferDrawer({ offerId, row, versions, confirmed, loading, error, onRetry, rows, loadedAt, panel, onPanel, onSelect, onClose, returnFocus }) {
  const { notify } = useDashboard();
  const now = useNow(60_000);
  const index = rows.findIndex((item) => item.id === offerId);
  const previous = index > 0 ? rows[index - 1] : null, next = index >= 0 && index < rows.length - 1 ? rows[index + 1] : null;
  useHotkeys({ j: () => next && onSelect(next.id), k: () => previous && onSelect(previous.id) }, { enabled: Boolean(offerId), inDialogs: ["j", "k"] });

  // The letter is built only when its tab is open, and released when it closes.
  const [letterUrl, setLetterUrl] = useState(null);
  const letterRow = panel === "letter" && confirmed ? row : null;
  const letterKey = letterRow ? `${letterRow.id}|${letterRow.status}|${letterRow.policy?.digest || ""}|${letterRow.policyAcceptance?.acceptedAt || ""}` : "";
  useEffect(() => {
    if (!letterRow) { setLetterUrl(null); return undefined; }
    const url = URL.createObjectURL(new Blob([buildOfferLetterPdfBytes(letterDetails(letterRow))], { type: "application/pdf" }));
    setLetterUrl(url);
    return () => URL.revokeObjectURL(url);
    // Rebuilt only when a different offer (or its status) is shown, not on every list refresh.
  }, [letterKey]);

  async function copyId() {
    if (!confirmed) return;
    try { await navigator.clipboard.writeText(row.applicationId); notify("Application ID copied."); } catch { notify("Couldn’t copy. Select the ID and copy it instead."); }
  }

  const info = row ? deadlineInfo(row, now, loadedAt || now) : null;
  return (
    <Drawer open={Boolean(offerId)} onOpenChange={(open) => { if (!open) onClose(); }} width={760} returnFocus={returnFocus}
      title={row ? row.name || "Applicant" : "Loading offer…"}
      description={row ? row.email : " "}
      header={row ? <Avatar name={row.name} size={40} /> : null}
      actions={rows.length > 1 && index >= 0 ? (
        <span className={styles.drawerNav}>
          <IconButton label="Previous offer (K)" icon={ChevronUp} disabled={!previous} onClick={() => previous && onSelect(previous.id)} />
          <IconButton label="Next offer (J)" icon={ChevronDown} disabled={!next} onClick={() => next && onSelect(next.id)} />
        </span>
      ) : null}
      footer={row ? (
        <>
          <Link className={cx(kitStyles.button, styles.footerLink)} href={`/intern/dashboard/applications/${encodeURIComponent(row.applicationId)}`}>
            Open applicant <ArrowUpRight size={15} aria-hidden="true" />
          </Link>
          <Button variant="primary" icon={ArrowDownToLine} disabled={!confirmed} title={confirmed ? undefined : "Checking this offer…"} onClick={() => { if (confirmed) downloadOfferLetterPdf(letterDetails(row)); }}>Download letter (PDF)</Button>
        </>
      ) : null}>
      {!row ? (
        error ? <ErrorState message="This offer couldn't load." onRetry={onRetry} /> : <SkeletonRows rows={6} />
      ) : (
        <div className={styles.drawerStack}>
          <div className={styles.summary}>
            <div className={styles.summaryPills}>
              <StatusPill status={row.status} />
              <Pill tone={TYPE_TONES[row.type]} dot={false}>{OFFER_TYPES[row.type]}</Pill>
              <span className={styles.versionTag}>Version {row.version}{row.current ? " · current" : ""}</span>
              <ScheduleBadge schedule={row.scheduleId} />
            </div>
            <p className={styles.summaryText}>{row.type === "direct" && row.status === "Accepted" ? "Enrolment recorded in person." : STATUS_HELP[row.status]}</p>
            {row.status === "Open" && (info?.at || info?.stale) && (
              <p className={cx(kitStyles.toned, styles.deadlineBanner)} data-tone={info.tone}>
                {info.stale ? <><strong>Deadline extended.</strong> The new date is on the applicant’s page; the original was {formatExact(row.expiresOn)}.</>
                  : info.label === "Deadline passed" ? <><strong>The deadline just passed</strong> ({formatExact(info.at)}). Refresh to see it as expired.</>
                    : <><strong>{info.label}</strong> to respond, until {formatExact(info.at)}.</>}
              </p>
            )}
          </div>
          <TabSet value={panel} onChange={onPanel} label="Offer" items={[
            {
              value: "details", label: "Details",
              content: (
                <div className={styles.drawerStack}>
                  <dl className={styles.facts}>
                    <div><dt>Role</dt><dd>{row.program || "—"}</dd></div>
                    <div><dt>College</dt><dd>{row.college || "—"}</dd></div>
                    <div><dt>Internship</dt><dd>{row.startOn ? `${formatDay(row.startOn)} → ${row.endOn ? formatDay(row.endOn) : "—"}` : "—"}</dd></div>
                    <div><dt>Duration</dt><dd>{row.durationLabel || "—"}</dd></div>
                    <div><dt>Schedule</dt><dd>{row.schedule || "—"}{row.workMode ? ` · ${row.workMode === "remote" ? "Remote" : row.workMode}` : ""}</dd></div>
                    <div><dt>Compensation</dt><dd>{compensationLabel(row)}</dd></div>
                    <div><dt>Sent</dt><dd>{row.sentOn ? formatExact(row.sentOn) : "—"}</dd></div>
                    <div><dt>{["Open", "Expired"].includes(row.status) ? "Respond by" : "Decided"}</dt><dd>{info?.stale ? "Extended (see the applicant’s page)" : ["Open", "Expired"].includes(row.status) ? (row.expiresOn ? formatExact(row.expiresOn) : "—") : row.decidedOn ? formatExact(row.decidedOn) : "—"}</dd></div>
                    <div className={styles.factWide}>
                      <dt>Application ID</dt>
                      <dd className={styles.idLine}><code>{row.applicationId}</code><IconButton label="Copy application ID" icon={Copy} size="sm" disabled={!confirmed} onClick={() => void copyId()} /></dd>
                    </div>
                  </dl>
                  {confirmed && <OfferPolicyReview offer={row} />}
                  <section aria-labelledby="offer-versions-title">
                    <h3 id="offer-versions-title" className={styles.subhead}>Versions sent to {row.name?.split(" ")[0] || "this applicant"}</h3>
                    {loading && !versions.length ? <SkeletonRows rows={2} height={44} /> : (
                      <ol className={styles.versions}>
                        {versions.map((version) => {
                          // Each version's own terms, and whether the intern confirmed exactly those.
                          const terms = termsInfo(version);
                          const flagged = terms.state === "due" || terms.state === "new-terms";
                          return (
                            <li key={version.id}>
                              <button type="button" className={styles.versionRow} aria-current={version.id === row.id ? "true" : undefined} onClick={() => onSelect(version.id)}>
                                <span className={styles.versionNumber}>v{version.version}</span>
                                <span className={styles.versionText}>
                                  <strong>{OFFER_TYPES[version.type]}{version.current ? " · current" : ""}</strong>
                                  <small>Sent {version.sentOn ? formatExact(version.sentOn) : "—"}{version.startOn ? ` · starts ${formatDay(version.startOn)}` : ""}</small>
                                  <small title={terms.state === "confirmed" && terms.at ? `Confirmed in the portal ${formatExact(terms.at)}` : flagged ? AGREEMENT_HELP[version.agreement] : undefined}>
                                    {terms.state === "legacy" ? "Legacy terms (before versioned policies)"
                                      : `Terms ${terms.label} · ${terms.state === "confirmed" && terms.at ? `Confirmed ${formatExact(terms.at)}` : terms.stateLabel}`}
                                  </small>
                                </span>
                                <span className={styles.summaryPills}>
                                  {flagged && <Pill tone={terms.tone} dot={false}>{terms.stateLabel}</Pill>}
                                  <StatusPill status={version.status} />
                                </span>
                              </button>
                            </li>
                          );
                        })}
                        {!versions.length && <li className={styles.muted}>Only this version.</li>}
                      </ol>
                    )}
                  </section>
                </div>
              ),
            },
            {
              value: "letter", label: "Letter",
              content: (
                <div className={styles.letter}>
                  <p className={styles.letterNote}>{row.status === "Accepted" ? "This is the letter the student received." : "The student receives this letter when they accept."}</p>
                  <div className={styles.letterTools}>
                    <Button icon={ExternalLink} disabled={!letterUrl || !confirmed} onClick={() => letterUrl && confirmed && window.open(letterUrl, "_blank", "noopener")}>Open in new tab</Button>
                  </div>
                  {letterUrl ? <iframe className={styles.letterFrame} src={letterUrl} title={`Offer letter for ${row.name}`} /> : <SkeletonRows rows={8} />}
                </div>
              ),
            },
          ]} />
        </div>
      )}
    </Drawer>
  );
}
