import styles from "./loader.module.css";

/** Presentational only. The panel announces progress once, outside its busy log. */
export function ActivityDots() {
  return <span className={styles.dots} aria-hidden="true"><i /><i /><i /></span>;
}

export function AssistantSkeleton({ history = false }) {
  return (
    <div className={styles.skeleton} role="status">
      <span className={styles.label}>{history ? "Loading your chats…" : "Opening your chat…"}</span>
      {!history && <div className={styles.greeting} aria-hidden="true"><i /><i /></div>}
      {Array.from({ length: history ? 5 : 3 }, (_, i) => (
        <div key={i} className={styles.row} aria-hidden="true"><i /><i /></div>
      ))}
      {!history && <div className={styles.questions} aria-hidden="true"><i /><i /></div>}
    </div>
  );
}
