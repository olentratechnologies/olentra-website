"use client";

import { useId, useState } from "react";
import { Link2 } from "lucide-react";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Modal, SearchBox } from "./DashboardUI";
import common from "./pages.module.css";
import quidlo from "./quidlo.module.css";
import styles from "./slack.module.css";

/**
 * Links an intern and a Slack member by picking one from a search. `params(search)` gives the
 * request for `method`; `options(data)` turns its answer into `{ id, label, detail, badges }`;
 * `onLink(option)` resolves to an error message, or "" once linked (the caller closes the dialog).
 */
export default function SlackLinkDialog({ title, description, placeholder, method, params, options, footnote, empty, noun, enabled, onLink, onClose }) {
  const name = useId();
  const [search, setSearch] = useState("");
  const term = useInternSearch(search).trim();
  const query = useInternQuery(method, params(term));
  const list = query.data ? options(query.data) : [];
  const [chosen, setChosen] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function link() {
    if (!chosen || busy) return;
    setBusy(true);
    setError("");
    try {
      const message = await onLink(chosen);
      if (message) setError(message);
    } finally {
      setBusy(false);
    }
  }

  const note = query.data && footnote ? footnote(query.data, list) : "";
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={title} description={description}>
      <div className={styles.pickSearch}>
        <SearchBox value={search} onChange={setSearch} placeholder={placeholder} />
      </div>
      <QueryStatus query={query} label={noun} compact />
      {query.data && !list.length && <p className={styles.pickNote}>{term ? `No ${noun} match “${term}”.` : empty}</p>}
      {list.length > 0 && (
        <ul className={styles.pickList} role="radiogroup" aria-label={`Choose from ${noun}`}>
          {list.map((option) => (
            <li key={option.id}>
              <label className={styles.pick} data-selected={chosen?.id === option.id}>
                <input type="radio" name={name} value={option.id} checked={chosen?.id === option.id} disabled={busy} onChange={() => { setChosen(option); setError(""); }} />
                <span>
                  <strong>{option.label}{option.badges}</strong>
                  {option.detail && <small>{option.detail}</small>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {note && <p className={styles.pickNote}>{note}</p>}
      {error && <p className={common.error} role="alert">{error}</p>}
      <div className={quidlo.dialogActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void link()} disabled={!chosen || busy || !enabled}>
          <Link2 size={15} /> {busy ? "Linking…" : chosen ? `Link ${chosen.label}` : "Link"}
        </Button>
      </div>
    </Modal>
  );
}
