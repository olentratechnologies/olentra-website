"use client";

import { useLayoutEffect } from "react";
import "./command-skin.css";

export const STAFF_UI_ATTRIBUTE = "data-staff-ui";

/**
 * Turns on the staff dashboard's Command look. The attribute lives on <html>, like the theme, so
 * dialogs, drawers, menus and toasts (rendered outside the shell) get it too. It is removed when
 * the staff dashboard unmounts, so the candidate portal and the sign-in pages never inherit it.
 */
export default function CommandSkin() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute(STAFF_UI_ATTRIBUTE, "command");
    return () => root.removeAttribute(STAFF_UI_ATTRIBUTE);
  }, []);
  return null;
}
