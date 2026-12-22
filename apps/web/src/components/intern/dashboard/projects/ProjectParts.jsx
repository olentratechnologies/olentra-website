"use client";

import { useEffect, useId, useState } from "react";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import QueryStatus from "../QueryStatus";
import { Avatar, Pagination, SearchBox, TrackBadge } from "../DashboardUI";
import { useInternship } from "../../InternshipProvider";
import { useBatchScope } from "../BatchScope";
import { ALL_BATCHES, scopeParams } from "@/lib/intern/batch-scope.mjs";
import { SCHEDULE_VIEWS, scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import { otherBatchNote, selectEveryone } from "@/lib/intern/projects-model.mjs";
import styles from "../portfolio.module.css";

// Moved from ProjectsPage.jsx: the project cover artwork and the active-intern picker
// (the project detail page imports the picker through ProjectsPage.jsx).

/** The "cube" / "sphere" project cover. */
export function GeometricArtwork({ kind }) {
  const uniqueId = useId().replaceAll(":", "");
  const id = `project-art-${uniqueId}`;
  return (
    <svg
      viewBox="0 0 300 200"
      fill="none"
      aria-hidden="true"
      className={styles.geometricArt}
    >
      <defs>
        <linearGradient
          id={`${id}-face`}
          x1="85"
          y1="40"
          x2="210"
          y2="160"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#bcadff" />
          <stop offset=".45" stopColor="#7750ef" />
          <stop offset="1" stopColor="#263b94" />
        </linearGradient>
        <linearGradient
          id={`${id}-left`}
          x1="90"
          y1="50"
          x2="150"
          y2="165"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#bf7aff" />
          <stop offset="1" stopColor="#452aa4" />
        </linearGradient>
        <linearGradient
          id={`${id}-right`}
          x1="155"
          y1="45"
          x2="222"
          y2="150"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#9ee7ff" />
          <stop offset=".5" stopColor="#4a90ff" />
          <stop offset="1" stopColor="#232a80" />
        </linearGradient>
        <radialGradient id={`${id}-sphere`} cx="30%" cy="20%" r="85%">
          <stop stopColor="#e1f4ff" />
          <stop offset=".25" stopColor="#79c8ff" />
          <stop offset=".55" stopColor="#4d7bdf" />
          <stop offset="1" stopColor="#24265f" />
        </radialGradient>
        <radialGradient id={`${id}-halo`}>
          <stop
            stopColor={kind === "cube" ? "#a174ff" : "#62baff"}
            stopOpacity=".55"
          />
          <stop offset="1" stopColor="#4c7aff" stopOpacity="0" />
        </radialGradient>
        <filter id={`${id}-blur`}>
          <feGaussianBlur stdDeviation="9" />
        </filter>
      </defs>
      <ellipse
        cx="150"
        cy="163"
        rx="68"
        ry="12"
        fill="#101736"
        opacity=".55"
        filter={`url(#${id}-blur)`}
      />
      <ellipse cx="150" cy="100" rx="130" ry="90" fill={`url(#${id}-halo)`} />
      {kind === "cube" ? (
        <g>
          <path
            d="m150 29 65 36-65 38-65-38 65-36Z"
            fill={`url(#${id}-face)`}
            stroke="#d5c6ff"
            strokeWidth="1.5"
          />
          <path
            d="m85 65 65 38v71l-65-38V65Z"
            fill={`url(#${id}-left)`}
            stroke="#bd8cff"
            strokeWidth="1.5"
          />
          <path
            d="m150 103 65-38v71l-65 38v-71Z"
            fill={`url(#${id}-right)`}
            stroke="#b1d0ff"
            strokeWidth="1.5"
          />
          <path
            d="m150 42 43 24-43 25-43-25 43-24Z"
            stroke="#e3d6ff"
            strokeOpacity=".55"
          />
          <path
            d="m97 86 41 24v42l-41-24V86Z"
            stroke="#e0acff"
            strokeOpacity=".6"
          />
          <path
            d="m162 110 41-24v42l-41 24v-42Z"
            stroke="#bceaff"
            strokeOpacity=".55"
          />
          <path
            d="m85 65 65 38 65-38M150 103v71"
            stroke="#e0dbff"
            strokeWidth="2"
          />
          <circle cx="85" cy="65" r="3" fill="#ecbfff" />
          <circle cx="215" cy="65" r="3" fill="#bdeaff" />
          <circle cx="150" cy="103" r="3" fill="#fff" />
        </g>
      ) : (
        <g>
          <circle
            cx="150"
            cy="99"
            r="61"
            fill={`url(#${id}-sphere)`}
            stroke="#a9d5ff"
            strokeOpacity=".7"
          />
          <ellipse
            cx="150"
            cy="99"
            rx="61"
            ry="20"
            stroke="#b6d7ff"
            strokeOpacity=".55"
            transform="rotate(-25 150 99)"
          />
          <ellipse
            cx="150"
            cy="99"
            rx="22"
            ry="61"
            stroke="#a5d6ff"
            strokeOpacity=".5"
            transform="rotate(-25 150 99)"
          />
          <ellipse
            cx="150"
            cy="99"
            rx="47"
            ry="61"
            stroke="#b7d9ff"
            strokeOpacity=".35"
            transform="rotate(-25 150 99)"
          />
          <path
            d="M98 68c29 16 68 11 95-13M103 139c27-28 68-42 107-33"
            stroke="#c5ddff"
            strokeOpacity=".45"
          />
          <ellipse
            cx="150"
            cy="100"
            rx="97"
            ry="31"
            stroke="#9caeff"
            strokeWidth="2"
            transform="rotate(-25 150 100)"
          />
          <ellipse
            cx="150"
            cy="100"
            rx="104"
            ry="34"
            stroke="#6786ff"
            strokeOpacity=".45"
            transform="rotate(-25 150 100)"
          />
          <circle cx="69" cy="130" r="5" fill="#ba8cff" />
          <circle cx="230" cy="68" r="4" fill="#aff0ff" />
        </g>
      )}
      <path
        d="M54 56h8m-4-4v8M239 138h7m-3.5-3.5v7"
        stroke="#c4d9ff"
        strokeOpacity=".6"
        strokeLinecap="round"
      />
      <circle cx="225" cy="36" r="2" fill="#a7caff" />
      <circle cx="59" cy="157" r="1.5" fill="#c0b0ff" />
    </svg>
  );
}

const PICKER_PAGE = 20;
/** The most interns one project can have (the server's limit). */
const TEAM_MAX = 100;
const SCHEDULES = [{ value: "all", label: "All" }, ...SCHEDULE_VIEWS.map((value) => ({ value, label: scheduleLabel(value) }))];
const pickerPeople = (items) => items.map((item) => ({ ...item.application, internshipStatus: item.status, internBatch: item.batch })).filter((person) => person.id);

/**
 * Active interns to tick, narrowed by search, Full-time / Part-time and batch. "Select all" ticks
 * everyone who matches, on every page. `batch` is the project's: the filter starts there. `fixed` are
 * people already on the project, who can't be cleared here.
 */
export function TeamPicker({ selected, onChange, onPeople, label = "Assign team members", batch = "", fixed = [] }) {
  const { commands } = useInternship();
  const { batches } = useBatchScope();
  const [search, setSearch] = useState("");
  const [schedule, setSchedule] = useState("all");
  const [batchFilter, setBatchFilter] = useState(batch || ALL_BATCHES);
  const [page, setPage] = useState(1);
  const [selecting, setSelecting] = useState(false);
  const [note, setNote] = useState("");
  const debouncedSearch = useInternSearch(search);
  const filters = { status: "Active", search: debouncedSearch, ...scopeParams({ batch: batchFilter, schedule }) };
  const peopleQuery = useInternQuery("intern.list", { ...filters, page, pageSize: PICKER_PAGE });
  const listing = peopleQuery.data || { items: [], total: 0 };
  // Another batch chosen for the project: show that batch's interns.
  useEffect(() => { setBatchFilter(batch || ALL_BATCHES); }, [batch]);
  useEffect(() => { setPage(1); setNote(""); }, [search, schedule, batchFilter]);
  useEffect(() => { if (peopleQuery.data) onPeople(pickerPeople(peopleQuery.data.items)); }, [peopleQuery.data, onPeople]);
  useEffect(() => {
    if (!peopleQuery.data || page <= 1) return;
    const lastPage = Math.max(1, Math.ceil(peopleQuery.data.total / PICKER_PAGE));
    if (page > lastPage) setPage(lastPage);
  }, [peopleQuery.data, page]);
  const displayed = pickerPeople(listing.items);
  const clearable = selected.some((id) => !fixed.includes(id));

  async function selectAll() {
    if (selecting) return;
    setSelecting(true); setNote("");
    try {
      const found = new Map();
      for (let next = 1; ; next += 1) {
        const result = await commands.listInterns({ ...filters, page: next, pageSize: 100 });
        if (!result.ok) { setNote(typeof result.error === "string" ? result.error : "Couldn’t load everyone. Try again."); return; }
        const people = pickerPeople(result.data.items || []);
        for (const person of people) found.set(person.id, person);
        if (!people.length || next * 100 >= result.data.total) break;
      }
      onPeople([...found.values()]);
      const { ids, added, left } = selectEveryone(selected, [...found.keys()], TEAM_MAX);
      onChange(ids);
      setNote(left ? `Selected ${added}. A project can have up to ${TEAM_MAX} interns, so ${left} ${left === 1 ? "wasn’t" : "weren’t"} selected.` : added ? `Selected ${added} ${added === 1 ? "intern" : "interns"}.` : "Everyone here is already selected.");
    } finally { setSelecting(false); }
  }

  // While typing, wait for the matching list, so "Select all" never picks for the previous search.
  const settled = Boolean(peopleQuery.data) && !peopleQuery.error && search === debouncedSearch;
  return <fieldset className={styles.teamPicker} disabled={selecting} aria-busy={peopleQuery.loading || peopleQuery.refreshing || selecting}>
    <legend>{label} <span>{selected.length} selected</span></legend>
    <SearchBox value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="Search active interns..." />
    <div className={styles.pickerFilters}>
      <div role="group" aria-label="Schedule" className={styles.pickerSchedule}>
        {SCHEDULES.map((item) => <button type="button" key={item.value} aria-pressed={schedule === item.value} onClick={() => setSchedule(item.value)}>{item.label}</button>)}
      </div>
      <select aria-label="Batch of the interns shown" value={batchFilter} onChange={(event) => setBatchFilter(event.target.value)}>
        <option value={ALL_BATCHES}>All batches</option>
        {batchFilter !== ALL_BATCHES && !batches.some((row) => row.name === batchFilter) && <option value={batchFilter}>{batchFilter}</option>}
        {batches.map((row) => <option key={row.name} value={row.name}>{row.name}</option>)}
      </select>
    </div>
    <div className={styles.pickerActions}>
      <button type="button" disabled={!settled || !listing.total} onClick={() => void selectAll()}>{selecting ? "Selecting…" : settled && listing.total ? `Select all ${listing.total}` : "Select all"}</button>
      {clearable && <button type="button" onClick={() => { onChange(selected.filter((id) => fixed.includes(id))); setNote(""); }}>Clear selection</button>}
      <span role="status">{note}</span>
    </div>
    <QueryStatus query={peopleQuery} label="active interns" />
    <div className={styles.pickerList}>
      {displayed.map((person) => <label className={styles.pickerPerson} key={person.id}>
        <input type="checkbox" checked={selected.includes(person.id)} disabled={fixed.includes(person.id)} onChange={(event) => { setNote(""); onChange(event.target.checked ? [...new Set([...selected, person.id])] : selected.filter((id) => id !== person.id)); }} />
        <Avatar person={person} size={30} />
        <span><strong>{person.name}</strong><small>{[scheduleLabel(person.schedule), person.internBatch, fixed.includes(person.id) ? "Already on the project" : ""].filter(Boolean).join(" · ") || person.program}</small></span>
        <TrackBadge programId={person.programId} />
      </label>)}
      {peopleQuery.data && !displayed.length && <p className={styles.pickerEmpty}>No active interns match these filters.</p>}
    </div>
    {peopleQuery.data && <Pagination page={page} pageSize={PICKER_PAGE} total={listing.total} onChange={setPage} />}
  </fieldset>;
}

/** Says when picked interns are in another batch than the project. It never blocks adding them. */
export function OtherBatchNote({ batch, ids, people, interns }) {
  const note = otherBatchNote(batch, ids.map((id) => {
    const person = people.get(id);
    return { name: person?.name, batch: interns.find((intern) => intern.applicationId === id)?.batch || person?.internBatch };
  }));
  return <p role="status" className={note ? styles.batchNote : undefined}>{note}</p>;
}

/**
 * How a project's interns submit: the whole project once, or task by task. Used by New project and
 * Edit details; `field` and `check` are the form's own styles.
 */
export function HandInFields({ handIn, required, onChange, disabled = false, field, check }) {
  const id = useId();
  return <>
    <label className={field}>How interns submit
      <select value={handIn} disabled={disabled} aria-describedby={id} onChange={(event) => onChange({ handIn: event.target.value })}>
        <option value="project">The whole project</option>
        <option value="tasks">Task by task</option>
      </select>
      <small id={id}>{handIn === "project" ? "Each intern submits the finished project. You don’t need to add tasks." : "Interns can only submit work for tasks you assign to them."}</small>
    </label>
    {handIn === "project" && <label className={check}>
      <input type="checkbox" checked={required} disabled={disabled} onChange={(event) => onChange({ handInRequired: event.target.checked })} />
      Required to complete the internship
    </label>}
  </>;
}

/** Batch choices for a project: every batch, plus the saved one if it's no longer listed, and "No batch" while there is none. */
export function BatchOptions({ batches, value, allowNone = false }) {
  const names = batches.map((row) => row.name);
  return <>
    {(allowNone || !value) && <option value="">No batch</option>}
    {value && !names.includes(value) && <option value={value}>{value}</option>}
    {names.map((name) => <option key={name} value={name}>{name}</option>)}
  </>;
}
