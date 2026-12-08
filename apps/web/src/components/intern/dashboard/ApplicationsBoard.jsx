"use client";

import { useState } from "react";
import Link from "next/link";
import { Inbox, Video } from "lucide-react";
import { BookmarkToggle, RowMenu } from "./DashboardUI";
import { Avatar, Pill, RelativeTime, Skeleton, SrOnly, cx, kitStyles, statusTone } from "./kit";
import { useInternQuery } from "../useInternQuery";
import { BOARD_COLUMNS, canMoveCard } from "@/lib/intern/board.mjs";
import { receivedAt } from "@/lib/intern/overview-model.mjs";
import { internScheduleLabel } from "@/lib/intern/opportunities.mjs";
import styles from "./board.module.css";

const PER_COLUMN = 20;
const scoreTone = (score) => (score >= 8 ? "green" : score >= 6 ? "blue" : score >= 4 ? "warning" : "danger");

function Card({ application, isAdmin, onDragStart, onMove, onDelete, bookmarks, canBookmark, programColor }) {
  const moves = BOARD_COLUMNS.filter((next) => canMoveCard(application.status, next, { isAdmin }));
  return (
    <li
      className={styles.card}
      draggable={moves.length > 0}
      onDragStart={() => onDragStart(application)}
      onDragEnd={() => onDragStart(null)}
    >
      <div className={styles.cardHead}>
        <Avatar name={application.name} initials={application.initials} color={application.avatarColor} size={30} />
        <div className={styles.cardTitle}>
          <Link href={`/intern/dashboard/applications/${encodeURIComponent(application.id)}`} className={styles.cardName}>{application.name}</Link>
          <span className={styles.cardRole}>
            <i style={{ "--swatch": programColor?.(application.programId) || "var(--ad-blue)" }} aria-hidden="true" />
            <span title={application.program || undefined}>{application.program || "No role"}</span>
          </span>
        </div>
        <div className={styles.cardTools}>
          {bookmarks && (
            <BookmarkToggle
              className={styles.cardStar}
              size={14}
              bookmarked={bookmarks.isBookmarked(application)}
              name={application.name}
              by={application.bookmarkedByName}
              on={application.bookmarkedOn}
              canEdit={canBookmark}
              busy={bookmarks.isBusy(application)}
              onToggle={(next) => void bookmarks.setBookmarked([application], next)}
            />
          )}
          {isAdmin && onDelete && <RowMenu items={[{ label: "Delete application", danger: true, onClick: () => onDelete(application) }]} />}
        </div>
      </div>
      <div className={styles.cardMeta}>
        <span>{internScheduleLabel(application.schedule)}</span>
        <span aria-hidden="true">·</span>
        <RelativeTime value={receivedAt(application)} />
        {application.hasVideo && <span className={styles.video} title="Intro video shared"><Video size={12} aria-hidden="true" /><SrOnly>Intro video shared</SrOnly></span>}
      </div>
      {(application.test || typeof application.score === "number" || application.aiReviewStatus === "pending" || typeof application.aiScore === "number" || application.aiRecommendation) && (
        <div className={styles.cardBadges}>
          {application.test && <Pill tone="warning" dot={false} title="Submitted by an admin as a test">Test</Pill>}
          {typeof application.score === "number" && <span className={styles.badge}>Score <b>{application.score.toFixed(1)}</b></span>}
          {application.aiReviewStatus === "pending"
            ? <span className={styles.badge}>AI reviewing…</span>
            : typeof application.aiScore === "number"
              ? <span className={cx(kitStyles.toned, styles.badge, styles.aiBadge)} data-tone={scoreTone(application.aiScore)} title={application.aiRecommendation || undefined}>AI <b>{application.aiScore.toFixed(1)}</b></span>
              : application.aiRecommendation ? <span className={styles.badge}>{application.aiRecommendation}</span> : null}
        </div>
      )}
      {moves.length > 0 && (
        <select
          className={styles.move}
          aria-label={`Move ${application.name}`}
          value=""
          onChange={(event) => { if (event.target.value) onMove(application, event.target.value); }}
        >
          <option value="">Move to…</option>
          {moves.map((next) => <option key={next} value={next}>{next}</option>)}
        </select>
      )}
    </li>
  );
}

