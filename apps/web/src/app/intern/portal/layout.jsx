import { RoleGuard } from "@/components/intern/InternshipProvider";
import PortalShell from "@/components/intern/portal/PortalShell";
import AssistantPanel from "@/components/intern/portal/assistant/AssistantPanel";
import { InternThemeProvider } from "@/components/intern/InternTheme";

export const metadata = {
  title: {
    default: "My Internship",
    template: "%s | Olentra Technologies Internships",
  },
  robots: { index: false, follow: false },
};

export default function InternPortalLayout({ children }) {
  return (
    <>
      <InternThemeProvider>
        <RoleGuard role="intern">
          <PortalShell>{children}</PortalShell>
        </RoleGuard>
        {/* The guard replaces the workspace during reconnects. Keep the session-scoped
            assistant mounted so an interruption doesn't discard a draft or live turn. */}
        <AssistantPanel />
      </InternThemeProvider>
    </>
  );
}
