import { Sidebar } from "@/components/layout/sidebar"
import { ResponsiveShell } from "@/components/layout/responsive-shell"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getAgencyLogoUrl } from "@/lib/agency-logo"
import { OPEN_BUG_REPORT_STATUSES } from "@/lib/bug-reports/shared"
import type { SupabaseClient } from "@supabase/supabase-js"
import { loadBerufsbilder } from "@/lib/berufsbilder-server"
import { BerufsbildProvider } from "@/components/berufsbild-context"
import { NavigationTracker } from "@/components/navigation-tracker"
import { memberOfTeam } from "@/lib/teams"
import { Suspense } from "react"
import { MetaAlarmBanner } from "@/components/meta-alarm-banner"
import { getRequestProfile, getRequestUser } from "@/lib/request-auth"

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createSupabaseServerClient()

  // Paket 133: alles in EINER Runde. Vorher drei Runden nacheinander (Zähler + getUser,
  // dann Aufgaben + Profil, dann für Admins die Fehlermeldungen), weil die user.id erst
  // nach der Netzwerkanfrage getUser() bekannt war. getRequestUser() prüft das Token
  // jetzt lokal (ohne Netzwerk) und ist pro Seitenaufruf gemerkt - die Seite selbst
  // fragt nicht noch einmal. Der Fehlermeldungs-Zähler hängt am Profil und läuft
  // trotzdem parallel zu den übrigen Abfragen.
  const user = await getRequestUser()
  const profilePromise = getRequestProfile()
  const [
    { count: candidatesCount },
    { count: clientsCount },
    logoUrl,
    berufsbilder,
    { count: matchingCount },
    { count: ownOpenTasks },
    { data: openTeamTasks },
    profile,
    openBugReportsCount,
  ] = await Promise.all([
    supabase.from("candidates").select("id", { count: "exact", head: true }).eq("is_demo", false).eq("campaign_only", false).not("tags", "cs", "{Musterdatensatz}"),
    supabase.from("clients").select("id", { count: "exact", head: true }),
    getAgencyLogoUrl(),
    loadBerufsbilder(),
    // Offene Matching-Vorschläge (Paket 96), stündlich abgeglichen. Über candidates!inner,
    // damit nur Kandidaten zählen, die man auch sehen darf (Active Sourcing, Paket 89).
    supabase.from("matching_suggestions").select("candidate_id, candidates!inner(id)", { count: "exact", head: true }).is("dismissed_at", null),
    // Offene Team-Aufgaben (Paket 44) werden in derselben Runde geladen und erst hier dem
    // eigenen Team zugerechnet.
    user
      ? supabase.from("tasks").select("id", { count: "exact", head: true }).eq("assigned_to", user.id).eq("status", "offen")
      : Promise.resolve({ count: 0 }),
    user
      ? supabase.from("tasks").select("assigned_team").eq("status", "offen").not("assigned_team", "is", null)
      : Promise.resolve({ data: [] as { assigned_team: string | null }[] }),
    profilePromise,
    // Offene Fehlermeldungen nur für Admins zählen - bug_reports ist ohne RLS-Policy für
    // Logins (siehe 20261002000001_bug_reports.sql), daher per Admin-Client, aber streng
    // auf die eigene Agentur gefiltert. Fehlt die Tabelle noch, bleibt der Zähler 0.
    profilePromise.then(async (p) => {
      if (p?.role !== "agency_admin" || !p.agency_id) return 0
      const db = createSupabaseAdminClient() as unknown as SupabaseClient
      const { count } = await db
        .from("bug_reports")
        .select("id", { count: "exact", head: true })
        .eq("agency_id", p.agency_id)
        .in("status", OPEN_BUG_REPORT_STATUSES)
      return count ?? 0
    }),
  ])
  const myOpenTasksCount = (ownOpenTasks ?? 0) + (openTeamTasks ?? []).filter((t) => memberOfTeam(profile?.team, t.assigned_team)).length
  const isAdmin = profile?.role === "agency_admin"

  return (
    <ResponsiveShell
      title="Kandidatenwerk"
      sidebar={
        <Sidebar
          candidatesCount={candidatesCount ?? 0}
          clientsCount={clientsCount ?? 0}
          myOpenTasksCount={myOpenTasksCount}
          matchingCount={matchingCount ?? 0}
          userName={profile?.full_name || profile?.email || "Unbekannt"}
          isAdmin={isAdmin}
          openBugReportsCount={openBugReportsCount}
          logoUrl={logoUrl}
        />
      }
    >
      <BerufsbildProvider options={berufsbilder}>
        {/* Eigener Zurück-Verlauf (Paket 53). */}
        <Suspense fallback={null}>
          <NavigationTracker />
        </Suspense>
        {/* Kampagnen-Alarm (Paket 108) - eigener Suspense, damit die Seite nicht darauf wartet. */}
        <Suspense fallback={null}>
          <MetaAlarmBanner />
        </Suspense>
        {children}
      </BerufsbildProvider>
    </ResponsiveShell>
  )
}
