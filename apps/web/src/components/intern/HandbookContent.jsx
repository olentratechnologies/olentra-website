"use client";

import { useEffect, useMemo, useRef } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import styles from "./handbook-content.module.css";

/** "Code of **Conduct**" → "code-of-conduct". Shared by the contents list and the headings. */
export function headingSlug(text) {
  return String(text || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "section";
}
const plain = (markdown) => markdown.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`~]/g, "").replace(/\s+#+\s*$/, "").trim();
const textOf = (node) => (node?.type === "text" ? node.value : (node?.children || []).map(textOf).join(""));

/** Drops a leading "# Title" line when it repeats the handbook's title, which is shown above it anyway. */
export function withoutRepeatedTitle(body, title) {
  const text = String(body || "");
  const match = /^\s*#\s+(.+)\n?/.exec(text);
  if (!match || !title || plain(match[1]).toLowerCase() !== String(title).trim().toLowerCase()) return text;
  return text.slice(match[0].length).replace(/^\s+/, "");
}

/** The sections a reader can jump to: ## headings (and # headings when there are several). */
export function handbookOutline(body, title) {
  const headings = [];
  let fenced = false;
  for (const line of withoutRepeatedTitle(body, title).split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    const match = !fenced && /^(#{1,2})\s+(.+)$/.exec(line);
    if (match) headings.push({ level: match[1].length, text: plain(match[2]) });
  }
  const topLevel = headings.filter((heading) => heading.level === 1).length > 1;
  return headings.filter((heading) => heading.level === 2 || topLevel).filter((heading) => heading.text).map((heading) => ({ ...heading, id: headingSlug(heading.text) }));
}

function heading(Tag) {
  return function Heading({ node, ...props }) { return <Tag id={headingSlug(textOf(node))} {...props} />; };
}
const components = {
  h1: heading("h1"),
  h2: heading("h2"),
  h3: heading("h3"),
  a: ({ node, href = "", ...props }) => (/^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer" {...props} /> : <a href={href} {...props} />),
  table: ({ node, ...props }) => <div className={styles.tableWrap}><table {...props} /></div>,
};

/**
 * A handbook rendered the same way for admins (preview) and interns (reading): GitHub-flavoured
 * Markdown (tables, task lists), linked headings, no raw HTML. `onReachEnd` fires once when the
 * end of the text scrolls into view.
 */
export default function HandbookContent({ body: raw, title, onReachEnd, className = "" }) {
  const body = useMemo(() => withoutRepeatedTitle(raw, title), [raw, title]);
  const end = useRef(null);
  const fired = useRef(false);
  const callback = useRef(onReachEnd);
  useEffect(() => { callback.current = onReachEnd; }, [onReachEnd]);
  useEffect(() => { fired.current = false; }, [body]);
  useEffect(() => {
    const target = end.current;
    if (!target || !callback.current) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !fired.current) { fired.current = true; callback.current?.(); }
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [body]);
  const plugins = useMemo(() => [remarkGfm], []);
  return (
    <div className={`${styles.prose} ${className}`}>
      <Markdown remarkPlugins={plugins} components={components} skipHtml>{body || ""}</Markdown>
      <div ref={end} className={styles.end} aria-hidden="true" />
    </div>
  );
}
