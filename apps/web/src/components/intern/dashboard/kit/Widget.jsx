"use client";

import { MoreHorizontal } from "lucide-react";
import { ErrorState, IconButton, InfoTip, LockedState, Menu, SkeletonRows, cx } from "./primitives";
import styles from "./kit.module.css";

/**
 * The card every dashboard section lives in. It owns the section's heading (for the page outline
 * and screen readers) and its loading, empty, error and no-access states, so no page shows a blank
 * panel.
 *
 *  status: "ready" | "loading" | "empty" | "error" | "locked"
 *  empty:  what to show when status is "empty" (usually <EmptyState/>)
 *  menu:   overflow menu items (see Menu)
 */
export function Widget({
  id, title, icon: Icon, tone = "blue", info, actions, menu, status = "ready", empty, error, onRetry,
  footer, children, className, density, stagger = 0, as: Tag = "section", skeletonRows = 4, ...rest
}) {
  const headingId = `${id}-title`;
  let body = children;
  if (status === "loading") body = <SkeletonRows rows={skeletonRows} />;
  else if (status === "error") body = <ErrorState message={error} onRetry={onRetry} />;
  else if (status === "locked") body = <LockedState what={String(title).toLowerCase()} />;
  else if (status === "empty") body = empty;
  return (
    <Tag className={cx(styles.widget, className)} aria-labelledby={headingId} aria-busy={status === "loading" || undefined} data-density={density} style={{ "--ws-stagger": stagger }} id={id} {...rest}>
      <header className={styles.widgetHeader}>
        <h2 className={styles.widgetTitle} id={headingId}>
          {Icon && <span className={cx(styles.toned, styles.widgetIcon)} data-tone={tone}><Icon size={16} aria-hidden="true" /></span>}
          <span>{title}</span>
        </h2>
        {info && <InfoTip label={title}>{info}</InfoTip>}
        {(actions || menu) && (
          <div className={styles.widgetMeta}>
            {actions}
            {menu?.length > 0 && <Menu label={`${title} options`} items={menu} trigger={<IconButton label={`${title} options`} icon={MoreHorizontal} size="sm" tip={false} />} />}
          </div>
        )}
      </header>
      <div className={styles.widgetBody}>{body}</div>
      {footer && status === "ready" && <footer className={styles.widgetFooter}>{footer}</footer>}
    </Tag>
  );
}
