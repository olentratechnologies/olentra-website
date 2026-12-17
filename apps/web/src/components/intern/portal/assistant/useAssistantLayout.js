"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isNearBottom } from "@/lib/intern/assistant-ui.mjs";

const NARROW = "(max-width: 680px)";

export function useAssistantViewport(panel) {
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  // On phones the virtual keyboard may cover part of 100dvh.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!mobile || !viewport || !panel) return;
    const size = () => {
      if (viewport.scale !== 1) return;
      panel.style.setProperty("--as-height", viewport.height + "px");
      panel.style.setProperty("--as-top", viewport.offsetTop + "px");
    };
    size();
    viewport.addEventListener("resize", size);
    viewport.addEventListener("scroll", size);
    return () => {
      viewport.removeEventListener("resize", size);
      viewport.removeEventListener("scroll", size);
      panel.style.removeProperty("--as-height");
      panel.style.removeProperty("--as-top");
    };
  }, [mobile, panel]);
  return mobile;
}

/** Follow new messages only while reading the end. Markdown and the keyboard resize after render. */
export function useAssistantScroll({ active, welcome, conversationId, messages, actions, mobile }) {
  const listRef = useRef(null);
  const contentRef = useRef(null);
  const followRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!active || !list) return;
    followRef.current = true;
    list.scrollTop = welcome ? 0 : list.scrollHeight;
    setShowJump(false);
    if (welcome || !window.ResizeObserver) return;
    const observer = new ResizeObserver(() => {
      if (followRef.current) list.scrollTop = list.scrollHeight;
    });
    observer.observe(list);
    observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [active, welcome, conversationId, mobile]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!active || !list || welcome) return;
    if (followRef.current) list.scrollTop = list.scrollHeight;
    setShowJump(!followRef.current);
  }, [active, welcome, messages, actions]);

  const onScroll = () => {
    if (!listRef.current || welcome) return;
    followRef.current = isNearBottom(listRef.current);
    if (followRef.current) setShowJump(false);
  };
  const jump = () => {
    const list = listRef.current;
    if (!list) return;
    followRef.current = true;
    list.scrollTo({ top: list.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    setShowJump(false);
  };
  return { listRef, contentRef, followRef, onScroll, jump, showJump };
}
