"use client";

import { useId } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Info, Lock, Minus, RotateCw } from "lucide-react";
import { monotoneLinePath } from "@/lib/intern/monotone-line-path.mjs";
import { formatExact, formatRelative } from "./format";
import { useNow } from "./hooks";
import styles from "./kit.module.css";

const cx = (...names) => names.filter(Boolean).join(" ");

/** Wrap a page once so tooltips share one delay. */
export function KitProvider({ children }) {
  return <Tooltip.Provider delayDuration={250} skipDelayDuration={150}>{children}</Tooltip.Provider>;
}

/** A tooltip on any focusable child. */
export function Tip({ content, children, side = "top", align = "center" }) {
  if (!content) return children;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className={styles.tooltip} side={side} align={align} sideOffset={6} collisionPadding={12}>
          {content}
          <Tooltip.Arrow className={styles.tooltipArrow} width={10} height={5} />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** A small "i" button explaining what a number or section means. */
export function InfoTip({ label, children }) {
  return (
    <Tip content={children}>
      <button type="button" className={styles.infoButton} aria-label={`About ${label}`}>
        <Info size={14} aria-hidden="true" />
      </button>
    </Tip>
  );
}

export function Button({ variant, icon: Icon, children, className, ...props }) {
  return (
    <button type="button" className={cx(styles.button, className)} data-variant={variant} {...props}>
      {Icon && <Icon size={16} aria-hidden="true" />}
      {children}
    </button>
  );
}

export function IconButton({ label, icon: Icon, size, tip = true, className, ...props }) {
  const button = (
    <button type="button" className={cx(styles.iconButton, className)} aria-label={label} data-size={size} {...props}>
      <Icon size={size === "sm" ? 15 : 18} aria-hidden="true" />
    </button>
  );
  return tip ? <Tip content={label}>{button}</Tip> : button;
}

export const Kbd = ({ children }) => <kbd className={styles.kbd}>{children}</kbd>;
export const SrOnly = ({ children, ...props }) => <span className={styles.srOnly} {...props}>{children}</span>;

/** A coloured pill: `tone` is blue, purple, green, warning, danger, teal or neutral. */
export function Pill({ tone = "neutral", dot = true, children, title }) {
  return <span className={cx(styles.toned, styles.pill)} data-tone={tone} data-dot={dot ? undefined : "false"} title={title}>{children}</span>;
}

const STATUS_TONES = {
  Applied: "blue", "Under Review": "purple", Shortlisted: "accent", Selected: "green", Joined: "success",
  Rejected: "danger", Declined: "neutral", Withdrawn: "neutral",
  Active: "green", Paused: "warning", Completed: "blue", Dropped: "danger",
  Planning: "neutral", "In progress": "blue", "In review": "purple",
  // Offers
  Open: "purple", Accepted: "green", Expired: "warning", Superseded: "neutral",
};
export const statusTone = (status) => STATUS_TONES[status] || "neutral";
/** An application, intern, project or offer status, coloured by meaning (always with its text). */
export const StatusPill = ({ status }) => <Pill tone={statusTone(status)}>{status}</Pill>;

/** "+12%" / "−8%" / "0%", green when up is good (pass `invert` when down is good). */
export function Delta({ value, label, invert = false }) {
  if (value == null) return null;
  const up = value > 0, flat = value === 0;
  const good = flat ? null : invert ? !up : up;
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight;
  const text = `${up ? "+" : value < 0 ? "−" : ""}${Math.abs(value)}%`;
  return (
    <span className={cx(styles.toned, styles.delta)} data-tone={good === null ? "neutral" : good ? "green" : "danger"} aria-label={`${up ? "Up" : value < 0 ? "Down" : "No change"} ${Math.abs(value)}%${label ? ` ${label}` : ""}`}>
      <Icon size={13} strokeWidth={2.5} aria-hidden="true" />
      {text}
    </span>
  );
}

export function Avatar({ name = "", initials, color, size = 32 }) {
  const letters = initials || name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  return <span className={styles.avatar} style={{ "--avatar-size": `${size}px`, ...(color ? { "--avatar-color": color } : {}) }} aria-hidden="true">{letters || "?"}</span>;
}

/** A progress bar with its value for screen readers. */
export function Meter({ value, max = 100, tone = "blue", label }) {
  const percent = Math.max(0, Math.min(100, (Number(value) / (Number(max) || 1)) * 100));
  return (
    <div className={cx(styles.toned, styles.meter)} data-tone={tone} role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={Number(value) || 0} aria-label={label}>
      <span className={styles.meterFill} style={{ width: `${percent}%` }} />
    </div>
  );
}

export function Skeleton({ width = "100%", height = 14, radius, style }) {
  return <span className={styles.skeleton} style={{ width, height, borderRadius: radius, ...style }} aria-hidden="true" />;
}
/** A stack of skeleton lines: what a widget shows while its data loads. */
export function SkeletonRows({ rows = 4, height = 36 }) {
  return (
    <div className={styles.skeletonStack} role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => <Skeleton key={index} height={height} width={`${100 - (index % 3) * 12}%`} />)}
    </div>
  );
}

