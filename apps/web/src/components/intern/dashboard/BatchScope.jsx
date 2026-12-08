"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Layers } from "lucide-react";
import { useInternship } from "../InternshipProvider";
import { useInternQuery } from "../useInternQuery";
import { ALL_BATCHES, batchLabel, isBatchScoped, parseBatch, resolveBatch, withBatchParam } from "@/lib/intern/batch-scope.mjs";
import shell from "./dashboard.module.css";
import styles from "./batch-scope.module.css";

/**
 * The top level of the staff dashboard: which batch every intern page shows.
 * Chosen once in the top bar, kept per tab (like Test mode), and written into the address
 * (`?batch=`, left out for the current batch) so a shared link opens the same batch.
 * Pages pass it to their lists and bulk actions explicitly; it is never added to requests behind
 * their back, so nothing writes to a batch it wasn't shown.
 */
const STORAGE_KEY = "olentra_batch_v1";
const readStored = () => { try { return parseBatch(sessionStorage.getItem(STORAGE_KEY)); } catch { return null; } };
const store = (batch) => { try { if (batch) sessionStorage.setItem(STORAGE_KEY, batch); else sessionStorage.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ } };
const addressBatch = () => (typeof window === "undefined" ? null : parseBatch(new URLSearchParams(window.location.search).get("batch")));

const Context = createContext({ batch: ALL_BATCHES, current: "", batches: [], scoped: false, setBatch: () => {}, refresh: () => {} });

export function BatchScopeProvider({ children }) {
  const { account, data } = useInternship();
  const pathname = usePathname();
  const staff = account?.role === "company";
  const list = useInternQuery("program.batches", {}, { enabled: staff });
  const current = list.data?.current || data.settings?.defaultBatch || "";
  const batches = useMemo(() => list.data?.batches || [], [list.data]);
  const known = useMemo(() => batches.map((row) => row.name), [batches]);
  // A link with ?batch= wins; otherwise this tab's last choice. (Pages only render once the workspace
  // has loaded in the browser, so reading storage here can't differ from the server's markup.)
  const [requested, setRequested] = useState(() => (typeof window === "undefined" ? null : addressBatch() || readStored()));
  // A ?batch= link followed inside the dashboard switches too (not the one this provider wrote itself).
  const written = useRef(null);
  useEffect(() => {
    const fromAddress = addressBatch();
    if (fromAddress && fromAddress !== written.current) { setRequested(fromAddress); store(fromAddress); }
  }, [pathname]);

  const batch = resolveBatch(requested, { current, known: list.data ? known : [] });
  const scoped = isBatchScoped(pathname);

  // Keep the address in step on intern pages, so copying it shares the same batch. Only once the
  // current batch is known: before that the batch shown is provisional and mustn't be saved anywhere.
  useEffect(() => {
    if (!scoped || !current || typeof window === "undefined") return;
    const here = `${window.location.pathname}${window.location.search}`;
    const next = withBatchParam(here, batch, current);
    written.current = parseBatch(new URLSearchParams(next.split("?")[1] || "").get("batch"));
    if (next !== here) window.history.replaceState(null, "", next);
  }, [scoped, batch, current, pathname]);

  const setBatch = useCallback((next) => {
    const value = parseBatch(next) || ALL_BATCHES;
    setRequested(value);
    store(value);
  }, []);

  const value = useMemo(() => ({ batch, current, batches, scoped, setBatch, refresh: list.refresh }), [batch, current, batches, scoped, setBatch, list.refresh]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** The batch every intern page shows: `{ batch, current, batches, setBatch }`. `batch` is a name or "all". */
export function useBatchScope() {
  return useContext(Context);
}

const count = (value, noun) => `${value} ${noun}${value === 1 ? "" : "s"}`;

/** The top-bar batch switcher. Hidden on pages that aren't about interns (Settings, Roles, Staff…). */
export function BatchPicker({ canManage = false }) {
  const { batch, current, batches, scoped, setBatch } = useBatchScope();
  const [open, setOpen] = useState(false);
  if (!scoped) return null;
  const pick = (next) => { setBatch(next); setOpen(false); };
  const isCurrent = batch !== ALL_BATCHES && batch === current;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={styles.trigger} data-all={batch === ALL_BATCHES} aria-label={`Batch: ${batchLabel(batch)}. Change batch`}>
          <Layers size={16} aria-hidden="true" />
          <span className={styles.triggerText}>
            <small>Batch</small>
            <strong>{batchLabel(batch)}</strong>
          </span>
          {isCurrent && <em className={styles.currentTag}>Current</em>}
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={`${shell.popover} ${styles.menu}`} align="end" sideOffset={12} collisionPadding={16}>
          <p className={styles.menuLead}>Every intern page shows this batch. Choose Full-time or Part-time on each page.</p>
          <ul className={styles.options} role="listbox" aria-label="Batch">
            {[...batches].reverse().map((row) => (
              <li key={row.name}>
                <button type="button" role="option" aria-selected={batch === row.name} className={styles.option} onClick={() => pick(row.name)}>
                  <span className={styles.optionName}>{row.name}{row.current && <em className={styles.currentTag}>Current</em>}</span>
                  <span className={styles.optionMeta}>{count(row.interns, "intern")} · {count(row.applicants, "applicant")}</span>
                  {batch === row.name && <Check size={16} aria-hidden="true" className={styles.optionCheck} />}
                </button>
              </li>
            ))}
            <li>
              <button type="button" role="option" aria-selected={batch === ALL_BATCHES} className={styles.option} onClick={() => pick(ALL_BATCHES)}>
                <span className={styles.optionName}>All batches</span>
                <span className={styles.optionMeta}>Everyone together. Check each row’s batch before you act.</span>
                {batch === ALL_BATCHES && <Check size={16} aria-hidden="true" className={styles.optionCheck} />}
              </button>
            </li>
          </ul>
          {canManage && <p className={styles.menuFoot}>New applications go into the current batch. <Popover.Close asChild><Link href="/intern/dashboard/settings">Change it in Settings</Link></Popover.Close></p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
