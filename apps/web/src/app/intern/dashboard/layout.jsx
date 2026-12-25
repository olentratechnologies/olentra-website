import { RoleGuard } from "@/components/intern/InternshipProvider";
import DashboardShell from "@/components/intern/dashboard/DashboardShell";
import AssistantPanel from "@/components/intern/portal/assistant/AssistantPanel";
import { InternThemeProvider } from "@/components/intern/InternTheme";

export const metadata = {
  title: {
    default: "Internship Dashboard",
    template: "%s | Olentra Technologies Internships",
  },
  robots: { index: false, follow: false },
};

export default function InternshipDashboardLayout({ children }) {
  return (
    <>
      <InternThemeProvider>
        <RoleGuard role="company">
          <DashboardShell>{children}</DashboardShell>
        </RoleGuard>
        {/* Outside the guard, as in the portal: a reconnect keeps the chat (docs/staff-assistant.md). */}
        <AssistantPanel />
      </InternThemeProvider>
    </>
  );
}
