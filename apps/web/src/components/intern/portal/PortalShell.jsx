"use client";
import { useInternHistory } from "@/components/intern/useInternHistory";
import LoadingIndicator from "@olentra/ui/LoadingIndicator";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import * as Popover from "@radix-ui/react-popover";
import CompanyBrand from "@/components/intern/CompanyBrand";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowRight,
  Award,
  BadgeCheck,
  Bell,
  BookOpen,
  BriefcaseBusiness,
  CalendarCheck,
  Check,
  ChevronDown,
  ClipboardCheck,
  FileClock,
  Gauge,
  House,
  LogOut,
  Eye,
  Menu,
  MessageSquare,
  Rocket,
  Send,
  UserRound,
  Users,
  UsersRound,
  X,
  ScrollText,
  ArrowUpRight,
} from "lucide-react";
import { POLICY_VERSION, POLICY_VERSIONS, policyPath } from "@/lib/intern/policy-manifest.mjs";
import { INTERNSHIP_POLICIES, showPolicyLinks } from "@/lib/intern/policy-routes.mjs";
import { useInternship } from "@/components/intern/InternshipProvider";
import { useInternQuery } from "@/components/intern/useInternQuery";
import {
  Button,
  EmptyState,
  ErrorMessage,
  Modal,
  useAction,
  formatDate,
} from "./PortalUI";
// The workspace size/motion tokens (--ws-*) the portal styles use, shared with the staff dashboard.
import "@olentra/ui/theme/workspace-foundation.css";
import styles from "./portal.module.css";
import handbookStyles from "./handbook.module.css";
import { HandbookBanner, useHandbookStatus } from "./HandbookStatus";
// The header profile menu shares the admin dashboard's styles so both workspaces match.
import dashboardStyles from "../dashboard/dashboard.module.css";
import { useSiteFeatures } from "@olentra/site-features/react";
import Celebration from "@/components/intern/Celebration";
import useMilestoneCelebrations from "./useMilestoneCelebrations";
import usePortalPresence from "./usePortalPresence";
import ActivityNotice, { useActivityNotice } from "./ActivityNotice";
import { StandingBanner, useWorkStandards } from "./WorkStandards";

/** Copy and destination for each full-page milestone celebration. */
function milestoneContent(item, firstName) {
  const name = firstName ? `, ${firstName}` : "";
  switch (item?.kind) {
    case "welcome":
      return { icon: Rocket, title: `Welcome to the Olentra Internship Program${name}! 🎉`, message: "Congratulations on your selection! Accept your digital agreement and complete your profile to unlock your project workspace.", actionLabel: "Start onboarding", href: "/intern/portal/onboarding" };
    case "offer-received":
      return { title: `You’ve been selected${name}! 🎉`, message: "Congratulations — Olentra has sent you an internship offer. Review the details and accept it to begin onboarding.", actionLabel: "Review my offer", href: "/intern/portal/application" };
    case "onboarding-approved":
      return { icon: BadgeCheck, title: `You’re officially an Olentra intern${name}!`, message: "Your onboarding is approved. Your projects and tasks are ready — let’s build something great.", actionLabel: "See my projects", href: "/intern/portal/projects" };
    case "certificate":
      return { icon: Award, title: `You did it${name}!`, message: `Your internship${item.program ? ` in ${item.program}` : ""} is complete and your certificate has been issued. We’re proud of everything you built.`, actionLabel: "View my certificate", href: "/intern/portal/certificates" };
    default:
      return null;
  }
}
import { InternThemeToggle } from "../InternTheme";
import WorkspaceLoading from "@/components/intern/WorkspaceLoading";
import useWorkspaceNavigation from "@/components/intern/useWorkspaceNavigation";

const navigation = [
  { href: "/intern/portal", label: "Dashboard", icon: House },
  { href: "/intern/portal/handbook", label: "Handbook", icon: BookOpen, handbook: true },
  {
    href: "/intern/portal/application",
    label: "My Application",
    icon: ClipboardCheck,
  },
  { href: "/intern/portal/onboarding", label: "Onboarding", icon: UserRound },
  {
    href: "/intern/portal/projects",
    label: "My Projects",
    icon: BriefcaseBusiness,
  },
  { href: "/intern/portal/performance", label: "Performance", icon: Gauge, performance: true },
  { href: "/intern/portal/team", label: "My Team", icon: UsersRound },
  { href: "/intern/portal/attendance", label: "Attendance", icon: CalendarCheck, attendance: true },
  { href: "/intern/portal/submissions", label: "Submissions", icon: FileClock },
  { href: "/intern/portal/certificates", label: "Certificates & Documents", icon: Award },
  { href: "/intern/portal/profile", label: "My Profile", icon: UserRound },
];

