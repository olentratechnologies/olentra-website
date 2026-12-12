"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarCheck, CalendarDays, ChevronLeft, ChevronRight, ClipboardCheck, GripHorizontal, Lock, Timer } from "lucide-react";
import { useSiteFeatures } from "@olentra/site-features/react";
import { REVIEW_DAYS, deadlineTime, formatDay, formatDeadline, resultsBy, timeRemaining } from "@/lib/intern/application-deadline.mjs";
import styles from "./application-countdown.module.css";

const MAX_TIMEOUT = 2 ** 31 - 1;
const URGENT_MS = 3 * 24 * 60 * 60 * 1000;
const TOP_GAP = 88; // clear of the fixed navbar
const BOTTOM_GAP = 16;
const MOBILE_BOTTOM_GAP = 72; // clear of the mobile Login / Apply bar
const EDGE_GAP = 16;
const DRAG_THRESHOLD = 4;
const STORAGE_KEY = "olentra.careers.deadlineTab";

/**
 * True once the deadline has passed. Uses a single timer (not a per-second
 * tick) so the large landing component re-renders only at the moment it closes.
 * After hydration the answer is worked out during render, so the render that first
 * receives a past deadline already knows it's closed; setting it from an effect left
 * one render where the application form flashed up before "We're reviewing applications".
 * Before hydration it's false, matching the server-rendered page.
 */
export function useDeadlineClosed(deadline) {
  const time = deadlineTime(deadline);
  const [hydrated, setHydrated] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => { setHydrated(true); }, []);
  useEffect(() => {
    if (time === null) return undefined;
    const left = time - Date.now();
    if (left <= 0) return undefined;
    // Re-render when the deadline passes (or re-arm, for a deadline beyond setTimeout's range).
    const timer = setTimeout(() => setTick((n) => n + 1), Math.min(left + 50, MAX_TIMEOUT));
    return () => clearTimeout(timer);
  }, [time, tick]);
  return hydrated && time !== null && time <= Date.now();
}

function readSaved() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch { return {}; }
}
function writeSaved(value) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readSaved(), ...value })); } catch {}
}

/** Pixel top for a 0–1 position along the usable edge height. */
function topFor(ratio, node) {
  const height = node?.offsetHeight || 0;
  const bottomGap = window.innerWidth < 1200 ? MOBILE_BOTTOM_GAP : BOTTOM_GAP;
  const min = TOP_GAP, max = Math.max(min, window.innerHeight - height - bottomGap);
  return min + (max - min) * Math.min(1, Math.max(0, ratio));
}
function ratioFor(top, node) {
  const height = node?.offsetHeight || 0;
  const bottomGap = window.innerWidth < 1200 ? MOBILE_BOTTOM_GAP : BOTTOM_GAP;
  const min = TOP_GAP, max = Math.max(min, window.innerHeight - height - bottomGap);
  return max === min ? 0.5 : Math.min(1, Math.max(0, (top - min) / (max - min)));
}

const pad = (value) => String(value).padStart(2, "0");

function Unit({ value, label }) {
  const text = pad(value);
  return (
    <span className={styles.unit}>
      <span className={styles.digits}>
        {/* Keyed by value so each change replays the roll-in animation. */}
        <span key={text} className={styles.digitValue}>{text}</span>
      </span>
      <span className={styles.unitLabel}>{label}</span>
    </span>
  );
}

/** The careers page's wording; other pages (an applicant's assignment) pass their own. */
const DEFAULT_LABELS = {
  title: "Application deadline", closedTitle: "Application status", open: "Applications open", soon: "Closing soon", closed: "Applications closed",
  caption: "Time left to apply", aria: "Application deadline", action: "to apply", closesVerb: "Applications close",
  /** When set, a passed deadline shows this line instead of the "reviewing applications" panel. */
  closedSummary: null,
};

/**
 * The live application countdown as a floating dock along the left or
 * right edge of the screen. Drag it up or down, or across to the other edge;
 * it snaps to the nearer side on release.
 */
