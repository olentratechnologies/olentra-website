// View as candidate: an admin opens a candidate's portal, view only.
// The tab keeps which candidate it shows in sessionStorage (never localStorage), so other
// tabs, which share the admin's sign-in, are never affected. The server allows only the
// reads below (PORTAL_PREVIEW_READS in the realtime server) and only for admins.

export const VIEW_AS_KEY = "olentra_view_as_v1";
export const VIEW_AS_PARAM = "viewAs";
export const VIEW_ONLY_MESSAGE = "View only: nothing was changed.";

/** Keep in step with PORTAL_PREVIEW_READS in backend/realtime-server/src/app/command-dispatcher.ts. */
export const VIEW_AS_READS = new Set([
  "intern.snapshot", "intern.public", "worklog.mine", "warnings.mine", "handbook.mine", "checkin.list", "story.mine", "feedback.mine", "performance.mine",
  "activity.notice.get", "activity.mine", "attendance.mine", "projectRequest.mine", "offer.versions", "notification.list", "message.list",
]);

const ID = /^[A-Za-z0-9_-]{1,120}$/;
const valid = value => typeof value === "string" && ID.test(value) ? value : null;

/** The candidate this tab views: from ?viewAs= (which it then remembers), else what it remembered. */
export function readViewAs(storage, search = "") {
  let fromUrl = null;
  try { fromUrl = valid(new URLSearchParams(search).get(VIEW_AS_PARAM)); } catch { /* bad query */ }
  try {
    if (fromUrl) { storage?.setItem(VIEW_AS_KEY, fromUrl); return fromUrl; }
    return valid(storage?.getItem(VIEW_AS_KEY));
  } catch { return fromUrl; }
}

export function clearViewAs(storage) {
  try { storage?.removeItem(VIEW_AS_KEY); } catch { /* storage unavailable */ }
}

/** The address that opens a candidate's portal in view-only mode. */
export const viewAsHref = applicationId => `/intern/portal?${VIEW_AS_PARAM}=${encodeURIComponent(applicationId)}`;

/**
 * How one portal request goes out while viewing: a read on the list becomes preview.read for
 * this candidate; anything else (every write, and reads the server would refuse) never leaves the tab.
 */
export function viewAsRequest(applicationId, method, params = {}, write = false, { opened = false } = {}) {
  if (write || !VIEW_AS_READS.has(method)) return null;
  return { method: "preview.read", params: { applicationId, method, params, ...(opened ? { opened: true } : {}) } };
}

export const viewOnlyFailure = () => ({ ok: false, error: VIEW_ONLY_MESSAGE, code: "VIEW_ONLY" });
