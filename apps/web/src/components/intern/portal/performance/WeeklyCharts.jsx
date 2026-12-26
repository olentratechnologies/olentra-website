"use client";

import { useEffect, useRef, useState } from "react";
import { BarChart3, Table2 } from "lucide-react";
import { dayLabel, weekLabel, weeklyCharts } from "@/lib/intern/performance-model.mjs";
import { EmptyState, IconButton, SrOnly, Widget, kitStyles } from "../../dashboard/kit";
import styles from "./performance.module.css";

const HEIGHT = 126, PAD = { top: 16, bottom: 20 }, PLOT = HEIGHT - PAD.top - PAD.bottom;

function useWidth(ref) {
  const [width, setWidth] = useState(280);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(120, Math.round(entry.contentRect.width))));
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** A column with a rounded top, standing on the baseline. */
const column = (x, y, width, height) => {
  const r = Math.min(4, width / 2, height);
  return `M ${x} ${y + height} V ${y + r} Q ${x} ${y} ${x + r} ${y} H ${x + width - r} Q ${x + width} ${y} ${x + width} ${y + r} V ${y + height} Z`;
};

/** Four small charts over the same weeks. Pointing at a week, or the arrow keys, reads it in all four. */
export default function WeeklyCharts({ data }) {
  const { weeks } = data;
  const [view, setView] = useState("chart");
  const [active, setActive] = useState(null);
  const charts = weeklyCharts(data);
  const onKey = (event) => {
    const last = weeks.length - 1, from = active ?? last + 1;
    const next = { ArrowLeft: from - 1, ArrowRight: active === null ? last : active + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(Math.max(0, Math.min(last, next)));
  };
  const week = active === null ? null : weeks[active];
  const value = (chart, index) => (chart.values[index] === null ? "Nothing" : chart.format(chart.values[index], weeks[index]));
  return (
    <Widget id="weeks" title="Week by week" icon={BarChart3} tone="blue" stagger={4} info="Weeks run from Monday to Sunday, India time."
      status={weeks.length ? "ready" : "empty"} empty={<EmptyState icon={BarChart3} title="Your first week starts with your internship" />}
      actions={weeks.length > 0 && <IconButton label={view === "chart" ? "Show as table" : "Show as charts"} icon={view === "chart" ? Table2 : BarChart3} size="sm" onClick={() => setView(view === "chart" ? "table" : "chart")} aria-pressed={view === "table"} />}>
      {view === "table" ? (
        <div className={kitStyles.tableScroll}>
          <table className={kitStyles.dataTable}>
            <caption className={kitStyles.srOnly}>Your numbers for each week</caption>
            <thead><tr><th scope="col">Week of</th>{charts.map((chart) => <th key={chart.id} scope="col">{chart.label}</th>)}</tr></thead>
            <tbody>{weeks.map((row, index) => <tr key={row.week}><th scope="row">{dayLabel(row.monday, { weekday: false })}</th>{charts.map((chart) => <td key={chart.id}>{chart.values[index] === null ? "—" : chart.format(chart.values[index], row)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div className={styles.weekly} tabIndex={0} role="group" aria-roledescription="charts" aria-label="Your numbers week by week. Use the left and right arrow keys to read each week." onKeyDown={onKey} onBlur={() => setActive(null)} onPointerLeave={() => setActive(null)}>
          {charts.map((chart) => <Chart key={chart.id} chart={chart} weeks={weeks} active={active} onPick={setActive} />)}
          <SrOnly aria-live="polite">{week ? `${weekLabel(week)}. ${charts.filter((chart) => !chart.empty).map((chart) => `${chart.label}: ${value(chart, active)}`).join(". ")}` : ""}</SrOnly>
        </div>
      )}
    </Widget>
  );
}

function Chart({ chart, weeks, active, onPick }) {
  const ref = useRef(null), width = useWidth(ref);
  const slot = width / weeks.length, bar = Math.max(3, Math.min(24, slot - 2));
  const center = (index) => slot * index + slot / 2, y = (value) => PAD.top + PLOT - (Math.min(value, chart.top) / chart.top) * PLOT;
  const week = active === null ? null : weeks[active], reading = week && !chart.empty ? (chart.values[active] === null ? "Nothing" : chart.format(chart.values[active], week)) : null;
  const pick = (event) => { const box = ref.current.getBoundingClientRect(); onPick(Math.max(0, Math.min(weeks.length - 1, Math.floor((event.clientX - box.left) / slot)))); };
  // A line per run of weeks: a week with no check-in leaves a gap.
  const runs = chart.values.reduce((list, value, index) => { if (value === null) list.push([]); else list.at(-1).push([center(index), y(value)]); return list; }, [[]]).filter((run) => run.length > 1);
  return (
    <figure className={styles.chart} data-empty={chart.empty ? "true" : undefined}>
      <figcaption>
        <span>{chart.label}</span>
        <p aria-hidden="true">{reading ? <><strong>{reading}</strong><small>{weekLabel(week)}</small></> : <><strong>{chart.total}</strong><small>{chart.empty ? "" : chart.note}</small></>}</p>
      </figcaption>
      <div ref={ref} className={styles.plot} aria-hidden="true" onPointerMove={chart.empty ? undefined : pick}>
        {chart.empty ? <p>{chart.empty}</p> : (
          <svg width={width} height={HEIGHT} focusable="false">
            <line className={styles.grid} x1="0" x2={width} y1={PAD.top} y2={PAD.top} />
            <text className={styles.tick} x="0" y={PAD.top - 5}>{chart.id === "attendance" ? "100%" : chart.top}</text>
            {active !== null && <rect className={styles.band} x={slot * active} y={PAD.top} width={slot} height={PLOT} rx="4" />}
            {chart.id === "mood" ? (
              <>
                {runs.map((run, index) => <polyline key={index} className={styles.line} points={run.map((point) => point.join(",")).join(" ")} />)}
                {chart.values.map((value, index) => value !== null && <circle key={index} className={styles.dot} cx={center(index)} cy={y(value)} r="5" />)}
              </>
            ) : chart.values.map((value, index) => value ? <path key={index} className={styles.bar} data-dim={(active !== null && active !== index) || undefined} d={column(center(index) - bar / 2, y(value), bar, PAD.top + PLOT - y(value))} /> : null)}
            <line className={styles.axis} x1="0" x2={width} y1={PAD.top + PLOT} y2={PAD.top + PLOT} />
            <text className={styles.tick} x="0" y={HEIGHT - 5}>{dayLabel(weeks[0].monday, { weekday: false })}</text>
            {weeks.length > 1 && <text className={styles.tick} x={width} y={HEIGHT - 5} textAnchor="end">{dayLabel(weeks.at(-1).monday, { weekday: false })}</text>}
          </svg>
        )}
      </div>
    </figure>
  );
}
