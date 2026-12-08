"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { LineChart, Table2, TrendingUp } from "lucide-react";
import { monotoneLinePath } from "@/lib/intern/monotone-line-path.mjs";
import { monthlySeries } from "@/lib/intern/overview-model.mjs";
import { Delta, EmptyState, IconButton, Segmented, SrOnly, Widget, formatNumber, kitStyles } from "../kit";
import styles from "./overview.module.css";

const HEIGHT = 260, PAD = { top: 14, right: 12, bottom: 26, left: 40 };
const SPANS = [{ value: "3", label: "3M", ariaLabel: "Last 3 months" }, { value: "6", label: "6M", ariaLabel: "Last 6 months" }, { value: "12", label: "12M", ariaLabel: "Last 12 months" }];
const MODES = [{ value: "roles", label: "By role" }, { value: "total", label: "Total" }];

/** 0, a round step and a round top for the y axis. */
function niceScale(max) {
  if (max <= 0) return { top: 4, ticks: [0, 1, 2, 3, 4] };
  const rough = max / 4, magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((value) => value >= rough);
  const top = Math.ceil(max / step) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, index) => index * step) };
}

function useWidth(ref) {
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.round(entry.contentRect.width))));
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export function TrendWidget({ analytics, programs, density, stagger, id = "trend" }) {
  const [span, setSpan] = useState("12");
  const [mode, setMode] = useState("roles");
  const [view, setView] = useState("chart");
  const [hidden, setHidden] = useState([]);
  const [active, setActive] = useState(null);
  const chartRef = useRef(null);
  const width = useWidth(chartRef);

  const data = useMemo(() => monthlySeries(analytics, { span: Number(span), programs }), [analytics, span, programs]);
  const previous = useMemo(() => monthlySeries(analytics, { span: Number(span) * 2, programs }), [analytics, span, programs]);
  const priorTotal = previous.months.length === Number(span) * 2 ? previous.total - data.total : null;
  const change = priorTotal ? Math.round(((data.total - priorTotal) / priorTotal) * 100) : null;
  // With no role breakdown (or roles all hidden), show the total.
  const breakdown = data.series.length ? mode : "total";
  const series = breakdown === "roles" ? data.series.filter((row) => !hidden.includes(row.id)) : [{ id: "total", name: "All roles", color: "var(--ad-chart-series-1)", values: data.months.map((month) => month.total) }];
  const months = data.months;

  // Stack the visible series month by month.
  const stacks = months.map((_, index) => { let sum = 0; return series.map((row) => { const y0 = sum; sum += row.values[index] || 0; return { id: row.id, y0, y1: sum }; }); });
  const tops = stacks.map((stack) => stack.at(-1)?.y1 || 0);
  const { top, ticks } = niceScale(Math.max(...tops, 0));
  const innerW = width - PAD.left - PAD.right, innerH = HEIGHT - PAD.top - PAD.bottom;
  const x = (index) => PAD.left + (months.length === 1 ? innerW / 2 : (index * innerW) / (months.length - 1));
  const y = (value) => PAD.top + innerH - (value / top) * innerH;
  const areas = series.map((row, seriesIndex) => {
    const upper = months.map((_, index) => ({ x: x(index), y: y(stacks[index][seriesIndex].y1) }));
    const lower = months.map((_, index) => ({ x: x(index), y: y(stacks[index][seriesIndex].y0) })).reverse();
    const line = monotoneLinePath(upper);
    return { ...row, line, area: `${line} ${monotoneLinePath(lower).replace(/^M/, "L")} Z` };
  });

  const pick = (clientX) => {
    const box = chartRef.current?.getBoundingClientRect();
    if (!box || !months.length) return;
    const step = months.length === 1 ? innerW : innerW / (months.length - 1);
    setActive(Math.max(0, Math.min(months.length - 1, Math.round((clientX - box.left - PAD.left) / step))));
  };
  const onKey = (event) => {
    const last = months.length - 1;
    const next = { ArrowLeft: (active ?? last) - 1, ArrowRight: (active ?? -1) + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(Math.max(0, Math.min(last, next)));
  };
  const readout = (index) => {
    const month = months[index];
    if (!month) return "";
    const parts = breakdown === "roles" ? series.map((row) => `${row.name} ${row.values[index] || 0}`).join(", ") : "";
    return `${month.label} ${month.key?.slice(0, 4) || ""}: ${formatNumber(month.total)} applications${parts ? `. ${parts}` : ""}.`;
  };
  const tooltipLeft = active === null ? 0 : x(active) + 14 + 200 > width ? x(active) - 214 : x(active) + 14;
  const empty = !data.total;

  return (
    <Widget id={id} title="Applications trend" icon={TrendingUp} tone="blue" density={density} stagger={stagger}
      info="Applications received each month, from the program's analytics. Stacked by role, or as one total."
      status={empty ? "empty" : "ready"}
      empty={<EmptyState icon={LineChart} title="No applications yet">Monthly trends appear here once people start applying.</EmptyState>}
      actions={<IconButton label={view === "chart" ? "Show as table" : "Show as chart"} icon={view === "chart" ? Table2 : LineChart} size="sm" onClick={() => setView(view === "chart" ? "table" : "chart")} aria-pressed={view === "table"} />}>
      <div className={styles.chartToolbar}>
        <div className={styles.chartSummary}>
          <strong>{formatNumber(data.total)}</strong>
          <span>in the last {span} months</span>
          {change !== null && <Delta value={change} label={`vs the ${span} months before`} />}
        </div>
        <div className={styles.chartControls}>
          {data.series.length > 1 && <Segmented label="Chart breakdown" value={mode} onChange={setMode} items={MODES} />}
          <Segmented label="Time range" value={span} onChange={(value) => { setSpan(value); setActive(null); }} items={SPANS} />
        </div>
      </div>

      {view === "table" ? (
        <div className={kitStyles.tableScroll}>
          <table className={kitStyles.dataTable}>
            <caption className={kitStyles.srOnly}>Applications per month, last {span} months</caption>
            <thead><tr><th scope="col">Month</th>{data.series.map((row) => <th key={row.id} scope="col">{row.name}</th>)}<th scope="col">Total</th></tr></thead>
            <tbody>
              {months.map((month, index) => (
                <tr key={month.key}><th scope="row">{month.label} {month.key?.slice(0, 4)}</th>{data.series.map((row) => <td key={row.id}>{formatNumber(row.values[index])}</td>)}<td><b>{formatNumber(month.total)}</b></td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div
            ref={chartRef}
            className={styles.chart}
            tabIndex={0}
            role="group"
            aria-roledescription="chart"
            aria-label={`Applications per month, last ${span} months. Use the left and right arrow keys to read each month.`}
            onPointerMove={(event) => pick(event.clientX)}
            onPointerLeave={() => setActive(null)}
            onKeyDown={onKey}
            onBlur={() => setActive(null)}
          >
            <svg width={width} height={HEIGHT} aria-hidden="true" focusable="false">
              {ticks.map((tick) => (
                <g key={tick}>
                  <line className={styles.gridLine} x1={PAD.left} x2={width - PAD.right} y1={y(tick)} y2={y(tick)} />
                  <text className={styles.axisLabel} x={PAD.left - 8} y={y(tick) + 4} textAnchor="end">{formatNumber(tick, { compact: true })}</text>
                </g>
              ))}
              {months.map((month, index) => (months.length <= 6 || index % 2 === (months.length - 1) % 2) && (
                <text key={month.key} className={styles.axisLabel} x={x(index)} y={HEIGHT - 6} textAnchor="middle">{month.label}</text>
              ))}
              {areas.map((row) => (
                <g key={row.id} style={{ color: row.color }}>
                  <path d={row.area} fill="currentColor" fillOpacity={breakdown === "total" ? 0.16 : 0.22} />
                  <path d={row.line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                </g>
              ))}
              {active !== null && (
                <g>
                  <line className={styles.crosshair} x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + innerH} />
                  {areas.map((row, seriesIndex) => (
                    <circle key={row.id} cx={x(active)} cy={y(stacks[active][seriesIndex].y1)} r="4.5" fill="var(--ad-panel)" stroke={row.color} strokeWidth="2.5" />
                  ))}
                </g>
              )}
            </svg>
            {active !== null && months[active] && (
              <div className={styles.chartTooltip} style={{ left: tooltipLeft }} aria-hidden="true">
                <h4><span>{months[active].label} {months[active].key?.slice(0, 4)}</span><span>{formatNumber(months[active].total)}</span></h4>
                {breakdown === "roles" && (
                  <ul>
                    {[...series].reverse().map((row) => (
                      <li key={row.id}><i className={styles.swatch} style={{ "--swatch": row.color }} /><span>{row.name}</span><b>{formatNumber(row.values[active] || 0)}</b></li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <SrOnly aria-live="polite">{active !== null ? readout(active) : ""}</SrOnly>
          </div>
          {breakdown === "roles" && data.series.length > 1 && (
            <ul className={styles.legend} aria-label="Show or hide roles">
              {data.series.map((row) => (
                <li key={row.id}>
                  <button type="button" className={styles.legendButton} aria-pressed={!hidden.includes(row.id)}
                    onClick={() => setHidden((list) => (list.includes(row.id) ? list.filter((value) => value !== row.id) : list.length >= data.series.length - 1 ? list : [...list, row.id]))}>
                    <i className={styles.swatch} style={{ "--swatch": row.color }} />
                    <span>{row.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Widget>
  );
}
