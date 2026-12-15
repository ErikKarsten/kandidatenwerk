import { redirect } from "next/navigation"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { PortalSidebar } from "./portal-sidebar"
import { ResponsiveShell } from "@/components/layout/responsive-shell"
import { getAgencyLogoUrl } from "@/lib/agency-logo"
import { getRequestProfile, getRequestUser } from "@/lib/request-auth"

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createSupabaseServerClient()

  // Paket 133: Login lokal geprüft, Profil einmal pro Seitenaufruf (request-auth.ts).
  const [user, profile] = await Promise.all([getRequestUser(), getRequestProfile()])

  // middleware.ts sichert das schon ab (Redirect bei fehlendem Login), das hier ist
  // nur das zweite Sicherheitsnetz, falls das Layout doch mal ohne Middleware
  // gerendert wird - gleiches Prinzip wie an anderen Stellen im Dashboard.
  if (!user) redirect("/login")

  if (!profile?.client_id) redirect("/login")

  const [{ data: client }, agencyLogoUrl] = await Promise.all([
    supabase.from("clients").select("name, logo_url").eq("id", profile.client_id).single(),
    getAgencyLogoUrl(),
  ])

  return (
    <ResponsiveShell
      title={client?.name ?? "Kunden-Portal"}
      sidebar={<PortalSidebar clientName={client?.name ?? "Kunden-Portal"} logoUrl={client?.logo_url ?? agencyLogoUrl} />}
    >
      {children}
    </ResponsiveShell>
  )
}