/** Nothing to show yet: what it means and, when there is one, the next step. */
export function EmptyState({ icon: Icon, title, children, action, tone = "blue" }) {
  return (
    <div className={styles.state}>
      {Icon && <span className={cx(styles.toned, styles.stateIcon)} data-tone={tone}><Icon size={20} aria-hidden="true" /></span>}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
export function ErrorState({ message = "This section couldn't load.", onRetry }) {
  return (
    <EmptyState icon={AlertTriangle} tone="danger" title="Something went wrong" action={onRetry && <Button icon={RotateCw} onClick={onRetry}>Try again</Button>}>
      {message}
    </EmptyState>
  );
}
export function LockedState({ what = "this section" }) {
  return <EmptyState icon={Lock} tone="neutral" title="Not part of your role">Ask an admin if you need access to {what}.</EmptyState>;
}

/** A segmented switch (one choice). `items`: [{ value, label, count? }]. */
export function Segmented({ value, onChange, items, label }) {
  return (
    <ToggleGroup.Root type="single" className={styles.segmented} value={value} onValueChange={(next) => next && onChange(next)} aria-label={label}>
      {items.map((item) => (
        <ToggleGroup.Item key={item.value} value={item.value} className={styles.segment} aria-label={item.ariaLabel}>
          {item.label}
          {item.count != null && <span className={styles.count}>{item.count}</span>}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

/** A dropdown menu. `items`: [{ label, icon, onSelect, shortcut, disabled } | "separator" | { heading }]. */
export function Menu({ trigger, items, align = "end", label }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={styles.menu} align={align} sideOffset={6} collisionPadding={12} aria-label={label}>
          {items.filter(Boolean).map((item, index) => {
            if (item === "separator") return <DropdownMenu.Separator key={index} className={styles.menuSeparator} />;
            if (item.heading) return <DropdownMenu.Label key={index} className={styles.menuLabel}>{item.heading}</DropdownMenu.Label>;
            const Icon = item.icon;
            return (
              <DropdownMenu.Item key={item.label} className={styles.menuItem} onSelect={item.onSelect} disabled={item.disabled}>
                {Icon && <Icon size={16} aria-hidden="true" />}
                <span>{item.label}</span>
                {item.shortcut && <Kbd>{item.shortcut}</Kbd>}
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * "5 min ago", kept current, with the exact IST time on hover and for screen readers. Not a Tab
 * stop: a list of times shouldn't add a focus stop per row, and screen readers read the exact time.
 */
export function RelativeTime({ value, className }) {
  const now = useNow(30_000);
  if (!value) return null;
  const exact = formatExact(value);
  return (
    <Tip content={exact}>
      <time className={className} dateTime={new Date(value).toISOString()} aria-label={exact}>{formatRelative(value, now)}</time>
    </Tip>
  );
}

/** A tiny trend line coloured by its parent's `color` (or `--tone`). Decorative: pair it with text. */
export function Sparkline({ values = [], height = 34, className, fill = true }) {
  const id = useId().replace(/:/g, "");
  if (values.length < 2 || values.every((value) => !value)) return null;
  const min = Math.min(...values), range = Math.max(...values) - min || 1;
  const points = values.map((value, index) => ({ x: (index * 200) / (values.length - 1), y: height - 3 - ((value - min) / range) * (height - 8) }));
  const line = monotoneLinePath(points);
  return (
    <svg className={className} viewBox={`0 0 200 ${height}`} width="100%" height={height} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {fill && (
        <>
          <defs>
            <linearGradient id={`spark-${id}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="currentColor" stopOpacity="0.22" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${line} L 200 ${height} L 0 ${height} Z`} fill={`url(#spark-${id})`} />
        </>
      )}
      <path d={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export { cx, styles as kitStyles };
