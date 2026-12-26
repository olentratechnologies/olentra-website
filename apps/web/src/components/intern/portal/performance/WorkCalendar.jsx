"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarDays, LayoutGrid, Table2 } from "lucide-react";
import { calendarWeeks, dayLabel, dayReadout } from "@/lib/intern/performance-model.mjs";
import { EmptyState, IconButton, SrOnly, Widget, cx, kitStyles } from "../../dashboard/kit";
import styles from "./performance.module.css";

const WEEKDAYS = ["Mon", "", "Wed", "", "Fri", "", ""];

/** Every day of the internship so far, darker when more was recorded. One Tab stop; arrow keys read each day. */
export default function WorkCalendar({ data }) {
  const { days, consistency } = data;
  const [view, setView] = useState("chart");
  const [active, setActive] = useState(null);
  const [spot, setSpot] = useState(null);
  const boxRef = useRef(null), scrollRef = useRef(null);
  const weeks = calendarWeeks(days), day = active === null ? null : days[active];

  // When the weeks don't all fit, open at the latest one.
  useEffect(() => { const box = scrollRef.current; if (box) box.scrollLeft = box.scrollWidth; }, [view, weeks.length]);

  const show = (index) => {
    const cell = boxRef.current?.querySelector(`[data-index="${index}"]`);
    if (!cell) return;
    cell.scrollIntoView({ block: "nearest", inline: "nearest" });
    const box = boxRef.current.getBoundingClientRect(), at = cell.getBoundingClientRect();
    setSpot({ left: Math.min(Math.max(at.left - box.left + at.width / 2, 90), Math.max(90, box.width - 90)), top: at.top - box.top });
    setActive(index);
  };
  const hide = () => { setActive(null); setSpot(null); };
  const onKey = (event) => {
    const last = days.length - 1, from = active ?? last;
    const next = { ArrowUp: from - 1, ArrowDown: from + 1, ArrowLeft: from - 7, ArrowRight: from + 7, Home: 0, End: last }[event.key];
    if (event.key === "Escape") return hide();
    if (next === undefined) return;
    event.preventDefault();
    show(active === null && event.key.startsWith("Arrow") ? last : Math.max(0, Math.min(last, next)));
  };

  return (
    <Widget id="calendar" title="Your work, day by day" icon={CalendarDays} tone="blue" stagger={3}
      info="Updates, hand-ins, tasks started and check-ins sent on each day. Time spent in the portal isn’t counted anywhere on this page."
      status={days.length ? "ready" : "empty"} empty={<EmptyState icon={CalendarDays} title="Your calendar starts with your internship">Every day you record work fills a square.</EmptyState>}
      actions={days.length > 0 && <IconButton label={view === "chart" ? "Show as table" : "Show as calendar"} icon={view === "chart" ? Table2 : LayoutGrid} size="sm" onClick={() => { hide(); setView(view === "chart" ? "table" : "chart"); }} aria-pressed={view === "table"} />}>
      <div className={styles.calendar}>
        {view === "table" ? (
          <div className={cx(kitStyles.tableScroll, styles.calendarTable)}>
            <table className={kitStyles.dataTable}>
              <caption className={kitStyles.srOnly}>What you recorded each day, newest first</caption>
              <thead><tr><th scope="col">Day</th><th scope="col">Recorded</th></tr></thead>
              <tbody>{[...days].reverse().map((row) => <tr key={row.day}><th scope="row">{dayLabel(row.day)}</th><td>{dayReadout(row)}</td></tr>)}</tbody>
            </table>
          </div>
        ) : (
          <div className={styles.heatBox} ref={boxRef} style={{ "--heat-width": `${Math.max(250, 40 + weeks.length * 40)}px` }}>
            <div ref={scrollRef} className={styles.heatScroll} tabIndex={0} role="group" aria-roledescription="calendar" aria-label="Your work day by day. Use the arrow keys to read each day." onKeyDown={onKey} onBlur={hide}
              onPointerOver={(event) => { const index = event.target.dataset?.index; if (index !== undefined) show(Number(index)); }} onPointerLeave={hide} onScroll={() => { if (spot && active !== null) setSpot(null); }}>
              <div className={styles.heat}>
                <div className={styles.heatDays} aria-hidden="true"><span />{WEEKDAYS.map((label, index) => <span key={index}>{label}</span>)}</div>
                {weeks.map((week) => (
                  <div key={week.key} className={styles.heatWeek} aria-hidden="true">
                    <span>{week.month}</span>
                    {week.cells.map((cell, index) => cell ? <i key={index} data-index={cell.index} data-level={cell.level} data-off={cell.level ? undefined : cell.off || (cell.working ? undefined : "rest")} data-today={cell.day === data.today || undefined} data-active={cell.index === active || undefined} /> : <i key={index} data-blank="true" />)}
                  </div>
                ))}
              </div>
            </div>
            {day && spot && <div className={styles.tip} style={{ left: spot.left, top: spot.top }} aria-hidden="true"><strong>{dayLabel(day.day)}</strong><span>{dayReadout(day)}</span></div>}
            <SrOnly aria-live="polite">{day ? `${dayLabel(day.day)}: ${dayReadout(day)}` : ""}</SrOnly>
            <ul className={styles.heatKey} aria-label="What the squares mean">
              <li><i data-level="0" />Nothing recorded</li><li><i data-level="1" /><i data-level="2" /><i data-level="3" />More recorded</li>
              {days.some((row) => row.off === "leave") && <li><i data-off="leave" />On leave</li>}
              {days.some((row) => row.off === "suspended") && <li><i data-off="suspended" />Suspended</li>}
              <li><i data-off="rest" />Not a working day</li>
            </ul>
          </div>
        )}
        <dl className={styles.calendarFacts}>
          <div><dt>Working days with work</dt><dd>{consistency.daysExpected ? <>{consistency.daysWorked} <small>of {consistency.daysExpected}</small></> : "—"}</dd></div>
          <div><dt>Current streak</dt><dd>{consistency.streak} <small>{consistency.streak === 1 ? "day" : "days"}</small></dd></div>
          <div><dt>Best streak</dt><dd>{consistency.longestStreak} <small>{consistency.longestStreak === 1 ? "day" : "days"}</small></dd></div>
          <div><dt>Weekly check-ins sent</dt><dd>{consistency.checkinsExpected ? <>{consistency.checkinsSent} <small>of {consistency.checkinsExpected}</small></> : "—"}</dd></div>
        </dl>
      </div>
    </Widget>
  );
}