// The edition in the person's offer is the one that binds them. Its versioned Program Terms
// page links to the other four documents of the same edition. Otherwise show the current set.
function internPolicyHref(offer) {
  const version = offer?.policy?.version;
  return POLICY_VERSIONS.includes(version) && version !== POLICY_VERSION ? policyPath("program", version) : INTERNSHIP_POLICIES;
}

export default function PortalShell({ children }) {
  const {
    ready,
    sessionReady,
    workspaceState,
    retryWorkspace,
    account,
    my,
    data,
    commands,
    signOut,
    notify,
    toast,
    dismissToast,
    switchApplication,
    viewAs,
    exitViewAs,
  } = useInternship();
  // A person who applied for several roles works on one application at a time.
  const myApplications = my?.applications || [];
  const activeApplication = myApplications.find((item) => item.active);
  async function openApplication(id) {
    const result = await switchApplication(id);
    if (!result.ok) { notify(result.error || "Couldn’t open that application."); return; }
    const item = myApplications.find((entry) => entry.id === id);
    notify(`Showing your ${item?.program || "other"} application.`);
    navigate("/intern/portal");
  }
  const pathname = usePathname();
  const router = useRouter();
  // The Attendance link shows once the intern is expected at a meeting (or has attendance history).
  const attendancePeek = useInternQuery("attendance.mine", { peek: true }, { enabled: account?.role === "intern" });
  const hasAttendance = Boolean(attendancePeek.data?.hasAttendance);
  // The Performance link shows once there is an internship to report on.
  const hasPerformance = ["Active", "Paused", "Completed"].includes(my?.intern?.status);
  // The Handbook link shows once one is aimed at this intern, flagged until they acknowledge it.
  const handbook = useHandbookStatus();
  const hasHandbook = handbook.handbooks.length > 0;
  // Portal presence (active/idle and page) for the staff activity view, after the intern acknowledges the notice.
  usePortalPresence();
  const activityNotice = useActivityNotice();
  // Warnings and a paused internship show across the top of every page (see WorkStandards).
  const standards = useWorkStandards();
  const { navigate, pendingPathname } = useWorkspaceNavigation(pathname);
  const visiblePathname = pendingPathname || pathname;
  const contentState = workspaceState || (!ready ? "loading" : null);
  const workspaceReady = !contentState;
  const [mobile, setMobile] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [compose, setCompose] = useState(false);
  const menuRef = useRef(null);
  const sidebarRef = useRef(null);
  const closeNavRef = useRef(null);
  const action = useAction();
  const noticesHistory = useInternHistory("notifications", { enabled: dialog === "notifications", revision: my.notifications });
  const messagesHistory = useInternHistory("messages", { enabled: dialog === "messages", applicationId: my.application?.id, revision: my.messages });
  const notifications = dialog === "notifications" ? noticesHistory.items : my.notifications || [];
  const messages = [...(dialog === "messages" ? messagesHistory.items : my.messages || [])].sort((a, b) =>
    String(a.createdOn || "").localeCompare(String(b.createdOn || "")),
  );
  const unread = notifications.filter(
    (item) => item.unread !== false && !item.read && !item.readOn,
  );
  const current = navigation.find(
    (item) =>
      item.href === visiblePathname ||
      (item.href !== "/intern/portal" && visiblePathname.startsWith(`${item.href}/`)),
  );
  const { features, ready: featuresReady } = useSiteFeatures();
  // Not while an admin views this portal: celebrations would be marked as seen in the admin's browser.
  const milestone = useMilestoneCelebrations({ account, my, ready: workspaceReady && !viewAs, notify });
  const milestoneView = milestoneContent(milestone.current, account?.name?.split(/\s+/)[0]);
  const initials =
    account?.name
      ?.split(" ")
      .slice(0, 2)
      .map((word) => word[0])
      .join("") || "IN";

  useEffect(() => {
    if (!mobile) return;
    const media = window.matchMedia("(max-width: 680px)");
    if (!media.matches) {
      setMobile(false);
      return;
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeNavRef.current?.focus();
    function closeOnResize(event) {
      if (!event.matches) setMobile(false);
    }
    function keyboard(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        setMobile(false);
        return;
      }
      if (event.key !== "Tab") return;
      const elements = [
        ...(sidebarRef.current?.querySelectorAll(
          "a[href],button:not([disabled]),[tabindex]:not([tabindex='-1'])",
        ) || []),
      ].filter(
        (element) =>
          element.getClientRects().length &&
          window.getComputedStyle(element).visibility !== "hidden",
      );
      const first = elements[0];
      const last = elements.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
    document.addEventListener("keydown", keyboard);
    media.addEventListener("change", closeOnResize);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", keyboard);
      media.removeEventListener("change", closeOnResize);
      menuRef.current?.focus();
    };
  }, [mobile]);

  async function logout() {
    await signOut();
    router.push("/intern/login?role=intern&notice=signed-out");
  }
  async function sendMessage(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await action.run(
      () =>
        commands.sendMessage(my.application.id, {
          subject: String(form.get("subject") || "").trim(),
          body: String(form.get("body") || "").trim(),
        }),
      () => {
        setCompose(false);
        notify("Your message was sent to the Olentra team.");
      },
    );
  }
  async function readNotifications() {
    await action.run(
      () => commands.markNotificationsRead(unread.slice(0, 100).map((item) => item.id)),
      () => notify("Notifications marked as read."),
    );
  }

  return (
    <div
      className={styles.portal}
      data-portal-ready={ready && sessionReady}
      data-testid="intern-portal"
      aria-busy={Boolean(contentState || pendingPathname)}
    >
      {mobile && (
        <button
          className={styles.backdrop}
          aria-label="Close navigation"
          onClick={() => setMobile(false)}
        />
      )}
      <aside
        id="intern-portal-sidebar"
        ref={sidebarRef}
        role={mobile ? "dialog" : undefined}
        aria-modal={mobile || undefined}
        className={`${styles.sidebar} ${mobile ? styles.sidebarOpen : ""}`}
        aria-label="Intern workspace navigation"
      >
        <Link
          href="/intern/portal"
          aria-label="Olentra Technologies"
          className={styles.brand}
          onClick={() => setMobile(false)}
        >
          <CompanyBrand variant="sidebar" />
        </Link>
        <button
          ref={closeNavRef}
          className={styles.closeNav}
          aria-label="Close navigation"
          onClick={() => setMobile(false)}
        >
          <X size={20} />
        </button>
        <p className={styles.workspaceLabel}>YOUR INTERNSHIP</p>
        <nav>
          {navigation.filter((item) => (!item.handbook || hasHandbook) && (!item.attendance || hasAttendance) && (!item.performance || hasPerformance)).map(({ href, label, icon: Icon, handbook: isHandbook }) => (
            <Link
              key={href}
              href={href}
              prefetch={true}
              className={`${styles.navItem} ${current?.href === href ? styles.navActive : ""}`}
              aria-current={current?.href === href ? "page" : undefined}
              onNavigate={event => {
                event.preventDefault();
                setMobile(false);
                navigate(href);
              }}
            >
              <Icon size={21} strokeWidth={1.7} />
              <span>{label}</span>
              {isHandbook && handbook.pending > 0 && <span className={handbookStyles.navBadge}>Read first</span>}
            </Link>
          ))}
        </nav>
        {showPolicyLinks && (
          <a
            className={`${styles.navItem} ${styles.policyNavItem}`}
            href={internPolicyHref(my?.offer)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ScrollText size={21} strokeWidth={1.7} aria-hidden="true" />
            <span>Internship policies</span>
            <ArrowUpRight size={14} aria-hidden="true" className={styles.policyNavExternal} />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
        <small className={styles.sidebarFooter}>
          {data.organization?.legalName || "Olentra Technologies Pvt. Ltd."}
          <br />
          Intern workspace
        </small>
      </aside>
      <main className={styles.main}>
        {viewAs && (
          <div className={styles.viewAsBanner} role="status">
            <Eye size={17} aria-hidden="true" />
            <span>
              Viewing <strong>{viewAs.name || "this candidate"}</strong>’s portal · <strong>View only</strong>
              <small>This is exactly what they see. Nothing you click here changes anything.</small>
            </span>
            <button type="button" onClick={exitViewAs}>Exit</button>
          </div>
        )}
        <header className={styles.topbar}>
          <button
            ref={menuRef}
            className={styles.menuButton}
            aria-label="Open navigation"
            aria-controls="intern-portal-sidebar"
            aria-expanded={mobile}
            onClick={() => setMobile(true)}
          >
            <Menu size={23} />
          </button>
          <div className={styles.breadcrumb}>
            <span>My workspace</span>
            <ArrowRight size={12} />
            <strong>{current?.label || "Dashboard"}</strong>
          </div>
          <div className={styles.topbarActions}>
            <InternThemeToggle />
            <button
              className={styles.roundButton}
              aria-label="Open messages"
              disabled={!workspaceReady}
              onClick={() => {
                action.setError("");
                setDialog("messages");
              }}
            >
              <MessageSquare size={21} />
            </button>
            <button
              className={styles.roundButton}
              aria-label={`Notifications, ${unread.length} unread`}
              disabled={!workspaceReady}
              onClick={() => {
                action.setError("");
                setDialog("notifications");
              }}
            >
              <Bell size={22} />
              {unread.length > 0 && <span>{unread.length}</span>}
            </button>
            <span className={dashboardStyles.topbarDivider} />
            <Popover.Root>
              <Popover.Trigger asChild>
                <button className={dashboardStyles.profileButton}>
                  <span className={dashboardStyles.profileAvatar}>{initials}</span>
                  <span className={dashboardStyles.profileText}>
                    <strong>{account?.name}</strong>
                    <span>{activeApplication?.program || "Intern"}</span>
                  </span>
                  <ChevronDown size={16} />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  className={`${dashboardStyles.popover} ${dashboardStyles.profilePopover}`}
                  align="end"
                  sideOffset={12}
                >
                  <p>
                    {viewAs ? "Viewing as" : "Signed in as"}
                    <br />
                    <strong>{account?.email}</strong>
                  </p>
                  {myApplications.length > 1 && (
                    <div className={styles.applicationSwitch} role="group" aria-label="Your applications">
                      <small>Your applications</small>
                      {myApplications.map((item) => (
                        <Popover.Close asChild key={item.id}>
                          <button type="button" aria-current={item.active ? "true" : undefined} disabled={item.active || Boolean(viewAs)} onClick={() => void openApplication(item.id)}>
                            <span><strong>{item.program}</strong><em>{item.status}</em></span>
                            {item.active && <Check size={15} aria-label="Showing now" />}
                          </button>
                        </Popover.Close>
                      ))}
                    </div>
                  )}
                  <Popover.Close asChild>
                    <Link href="/intern/portal/profile" onNavigate={(event) => { event.preventDefault(); navigate("/intern/portal/profile"); }}>
                      <UserRound size={16} /> My profile
                    </Link>
                  </Popover.Close>
                  {featuresReady && features.internships && <Link href="/careers/intern">
                    <ArrowRight size={16} /> Internship website
                  </Link>}
                  {viewAs ? (
                    <button onClick={exitViewAs}>
                      <LogOut size={16} /> Exit view only
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={async () => {
                          await signOut();
                          router.replace("/intern/login?role=intern&switch=1");
                        }}
                      >
                        <Users size={16} /> Switch account
                      </button>
                      <button onClick={logout}>
                        <LogOut size={16} /> Sign out
                      </button>
                    </>
                  )}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          </div>
        </header>
        <div className={styles.content}>
          {pendingPathname || contentState ? <WorkspaceLoading pathname={pendingPathname || pathname} state={pendingPathname ? "loading" : contentState} onRetry={retryWorkspace} /> : (
            <>
              {/* The dashboard has its own "Start here" card; the handbook page is where it leads. */}
              <StandingBanner standards={standards} onPerformance={pathname === "/intern/portal/performance"} />
              {!["/intern/portal", "/intern/portal/handbook"].includes(visiblePathname) && <HandbookBanner status={handbook} onOpen={navigate} />}
              {children}
            </>
          )}
        </div>
      </main>
      {/* The candidate's own consent notice: only they can answer it, so it isn't shown while viewing. */}
      {!viewAs && <ActivityNotice notice={activityNotice} />}
      <Celebration
        open={Boolean(milestoneView) && !activityNotice.pending && !viewAs}
        replayKey={milestone.current?.key}
        icon={milestoneView?.icon}
        title={milestoneView?.title}
        message={milestoneView?.message}
        actionLabel={milestoneView?.actionLabel}
        onAction={() => {
          const href = milestoneView?.href;
          milestone.dismiss();
          if (href && href !== visiblePathname) navigate(href);
        }}
        secondaryLabel="Maybe later"
        onClose={milestone.dismiss}
      />
      {toast && (
        <div key={toast} className={styles.toast} role="status">
          <span>
            <Check size={17} />
          </span>
          {toast}
          <button onClick={dismissToast} aria-label="Dismiss notification">
            <X size={15} />
          </button>
        </div>
      )}
      <Modal
        open={workspaceReady && dialog === "notifications"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title="Your notifications"
        description="Updates about your application and internship."
      >
        <ErrorMessage>{action.error}</ErrorMessage>
        {notifications.length ? (
          <>
            <div className={styles.modalToolbar}>
              <span>{unread.length} unread</span>
              <Button
                variant="secondary"
                busy={action.busy}
                disabled={!unread.length || action.busy}
                onClick={readNotifications}
              >
                Mark loaded as read
              </Button>
            </div>
            <ol className={styles.notificationList}>
              {notifications.map((item) => (
                <li
                  key={item.id}
                  data-unread={unread.some((entry) => entry.id === item.id)}
                >
                  <span className={styles.notificationDot} />
                  <div>
                    <strong>{item.title}</strong>
                    <p>{item.body || item.message || item.detail}</p>
                    <small>
                      {formatDate(item.createdOn || item.occurredOn)}
                    </small>
                  </div>
                </li>
              ))}
            </ol>
          </>
        ) : !noticesHistory.loading && !noticesHistory.error ? (
          <EmptyState
            icon={Bell}
            title="You’re all caught up"
            description="Your next internship updates will appear here."
          />
        ) : null}
        {noticesHistory.loading && <LoadingIndicator label="Loading notifications…" compact={notifications.length > 0} />}
        {noticesHistory.error && <p role="alert">{noticesHistory.error}</p>}
        {noticesHistory.hasMore && <Button variant="secondary" onClick={noticesHistory.loadMore} disabled={noticesHistory.loading}>Load older notifications</Button>}
      </Modal>
      <Modal
        open={workspaceReady && dialog === "messages"}
        onOpenChange={(open) => {
          if (!open) {
            setDialog(null);
            setCompose(false);
          }
        }}
        title="Messages"
        description="A direct line to your Olentra internship team."
      >
        <ErrorMessage>{action.error}</ErrorMessage>
        <div className={styles.modalToolbar}>
          <span>{messages.length} messages</span>
          {my.application && (
            <Button onClick={() => setCompose((value) => !value)}>
              <Send size={14} />
              {compose ? "Close draft" : "New message"}
            </Button>
          )}
        </div>
        {compose && (
          <form className={styles.messageForm} onSubmit={sendMessage}>
            <label className={styles.field}>
              Subject
              <input
                name="subject"
                required
                maxLength={140}
                placeholder="What would you like help with?"
              />
            </label>
            <label className={styles.field}>
              Message
              <textarea
                name="body"
                required
                rows={4}
                maxLength={3000}
                placeholder="Write your message to the team…"
              />
            </label>
            <Button type="submit" busy={action.busy} disabled={action.busy}>
              Send message <ArrowRight size={14} />
            </Button>
          </form>
        )}
        {messagesHistory.error && <p role="alert">{messagesHistory.error}</p>}
        {messagesHistory.loading && <LoadingIndicator label="Loading messages…" compact={messages.length > 0} />}
        {messagesHistory.hasMore && <Button variant="secondary" onClick={messagesHistory.loadMore} disabled={messagesHistory.loading}>Load older messages</Button>}
        {messages.length ? (
          <ol className={styles.messages}>
            {messages.map((message) => (
              <li key={message.id} data-own={message.senderRole === "intern"}>
                <div>
                  <strong>
                    {message.senderRole === "intern" ? "You" : "Olentra team"}
                  </strong>
                  <small>{formatDate(message.createdOn)}</small>
                </div>
                <h3>{message.subject}</h3>
                <p>{message.body}</p>
              </li>
            ))}
          </ol>
        ) : (
          !compose && !messagesHistory.loading && !messagesHistory.error && (
            <EmptyState
              icon={MessageSquare}
              title="Start a conversation"
              description="Need help with your offer, onboarding, or projects? Send the team a message."
            />
          )
        )}
      </Modal>
    </div>
  );
}
