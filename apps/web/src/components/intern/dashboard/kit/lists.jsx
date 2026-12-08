"use client";

import { forwardRef } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { Button, IconButton, Kbd, cx } from "./primitives";
import styles from "./kit.module.css";

/** A search input with an icon, a clear button and an optional shortcut hint. */
export const SearchField = forwardRef(function SearchField({ value, onChange, placeholder = "Search…", label = "Search", shortcut, className }, ref) {
  return (
    <div className={cx(styles.searchField, className)}>
      <Search size={16} aria-hidden="true" />
      <input
        ref={ref}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape" && value) { event.preventDefault(); onChange(""); } }}
      />
      {value ? <IconButton label="Clear search" icon={X} size="sm" tip={false} onClick={() => onChange("")} /> : shortcut && <Kbd>{shortcut}</Kbd>}
    </div>
  );
});

/** A sortable column heading. Put it inside <th aria-sort={ariaSort(...)}>. */
export function SortHeader({ label, field, sort, dir, onSort }) {
  const active = sort === field;
  const Icon = active ? (dir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <button type="button" className={styles.sortHeader} data-active={active || undefined} onClick={() => onSort(field)}>
      {label}
      <Icon size={13} aria-hidden="true" />
    </button>
  );
}
export const ariaSort = (sort, dir, field) => (sort === field ? (dir === "asc" ? "ascending" : "descending") : "none");

/** A removable filter chip. */
export function FilterChip({ children, onRemove, label }) {
  return (
    <span className={styles.chip}>
      {children}
      <button type="button" onClick={onRemove} aria-label={`Remove filter: ${label || children}`}><X size={12} aria-hidden="true" /></button>
    </span>
  );
}

/** Page summary, page size and page buttons (with the current page marked for screen readers). */
export function Pager({ page, size, total, sizes = [10, 25, 50, 100], onPage, onSize, summary }) {
  const pages = Math.max(1, Math.ceil(total / size));
  const numbers = pageNumbers(page, pages);
  return (
    <nav className={styles.pager} aria-label="Pages">
      <span className={styles.pagerSummary} aria-live="polite">{summary}</span>
      <label className={styles.pagerSize}>
        <span>Rows</span>
        <select value={size} onChange={(event) => onSize(Number(event.target.value))} aria-label="Rows per page">
          {sizes.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <div className={styles.pagerButtons}>
        <IconButton label="Previous page" icon={ChevronLeft} size="sm" tip={false} disabled={page <= 1} onClick={() => onPage(page - 1)} />
        {numbers.map((value, index) => value === "…"
          ? <span key={`gap-${index}`} className={styles.pagerGap} aria-hidden="true">…</span>
          : <button key={value} type="button" className={styles.pageButton} aria-current={value === page ? "page" : undefined} aria-label={`Page ${value}`} onClick={() => onPage(value)}>{value}</button>)}
        <IconButton label="Next page" icon={ChevronRight} size="sm" tip={false} disabled={page >= pages} onClick={() => onPage(page + 1)} />
      </div>
    </nav>
  );
}
/** 1 … 4 5 6 … 12 */
export function pageNumbers(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, index) => index + 1);
  const set = new Set([1, pages, page - 1, page, page + 1].filter((value) => value >= 1 && value <= pages));
  const sorted = [...set].sort((a, b) => a - b), out = [];
  sorted.forEach((value, index) => { if (index && value - sorted[index - 1] > 1) out.push("…"); out.push(value); });
  return out;
}

/** A panel that slides in from the right: details without leaving the list. */
/** `returnFocus()` puts focus back where it belongs on close (when the drawer was opened without a trigger). */
export function Drawer({ open, onOpenChange, title, description, header, actions, children, footer, width = 560, returnFocus }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={styles.drawer} style={{ "--drawer-width": `${width}px` }} onCloseAutoFocus={(event) => { if (returnFocus) { event.preventDefault(); returnFocus(); } }}>
          <div className={styles.drawerHeader}>
            <div className={styles.drawerHeading}>
              {header}
              <div style={{ minWidth: 0 }}>
                <Dialog.Title>{title}</Dialog.Title>
                {description && <Dialog.Description>{description}</Dialog.Description>}
              </div>
            </div>
            {actions}
            <Dialog.Close asChild><IconButton label="Close" icon={X} tip={false} /></Dialog.Close>
          </div>
          <div className={styles.drawerBody}>{children}</div>
          {footer && <div className={styles.drawerFooter}>{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Tabs (Radix): `items` [{ value, label, count?, content }]. */
export function TabSet({ value, onChange, items, label, className }) {
  return (
    <Tabs.Root value={value} onValueChange={onChange} className={cx(styles.tabs, className)}>
      <Tabs.List className={styles.tabList} aria-label={label}>
        {items.map((item) => (
          <Tabs.Trigger key={item.value} value={item.value} className={styles.tab}>
            {item.label}
            {item.count != null && <span className={styles.tabCount}>{item.count}</span>}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {items.map((item) => <Tabs.Content key={item.value} value={item.value} className={styles.tabPanel}>{item.content}</Tabs.Content>)}
    </Tabs.Root>
  );
}

/** Asks before something hard to undo. */
export function ConfirmDialog({ open, onOpenChange, title, children, confirmLabel = "Confirm", onConfirm, danger = false }) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={styles.overlay} />
        <AlertDialog.Content className={styles.dialog} style={{ width: "min(440px, calc(100vw - 32px))" }}>
          <div className={styles.dialogHeader}><div><AlertDialog.Title>{title}</AlertDialog.Title><AlertDialog.Description>{children}</AlertDialog.Description></div></div>
          <div className={styles.dialogFooter}>
            <AlertDialog.Cancel asChild><Button variant="ghost">Cancel</Button></AlertDialog.Cancel>
            <AlertDialog.Action asChild><Button variant={danger ? "danger" : "primary"} onClick={onConfirm}>{confirmLabel}</Button></AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/**
 * A stage tracker: `steps` [{ id, label }], `current` index (or -1 when closed), `reached` (the last
 * stage reached) and `closedLabel` (for example "Not selected"), shown after the last reached stage.
 */
export function Stepper({ steps, current, reached = current, closedLabel = "", label = "Progress" }) {
  const closed = current < 0;
  return (
    <ol className={styles.stepper} aria-label={label} data-closed={closed || undefined}>
      {steps.map((step, index) => {
        const state = !closed && index === current ? "current" : index <= reached && (closed || index < current) ? "done" : "todo";
        return (
          <li key={step.id} className={styles.step} data-state={state} aria-current={state === "current" ? "step" : undefined}>
            <span className={styles.stepDot} aria-hidden="true">{state === "done" ? "✓" : index + 1}</span>
            <span className={styles.stepLabel}>{step.label}</span>
            {closed && index === reached && <span className={styles.stepClosed}>{closedLabel}</span>}
          </li>
        );
      })}
    </ol>
  );
}
