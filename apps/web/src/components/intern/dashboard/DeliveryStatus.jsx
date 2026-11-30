"use client";

import styles from "./offers.module.css";

export const DELIVERY_LABELS = { queued: "Queued", retrying: "Retrying", sent: "Sent", failed: "Failed", skipped: "Not sent" };
export const DELIVERY_ORDER = ["failed", "retrying", "queued", "sent", "skipped"];
export const DELIVERY_HELP = {
  queued: "Waiting to be sent; usually goes out within a few seconds.",
  retrying: "The mail server refused it; trying again automatically.",
  sent: "Accepted by our mail server.",
  failed: "Couldn’t be sent after several tries. You can send it again.",
  skipped: "Not sent because the intern submitted onboarding first.",
};

/** How the latest email of this kind went. */
export function DeliveryBadge({ delivery, empty = "Never reminded", help = DELIVERY_HELP }) {
  if (!delivery) return <span className={styles.delivery} data-status="none">{empty}</span>;
  const when = delivery.at ? new Date(delivery.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
  return (
    <span className={styles.deliveryCell} title={[help[delivery.status], delivery.error].filter(Boolean).join(" ")}>
      <span className={styles.delivery} data-status={delivery.status}>{DELIVERY_LABELS[delivery.status]}</span>
      {when && <small>{when}</small>}
      {delivery.error && <small className={styles.deliveryError}>{delivery.error}</small>}
    </span>
  );
}
