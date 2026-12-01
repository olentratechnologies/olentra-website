import RoleEditor from "@/components/intern/dashboard/RoleEditor";

export const metadata = { title: "Role editor" };

export default async function Page({ params }) {
  const { roleId } = await params;
  return <RoleEditor key={roleId} roleId={roleId} />;
}