export default function ApplicationCountdown({ deadline, labels: custom, urgentMs = URGENT_MS, resultsSharedAt = null }) {
  const labels = { ...DEFAULT_LABELS, ...custom };
  const { features } = useSiteFeatures();
  const time = deadlineTime(deadline);
  const [now, setNow] = useState(null);
  const [side, setSide] = useState("right");
  const [ratio, setRatio] = useState(0.5);
  const [collapsed, setCollapsed] = useState(false);
  const [drag, setDrag] = useState(null); // { x, y } while dragging freely
  const [footerVisible, setFooterVisible] = useState(false);
  const [, forceLayout] = useState(0);
  const tabRef = useRef(null);
  const pointer = useRef(null);

  useEffect(() => {
    if (time === null) return undefined;
    const saved = readSaved();
    if (saved.side === "left" || saved.side === "right") setSide(saved.side);
    if (Number.isFinite(saved.ratio)) setRatio(saved.ratio);
    // Phones start minimized so the tab never covers page text unasked.
    setCollapsed(typeof saved.collapsed === "boolean" ? saved.collapsed : window.innerWidth < 640);
    setNow(Date.now());
    const id = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= time) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [time]);

  const visible = time !== null && now !== null;
  const expired = visible && now >= time;

  useEffect(() => {
    const footer = features.footer && document.querySelector("footer");
    if (!visible || !footer) {
      setFooterVisible(false);
      return undefined;
    }
    const observer = new IntersectionObserver(([entry]) => {
      setFooterVisible(entry.isIntersecting);
    });
    observer.observe(footer);
    return () => observer.disconnect();
  }, [visible, features.footer]);

  // Recompute the pixel position after resizes and size changes.
  const relayout = useCallback(() => forceLayout((n) => n + 1), []);
  useEffect(() => {
    if (!visible) return undefined;
    window.addEventListener("resize", relayout);
    return () => window.removeEventListener("resize", relayout);
  }, [visible, relayout]);
  useLayoutEffect(() => { if (visible) relayout(); }, [visible, collapsed, expired, relayout]);

  // A tap or click anywhere outside the dock minimizes it.
  useEffect(() => {
    if (!visible || collapsed) return undefined;
    const onOutside = (event) => {
      if (pointer.current || tabRef.current?.contains(event.target)) return;
      setCollapsed(true);
    };
    document.addEventListener("pointerdown", onOutside, true);
    return () => document.removeEventListener("pointerdown", onOutside, true);
  }, [visible, collapsed]);

  if (!visible) return null;

  const node = tabRef.current;
  const measured = Boolean(node);

  const onPointerDown = (event) => {
    if (event.button !== 0 || event.target.closest("button:not([data-grip])")) return;
    const rect = tabRef.current.getBoundingClientRect();
    pointer.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top, moved: false };
    tabRef.current.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event) => {
    const state = pointer.current;
    if (!state || state.id !== event.pointerId) return;
    if (!state.moved && Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < DRAG_THRESHOLD) return;
    state.moved = true;
    event.preventDefault();
    const width = tabRef.current.offsetWidth, height = tabRef.current.offsetHeight;
    const bottomGap = window.innerWidth < 1200 ? MOBILE_BOTTOM_GAP : BOTTOM_GAP;
    setDrag({
      x: Math.max(EDGE_GAP, Math.min(event.clientX - state.offsetX, window.innerWidth - width - EDGE_GAP)),
      y: Math.max(TOP_GAP, Math.min(event.clientY - state.offsetY, window.innerHeight - height - bottomGap)),
    });
  };
  const endDrag = (event) => {
    const state = pointer.current;
    if (!state || state.id !== event.pointerId) return;
    pointer.current = null;
    if (!state.moved || !drag) { setDrag(null); return; }
    const width = tabRef.current.offsetWidth;
    const nextSide = drag.x + width / 2 < window.innerWidth / 2 ? "left" : "right";
    const nextRatio = ratioFor(drag.y, tabRef.current);
    setSide(nextSide); setRatio(nextRatio); setDrag(null);
    writeSaved({ side: nextSide, ratio: nextRatio });
  };
  const onGripKey = (event) => {
    const step = event.shiftKey ? 0.15 : 0.05;
    let nextSide = side, nextRatio = ratio;
    if (event.key === "ArrowUp") nextRatio = Math.max(0, ratio - step);
    else if (event.key === "ArrowDown") nextRatio = Math.min(1, ratio + step);
    else if (event.key === "ArrowLeft") nextSide = "left";
    else if (event.key === "ArrowRight") nextSide = "right";
    else return;
    event.preventDefault();
    setSide(nextSide); setRatio(nextRatio);
    writeSaved({ side: nextSide, ratio: nextRatio });
  };
  // Desktop mouse: hovering opens the dock, moving away minimizes it again.
  // Touch and pen keep tap-to-toggle, since they have no hover.
  const canHover = () => typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const onPointerEnter = (event) => {
    if (event.pointerType === "mouse" && canHover()) setCollapsed(false);
  };
  const onPointerLeave = (event) => {
    if (event.pointerType === "mouse" && canHover() && !pointer.current) setCollapsed(true);
  };
  const toggle = () => {
    setCollapsed((value) => { writeSaved({ collapsed: !value }); return !value; });
  };

  const left = timeRemaining(time, now);
  const closed = left.total <= 0;
  const urgent = !closed && left.total <= urgentMs;
  const when = formatDeadline(time);
  const deadlineDate = new Date(time);
  const dateLabel = deadlineDate.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const clockLabel = deadlineDate.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const state = closed ? "closed" : urgent ? "urgent" : "open";
  const resultsDay = formatDay(resultsBy(time));
  // Results count as shared only once an admin marks them so (Settings → General → Results).
  const sharedTime = deadlineTime(resultsSharedAt);
  const shared = closed && sharedTime !== null;
  const sharedDay = shared ? formatDay(sharedTime) : "";
  const spoken = closed && labels.closedSummary
    ? labels.closedSummary
    : shared
    ? `Applications closed ${when}. Results were shared by email on ${sharedDay}.`
    : closed
    ? `Applications closed ${when}. We're reviewing them, and results will be shared within ${REVIEW_DAYS} days, by ${resultsDay}.`
    : `${left.days} days, ${left.hours} hours and ${left.minutes} minutes left ${labels.action}. ${labels.closesVerb} ${when}.`;

  const style = drag
    ? { left: drag.x, top: drag.y }
    : measured
      ? { top: topFor(ratio, node), [side]: EDGE_GAP }
      : { top: "50%", [side]: EDGE_GAP, visibility: "hidden" };

  // The chevron points away from the edge to expand, toward it to minimize.
  const towardEdge = side === "right" ? ChevronRight : ChevronLeft;
  const awayFromEdge = side === "right" ? ChevronLeft : ChevronRight;
  const ToggleIcon = collapsed ? awayFromEdge : towardEdge;

  return (
    <aside
      ref={tabRef}
      className={styles.tab}
      data-side={side}
      data-state={state}
      data-collapsed={collapsed || undefined}
      data-dragging={drag ? true : undefined}
      data-footer-visible={footerVisible || undefined}
      style={style}
      aria-label={labels.aria}
      title={closed ? (labels.closedSummary || `Applications closed ${when} · Results by ${resultsDay}`) : `${labels.closesVerb} ${when}`}
      onPointerDown={onPointerDown}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div className={styles.header}>
        {!collapsed && <>
          <span className={styles.emblem} aria-hidden="true"><Timer size={18} strokeWidth={1.8} /></span>
          <div className={styles.heading}>
            <span className={styles.title}>{closed ? labels.closedTitle : labels.title}</span>
            <span className={styles.status}>
              <span className={styles.statusDot} aria-hidden="true" />
              {closed ? labels.closed : urgent ? labels.soon : labels.open}
            </span>
          </div>
        </>}
        <button type="button" data-grip className={styles.grip} title="Drag to move · Arrow keys to reposition" aria-label="Move deadline timer: up and down arrows move it, left and right switch sides" onKeyDown={onGripKey}>
          <GripHorizontal size={16} aria-hidden="true" />
        </button>
      </div>

      <div className={styles.body} role="timer" aria-live="off" aria-label={spoken}>
        {closed ? (collapsed ? (
          <span className={styles.closed} aria-hidden="true">
            <Lock size={20} strokeWidth={1.7} />
            <span>Closed</span>
          </span>
        ) : labels.closedSummary ? (
          <div className={styles.review} aria-hidden="true">
            <span className={styles.reviewIcon}><Lock size={18} strokeWidth={1.8} /></span>
            <div className={styles.reviewText}><strong>{labels.closed}</strong><span>{labels.closedSummary}</span></div>
          </div>
        ) : (
          <div className={styles.review} aria-hidden="true">
            <span className={styles.reviewIcon}><ClipboardCheck size={18} strokeWidth={1.8} /></span>
            <div className={styles.reviewText}>
              <strong>{shared ? "Results have been shared" : "We’re reviewing applications"}</strong>
              <span>{shared ? "Check the inbox of the email you applied with." : `Thank you for applying. Results will be shared by email within ${REVIEW_DAYS} days.`}</span>
              <span className={styles.resultsBy}><CalendarCheck size={13} strokeWidth={1.8} /> {shared ? `Shared on ${sharedDay}` : `Results by ${resultsDay}`}</span>
            </div>
          </div>
        )) : (
          <>
            {collapsed ? (
              <span className={styles.compact} aria-hidden="true">
                <Timer size={18} strokeWidth={1.8} className={styles.compactIcon} />
                <span className={styles.compactValue}>
                  {left.days > 0 ? <>{left.days}<i>d</i></> : left.hours > 0 ? <>{left.hours}<i>h</i></> : left.minutes > 0 ? <>{left.minutes}<i>m</i></> : <>{left.seconds}<i>s</i></>}
                </span>
                <span className={styles.compactLabel}>left</span>
              </span>
            ) : (
              <>
                <span className={styles.caption} aria-hidden="true">{labels.caption}</span>
                <span className={styles.units} aria-hidden="true">
                  <Unit value={left.days} label="Days" />
                  <Unit value={left.hours} label="Hrs" />
                  <Unit value={left.minutes} label="Min" />
                  <Unit value={left.seconds} label="Sec" />
                </span>
              </>
            )}
          </>
        )}
      </div>

      <div className={styles.footer}>
        {!collapsed && <div className={styles.deadline}>
          <CalendarDays size={15} strokeWidth={1.7} aria-hidden="true" />
          <time dateTime={deadlineDate.toISOString()}>
            <span>{dateLabel}</span>
            <span className={styles.deadlineClock}>{clockLabel}</span>
          </time>
        </div>}
        <button type="button" className={styles.toggle} onClick={toggle} title={collapsed ? "Expand timer" : "Minimize timer"} aria-expanded={!collapsed} aria-label={collapsed ? "Expand deadline timer" : "Minimize deadline timer"}>
          <ToggleIcon size={17} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
