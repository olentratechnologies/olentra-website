"use client";

import { memo, useDeferredValue } from "react";
import Link from "next/link";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { answerLink } from "@/lib/intern/assistant-ui.mjs";
import styles from "./message.module.css";

const PLUGINS = [remarkGfm];

/**
 * Model output is untrusted, so: no raw HTML (skipHtml), no images, and links only to the web
 * (new tab) or to pages of the workspace the person is in (same tab). Anything else shows as plain text.
 */
const COMPONENTS = {
  a: ({ node, href, children }) => {
    const link = answerLink(href);
    if (!link) return <span>{children}</span>;
    return link.external
      ? <a href={link.href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
      : <a href={link.href}>{children}</a>;
  },
  img: ({ alt }) => (alt ? <span>{alt}</span> : null),
  pre: ({ node, ...props }) => <pre tabIndex={0} {...props} />,
  table: ({ node, ...props }) => <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Answer table"><table {...props} /></div>,
  h1: ({ node, ...props }) => <p className={styles.heading} {...props} />,
  h2: ({ node, ...props }) => <p className={styles.heading} {...props} />,
  h3: ({ node, ...props }) => <p className={styles.heading} {...props} />,
  h4: ({ node, ...props }) => <p className={styles.heading} {...props} />,
};

const linkAddress = (href, children) => (href && String(children) !== href ? ` (${href})` : "");

/** In the dashboard, a page opens without a reload, so the chat stays open next to it. */
const STAFF_COMPONENTS = {
  ...COMPONENTS,
  a: ({ node, href, children }) => {
    const link = answerLink(href, "dashboard");
    // Not a dashboard page: show the address itself, so a label can't hide where it goes.
    return link ? <Link href={link.href} prefetch={false}>{children}</Link> : <span>{children}{linkAddress(href, children)}</span>;
  },
};

/** An answer's text. While it streams, rendering yields to typing and scrolling (useDeferredValue). */
function AnswerText({ text, staff }) {
  const deferred = useDeferredValue(String(text || ""));
  return <Markdown remarkPlugins={PLUGINS} components={staff ? STAFF_COMPONENTS : COMPONENTS} skipHtml>{deferred}</Markdown>;
}

export default memo(AnswerText);
