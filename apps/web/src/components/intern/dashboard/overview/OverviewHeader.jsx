"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { ArrowDown, ArrowUp, Download, FileSpreadsheet, Keyboard, LayoutGrid, Printer, RotateCcw, RotateCw, X } from "lucide-react";
import { Button, IconButton, Kbd, Menu, Segmented, Tip, formatExact, formatRelative, formatToday, kitStyles } from "../kit";
import { WIDGETS, moveWidget } from "./layout.mjs";
import styles from "./overview.module.css";

/** Greeting, today's date, live status and the page's actions. */
export function OverviewHeader({ greeting, name, programName, now, connected, updatedAt, refreshing, onRefresh, onExport, onPrint, onCustomize, onShortcuts, canExportApplications, testMode }) {
  return (
    <header className={styles.header}>
      <div>
        <p className={styles.eyebrow}>
          <span>{formatToday(now)}</span>
          <span>{programName}</span>
          {testMode && <span>Test mode</span>}
        </p>
        <h1 className={styles.title}>{greeting}{name ? `, ${name}` : ""}</h1>
        <p className={styles.subtitle}>Here’s where the internship program stands today, and what needs you next.</p>
      </div>
      <div className={styles.headerActions} data-print-hide>
        <Tip content={updatedAt ? `Last updated ${formatExact(updatedAt)}. Updates arrive live.` : "Waiting for the first update"}>
          <span className={styles.live} data-state={connected ? "live" : "offline"} tabIndex={0}>
            <span className={styles.liveDot} aria-hidden="true" />
            {connected ? "Live" : "Reconnecting"}
            {updatedAt && <span style={{ fontWeight: 500 }}>· updated {formatRelative(updatedAt, now)}</span>}
          </span>
        </Tip>
        <IconButton label="Refresh (R)" icon={RotateCw} onClick={onRefresh} disabled={refreshing} className={refreshing ? styles.spin : undefined} />
        <Menu label="Export" trigger={<Button icon={Download}>Export</Button>} items={[
          { heading: "Download" },
          { label: "Overview summary (CSV)", icon: FileSpreadsheet, onSelect: () => onExport("summary"), shortcut: "E" },
          canExportApplications && { label: "Recent applications (CSV)", icon: FileSpreadsheet, onSelect: () => onExport("applications") },
          "separator",
          { label: "Print or save as PDF", icon: Printer, onSelect: onPrint },
        ]} />
        <Button icon={LayoutGrid} onClick={onCustomize}>Customize</Button>
        <IconButton label="Keyboard shortcuts (?)" icon={Keyboard} onClick={onShortcuts} />
      </div>
    </header>
  );
}

function Sheet({ open, onOpenChange, title, description, children, footer }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={kitStyles.overlay} />
        <Dialog.Content className={kitStyles.dialog}>
          <div className={kitStyles.dialogHeader}>
            <div>
              <Dialog.Title>{title}</Dialog.Title>
              {description && <Dialog.Description>{description}</Dialog.Description>}
            </div>
            <Dialog.Close asChild><IconButton label="Close" icon={X} tip={false} /></Dialog.Close>
          </div>
          <div className={kitStyles.dialogBody}>{children}</div>
          {footer && <div className={kitStyles.dialogFooter}>{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Show, hide and reorder widgets, and pick a density. Changes apply at once and are saved. */
export function CustomizeDialog({ open, onOpenChange, layout, onChange, onReset, available }) {
  const known = layout.order.filter((id) => available.includes(id));
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Customize your overview" description="Choose which sections you see and in what order. Saved for your account on this browser."
      footer={<><Button variant="ghost" icon={RotateCcw} onClick={onReset}>Reset to default</Button><Dialog.Close asChild><Button variant="primary">Done</Button></Dialog.Close></>}>
      <ol className={styles.customizeList} aria-label="Sections">
        {known.map((id, index) => {
          const widget = WIDGETS.find((entry) => entry.id === id);
          const hidden = layout.hidden.includes(id);
          return (
            <li key={id} className={styles.customizeItem} data-hidden={hidden}>
              <span className={styles.muted} aria-hidden="true">{index + 1}</span>
              <label>
                <input type="checkbox" checked={!hidden} onChange={() => onChange({ ...layout, hidden: hidden ? layout.hidden.filter((value) => value !== id) : [...layout.hidden, id] })} />
                <span>{widget.title}<br /><small>{widget.description}</small></span>
              </label>
              <IconButton label={`Move ${widget.title} up`} icon={ArrowUp} size="sm" disabled={index === 0} onClick={() => onChange(moveWidget(layout, id, -1))} />
              <IconButton label={`Move ${widget.title} down`} icon={ArrowDown} size="sm" disabled={index === known.length - 1} onClick={() => onChange(moveWidget(layout, id, 1))} />
            </li>
          );
        })}
      </ol>
      <div className={styles.customizeSection}>
        <h3 id="density-label">Density</h3>
        <Segmented label="Density" value={layout.density} onChange={(density) => onChange({ ...layout, density })} items={[{ value: "comfortable", label: "Comfortable" }, { value: "compact", label: "Compact" }]} />
      </div>
    </Sheet>
  );
}

export const SHORTCUTS = [
  { keys: ["G", "A"], label: "Go to Applications" },
  { keys: ["G", "I"], label: "Go to Interns" },
  { keys: ["G", "P"], label: "Go to Projects" },
  { keys: ["G", "N"], label: "Go to Analytics" },
  { keys: ["R"], label: "Refresh the overview" },
  { keys: ["E"], label: "Export the summary (CSV)" },
  { keys: ["C"], label: "Customize this page" },
  { keys: ["?"], label: "Show these shortcuts" },
  { keys: ["←", "→"], label: "Read a chart month by month (chart focused)" },
];
export function ShortcutsDialog({ open, onOpenChange }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Keyboard shortcuts" description="Press keys one after the other (for example G, then A). Shortcuts pause while you type in a field.">
      <dl className={styles.shortcutGrid}>
        {SHORTCUTS.map((shortcut) => (
          <div key={shortcut.label} className={styles.shortcutRow}>
            <dt>{shortcut.label}</dt>
            <dd>{shortcut.keys.map((key) => <Kbd key={key}>{key}</Kbd>)}</dd>
          </div>
        ))}
      </dl>
    </Sheet>
  );
}
