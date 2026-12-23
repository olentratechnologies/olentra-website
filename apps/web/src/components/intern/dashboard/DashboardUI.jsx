"use client";

import Link from "next/link";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronLeft, ChevronRight, CircleCheck, Clock3, FileText, Filter, MoreHorizontal, Rocket, Search, SearchX, Star, Trophy, Users, X } from "lucide-react";
import { KitProvider, KpiTile } from "./kit";
// The --ws-* size and motion tokens the shared styles below use (also loaded by ./kit).
import "@olentra/ui/theme/workspace-foundation.css";
import styles from "./pages.module.css";
import dashboardStyles from "./dashboard.module.css";
import { csvCell } from "@/lib/csv-cell.mjs";
import { useInternship } from "../InternshipProvider";

export const formatDate = (value) =>
  value
    ? new Date(`${String(value).slice(0, 10)}T12:00:00`).toLocaleDateString(
        "en-US",
        { month: "short", day: "numeric", year: "numeric" },
      )
    : "—";
export function Button({
  variant = "primary",
  className = "",
  children,
  ...props
}) {
  return (
    <button
      type="button"
      className={`${styles.button} ${styles[variant] || ""} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
export function PageHeader({ title, description, children }) {
  return (
    <div className={styles.pageHeader}>
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      <div className={styles.actions}>{children}</div>
    </div>
  );
}
export function Panel({ children, className = "", ...props }) {
  return (
    <section className={`${styles.panel} ${className}`} {...props}>
      {children}
    </section>
  );
}
const STAT_TONES = { blue: "blue", green: "green", purple: "purple", orange: "warning", pink: "danger", danger: "danger", warning: "warning", teal: "teal" };
const STAT_ICONS = { users: Users, clock: Clock3, check: CircleCheck, trophy: Trophy, star: Star, rocket: Rocket, application: FileText };
/**
 * Summary cards, drawn as the workspace kit's headline tiles. An item with `onSelect` is a toggle
 * (`active` marks the card whose filter is on, and `scrollTo` is scrolled into view after a click, so
 * the filtered list shows); one with `href` is a link to another page; anything else is a plain card.
 * A value that isn't a number (such as "—" while loading, or "4.5") is shown as given.
 */
export function StatCards({ items, scrollTo = null }) {
  const select = (item) => {
    // A card that opens a dialog instead of filtering returns false, so the page behind doesn't scroll.
    if (item.onSelect() === false) return;
    const target = scrollTo?.current;
    if (!target) return;
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const go = () => target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    // After the filter re-renders; and once more when the filtered list has loaded, since the page can be
    // too short to scroll that far while it loads.
    requestAnimationFrame(go);
    setTimeout(() => { if (Math.abs(target.getBoundingClientRect().top) > 24) go(); }, 700);
  };
  return (
    <KitProvider>
      <div className={styles.statGrid}>
        {items.map((item, index) => {
          const numeric = typeof item.value === "number";
          return (
            <KpiTile key={item.id || item.label} label={item.label} value={numeric ? item.value : 0} tone={STAT_TONES[item.tone] || "blue"} icon={STAT_ICONS[item.icon]}
              hint={item.hint} stagger={index} trend={item.trend} delta={item.change != null ? { value: item.change } : undefined}
              empty={!numeric && (item.value === "—" || item.value == null)} format={numeric ? undefined : () => String(item.value)}
              href={item.onSelect ? undefined : item.href} selected={Boolean(item.active)} onSelect={item.onSelect ? () => select(item) : undefined} />
          );
        })}
      </div>
    </KitProvider>
  );
}
export function Tabs({ items, value, onChange, label = "Page sections" }) {
  return (
    <div className={styles.tabs} role="tablist" aria-label={label}>
      {items.map((item, index) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={value === item.id}
          onClick={() => onChange(item.id)}
          onKeyDown={(event) => {
            if (
              ["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)
            ) {
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? items.length - 1
                    : (index +
                        (event.key === "ArrowRight" ? 1 : -1) +
                        items.length) %
                      items.length;
              onChange(items[next].id);
              event.currentTarget.parentElement.children[next]?.focus();
            }
          }}
          tabIndex={value === item.id ? 0 : -1}
        >
          {item.label}
          {item.count != null && (
            <span> ({Number(item.count).toLocaleString("en-US")})</span>
          )}
        </button>
      ))}
    </div>
  );
}
export function Avatar({ person, size = 32 }) {
  return (
    <span
      className={styles.avatar}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, size * 0.3),
        "--avatar-color": person?.avatarColor || "#b8cefb",
      }}
      aria-hidden="true"
    >
      {person?.initials ||
        person?.name
          ?.split(" ")
          .slice(0, 2)
          .map((part) => part[0])
          .join("") ||
        "IN"}
    </span>
  );
}
/** A role's name with its accent colour, looked up from the workspace's list of roles. */
export function TrackBadge({ programId, label }) {
  const { data } = useInternship();
  const program = (data?.programs || []).find((item) => item.id === programId);
  return (
    <span className={styles.trackBadge} data-track={programId} style={{ "--track-dot": program?.accent || "#2583ff" }}>
      {label || program?.name || "Internship"}
    </span>
  );
}
export const AI_RECOMMENDATIONS = ["Strongly recommended", "Recommended", "Maybe", "Not recommended", "Needs manual review"];
// Resume recommendations, and the assignment readiness levels on the same scale.
const aiTone = (recommendation) => ({ "Strongly recommended": "strong", Recommended: "good", Maybe: "maybe", "Not recommended": "low", "Needs manual review": "manual", "Enterprise-ready": "strong", "Ready with mentoring": "good", "Needs more practice": "maybe", "Not ready": "low" })[recommendation] || "none";

/** The AI's recommendation for an application, or its progress while the review runs. */
export function AiRecommendationBadge({ application }) {
  const status = application?.aiReviewStatus;
  if (status === "pending") return <span className={styles.aiBadge} data-tone="pending">Reviewing…</span>;
  if (!application?.aiRecommendation) return <span className={styles.aiEmpty} aria-label="No AI review">—</span>;
  return <span className={styles.aiBadge} data-tone={aiTone(application.aiRecommendation)}>{application.aiRecommendation}</span>;
}

/** "7.8 / 10", "Reviewing…" or a dash. */
export function AiScore({ application }) {
  if (application?.aiReviewStatus === "pending") return <span className={styles.aiEmpty}>Reviewing…</span>;
  if (typeof application?.aiScore !== "number") return <span className={styles.aiEmpty} aria-label="No AI score">—</span>;
  return <span className={styles.aiScore}><strong>{application.aiScore.toFixed(1)}</strong><small> / 10</small></span>;
}

export function StatusBadge({ status }) {
  return (
    <span
      className={styles.statusBadge}
      data-status={status?.toLowerCase().replaceAll(" ", "-")}
    >
      {status}
    </span>
  );
}
/**
 * Team bookmark star. Reviewers get a toggle; everyone else only sees the star
 * on bookmarked candidates.
 */
export function BookmarkToggle({ bookmarked, name = "this candidate", by, on, canEdit, busy = false, onToggle, size = 16, className = "" }) {
  const detail = bookmarked ? [by ? `Bookmarked by ${by}` : "Bookmarked", on ? formatDate(on) : ""].filter(Boolean).join(" · ") : "";
  if (!canEdit) {
    if (!bookmarked) return null;
    return (
      <span className={`${styles.bookmarkToggle} ${className}`} data-on="true" role="img" aria-label={detail} title={detail}>
        <Star size={size} aria-hidden="true" fill="currentColor" />
      </span>
    );
  }
  return (
    <button
      type="button"
      className={`${styles.bookmarkToggle} ${className}`}
      data-on={bookmarked ? "true" : undefined}
      aria-pressed={Boolean(bookmarked)}
      aria-label={bookmarked ? `Remove bookmark from ${name}` : `Bookmark ${name}`}
      title={detail || "Bookmark this candidate"}
      disabled={busy}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle?.(!bookmarked);
      }}
    >
      <Star size={size} aria-hidden="true" fill={bookmarked ? "currentColor" : "none"} />
    </button>
  );
}
export function SearchBox({ value, onChange, placeholder = "Search..." }) {
  return (
    <label className={styles.searchBox}>
      <Search size={17} />
      <input
        type="search"
        aria-label={placeholder.replace(/\.+$/, "")}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}
export function FilterMenu({ children }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button>
          <Filter size={15} /> Filter{" "}
          <ChevronRight size={13} style={{ transform: "rotate(90deg)" }} />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={`${dashboardStyles.popover} ${styles.filterPopover}`}
          align="end"
          sideOffset={8}
          collisionPadding={14}
        >
          <h3>Filter results</h3>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
export function RowMenu({ items }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          className={styles.rowMenuTrigger}
          type="button"
          aria-label="Row actions"
        >
          <MoreHorizontal size={19} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className={`${dashboardStyles.popover} ${styles.rowMenu}`}
          align="end"
          sideOffset={5}
        >
          {items.map((item, index) =>
            item.href ? (
              <DropdownMenu.Item asChild key={index}>
                <Link href={item.href}>{item.label}</Link>
              </DropdownMenu.Item>
            ) : (
              <DropdownMenu.Item
                key={index}
                disabled={item.disabled}
                onSelect={item.onClick}
                className={item.danger ? styles.dangerText : ""}
              >
                {item.label}
              </DropdownMenu.Item>
            ),
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
export function Pagination({ page, pageSize, total, onChange }) {
  const count = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(page, count);
  const pages = [
    ...new Set(
      [1, current - 1, current, current + 1, count].filter(
        (number) => number >= 1 && number <= count,
      ),
    ),
  ];
  return (
    <div className={styles.pagination}>
      <span>
        {total
          ? `Showing ${((current - 1) * pageSize + 1).toLocaleString("en-US")}–${Math.min(current * pageSize, total).toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`
          : "No results"}
      </span>
      <div>
        <button
          type="button"
          aria-label="Previous page"
          onClick={() => onChange(current - 1)}
          disabled={current <= 1}
        >
          <ChevronLeft size={16} />
        </button>
        {pages.map((number, index) => (
          <span key={number}>
            {index > 0 && number > pages[index - 1] + 1 && <i>…</i>}
            <button
              type="button"
              aria-label={`Page ${number}`}
              aria-current={number === current ? "page" : undefined}
              onClick={() => onChange(number)}
            >
              {number}
            </button>
          </span>
        ))}
        <button
          type="button"
          aria-label="Next page"
          onClick={() => onChange(current + 1)}
          disabled={current >= count}
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}
export function EmptyState({
  title = "No results found",
  description = "Try another search or adjust your filters.",
}) {
  return (
    <div className={styles.emptyState}>
      <SearchX size={30} />
      <h3>{title}</h3>
      <p>{description}</p>
    </div>
  );
}
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  className = "",
  onEscapeKeyDown,
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={dashboardStyles.dialogOverlay} />
        <Dialog.Content
          className={`${dashboardStyles.dialogContent} ${styles.modal} ${className}`}
          onEscapeKeyDown={onEscapeKeyDown}
        >
          <Dialog.Close
            className={dashboardStyles.dialogClose}
            aria-label="Close dialog"
          >
            <X size={20} />
          </Dialog.Close>
          <Dialog.Title className={dashboardStyles.dialogTitle}>
            {title}
          </Dialog.Title>
          <Dialog.Description className={dashboardStyles.dialogDescription}>
            {description || "Manage your Olentra internship program."}
          </Dialog.Description>
          <div className={styles.modalBody}>{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function exportCsv(filename, headers, rows) {
  downloadFile(
    filename,
    "\uFEFF" +
      [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n"),
    "text/csv;charset=utf-8;",
  );
}
export function downloadFile(
  filename,
  content,
  type = "text/plain;charset=utf-8",
) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