function Column({ status, queryParams, isAdmin, dragging, onDragStart, onDrop, onMove, onDelete, refreshKey, bookmarks, canBookmark, programColor }) {
  const query = useInternQuery("application.list", { ...queryParams, status, page: 1, pageSize: PER_COLUMN, sortField: "appliedOn", sortDirection: "desc", refreshKey });
  const items = query.data?.items || [];
  const total = query.data?.total ?? 0;
  const droppable = dragging && canMoveCard(dragging.status, status, { isAdmin });
  const blocked = dragging && !droppable && dragging.status !== status;
  return (
    <section
      className={cx(styles.column, kitStyles.toned, droppable && styles.droppable, blocked && styles.blocked)}
      data-tone={statusTone(status)}
      aria-label={`${status}, ${query.loading ? "loading" : `${total} applications`}`}
      aria-busy={query.loading || undefined}
      onDragOver={(event) => { if (droppable) event.preventDefault(); }}
      onDrop={(event) => { event.preventDefault(); if (droppable) onDrop(status); }}
    >
      <header className={styles.columnHead}>
        <span className={styles.columnDot} aria-hidden="true" />
        <h3>{status}</h3>
        <span className={styles.count}>{query.loading ? "…" : total}</span>
      </header>
      {query.error && !query.data ? (
        <div className={styles.columnState}>
          <p>Couldn’t load this column.</p>
          <button type="button" className={kitStyles.linkButton} onClick={() => void query.refresh()}>Try again</button>
        </div>
      ) : query.loading ? (
        <div className={styles.skeletons} aria-hidden="true">
          {[0, 1, 2].map((index) => <Skeleton key={index} height={92} radius={12} />)}
        </div>
      ) : (
        <ol className={cx(styles.cards, query.refreshing && styles.refreshing)}>
          {items.map((application) => (
            <Card key={application.id} application={application} isAdmin={isAdmin} onDragStart={onDragStart} onMove={onMove}
              onDelete={onDelete} bookmarks={bookmarks} canBookmark={canBookmark} programColor={programColor} />
          ))}
        </ol>
      )}
      {!query.loading && total > items.length && <p className={styles.more}>+{total - items.length} more. Use the table to see all.</p>}
      {!items.length && !query.loading && !query.error && (
        <div className={styles.columnState}>
          <Inbox size={18} aria-hidden="true" />
          <p>{droppable ? "Drop here" : "No applications"}</p>
        </div>
      )}
    </section>
  );
}

/** Kanban view of the pipeline. Moves use the normal status update and its rules. */
export default function ApplicationsBoard({ queryParams, isAdmin, commands, notify, onChanged, onDelete, bookmarks, canBookmark, programColor }) {
  const [dragging, setDragging] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  async function move(application, status) {
    if (!canMoveCard(application.status, status, { isAdmin })) { notify("Only an admin can make that decision."); return; }
    const result = await commands.setApplicationStatus(application.id, status, application.version);
    if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn't move this application. Someone may have just changed it."); }
    else notify(`${application.name} moved to ${status.toLowerCase()}.`);
    setRefreshKey((value) => value + 1);
    onChanged?.();
  }
  return (
    <div className={styles.board} data-dragging={dragging ? "true" : undefined}>
      {BOARD_COLUMNS.map((status) => (
        <Column key={status} status={status} queryParams={queryParams} isAdmin={isAdmin} dragging={dragging} refreshKey={refreshKey}
          onDragStart={setDragging} onMove={move} onDelete={onDelete} bookmarks={bookmarks} canBookmark={canBookmark} programColor={programColor}
          onDrop={(next) => { const card = dragging; setDragging(null); if (card) void move(card, next); }} />
      ))}
    </div>
  );
}
