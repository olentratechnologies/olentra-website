import { RoleGuard } from "@/components/intern/InternshipProvider";
import DashboardShell from "@/components/intern/dashboard/DashboardShell";
import { InternThemeProvider } from "@/components/intern/InternTheme";
import CommandSkin from "@/components/intern/dashboard/command/CommandSkin";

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
        <CommandSkin />
        <RoleGuard role="company">
          <DashboardShell>{children}</DashboardShell>
        </RoleGuard>
      </InternThemeProvider>
    </>
  );
}
