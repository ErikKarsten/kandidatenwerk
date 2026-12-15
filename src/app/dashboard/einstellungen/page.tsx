import { redirect } from "next/navigation"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import {
  getTeamMembers,
  getLeadNotificationRecipientIds,
  getMatchingMailRecipientIds,
  getCustomFieldDefinitions,
  getPendingCustomFieldReviewQueue,
} from "./actions"
import { EinstellungenDetail } from "./einstellungen-detail"
import { getAutomationTemplates } from "./automation-template-actions"
import { getFieldTemplates, getLeadForms } from "./field-actions"
import { getLeadCampaignsOverview } from "@/lib/meta-campaigns-queries"
import type { SupabaseClient } from "@supabase/supabase-js"
import { loadProfileFieldConfig } from "@/lib/profile-field-config"
import { getAgencySettings } from "./agency-settings-actions"
import { getRequestProfile, getRequestUser } from "@/lib/request-auth"

export default async function EinstellungenPage() {
  const supabase = await createSupabaseServerClient()

  // Paket 133: Login und Profil lokal bzw. einmal pro Seitenaufruf (request-auth.ts),
  // danach alles in EINER Runde. Vorher liefen hier ~13 Abfragen nacheinander.
  const [user, ownProfile] = await Promise.all([getRequestUser(), getRequestProfile()])
  if (!user) redirect("/login")

  // Portal-Nutzer (role "client") haben laut Spezifikation keinen Zugriff auf
  // interne Bereiche - middleware.ts sichert /dashboard/* bereits ab, das hier ist
  // nur das zweite Sicherheitsnetz, gleiches Prinzip wie an anderen Stellen.
  if (!ownProfile || ownProfile.role === "client") redirect("/portal")

  const agencyId = ownProfile.agency_id
  const [
    { data: agency },
    team,
    automationTemplates,
    profileFieldConfig,
    agencySettings,
    leadNotificationRecipientIds,
    matchingRecipientIds,
    customFieldDefinitions,
    customFieldReviewQueue,
    metaCampaigns,
    [fieldTemplates, leadForms],
    { data: lastLeadsRun },
  ] = await Promise.all([
    agencyId ? supabase.from("agencies").select("id, name").eq("id", agencyId).single() : Promise.resolve({ data: null }),
    agencyId ? getTeamMembers(agencyId) : Promise.resolve([]),
    agencyId ? getAutomationTemplates() : Promise.resolve({ templates: [], sets: [] }),
    loadProfileFieldConfig(supabase),
    getAgencySettings(),
    agencyId ? getLeadNotificationRecipientIds(agencyId) : Promise.resolve([]),
    agencyId ? getMatchingMailRecipientIds(agencyId) : Promise.resolve([]),
    agencyId ? getCustomFieldDefinitions() : Promise.resolve([]),
    agencyId ? getPendingCustomFieldReviewQueue() : Promise.resolve([]),
    agencyId ? getLeadCampaignsOverview(supabase as unknown as SupabaseClient) : Promise.resolve([]),
    agencyId ? Promise.all([getFieldTemplates(), getLeadForms()]) : Promise.resolve([[], []] as [Awaited<ReturnType<typeof getFieldTemplates>>, Awaited<ReturnType<typeof getLeadForms>>]),
    // Hinweise des letzten Meta-Lead-Abgleichs (z.B. Seite nicht freigegeben, T-65).
    (supabase as unknown as SupabaseClient)
      .from("cron_job_runs")
      .select("summary")
      .eq("job", "meta-leads-sync")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])
  const leadSyncWarnings = ((lastLeadsRun?.summary as { warnings?: { campaignId: string; campaignTitle: string; message: string }[] } | null)?.warnings ?? [])

  return (
    <EinstellungenDetail
      ownProfile={{
        id: ownProfile.id,
        full_name: ownProfile.full_name,
        email: user.email ?? null,
        role: ownProfile.role as "agency_admin" | "agency_member",
      }}
      agencyName={agency?.name ?? ""}
      team={team}
      agencyId={ownProfile.agency_id}
      automationTemplates={automationTemplates}
      profileFieldConfig={profileFieldConfig}
      agencySettings={agencySettings}
      leadNotificationRecipientIds={leadNotificationRecipientIds}
      matchingRecipientIds={matchingRecipientIds}
      customFieldDefinitions={customFieldDefinitions}
      customFieldReviewQueue={customFieldReviewQueue}
      metaCampaigns={metaCampaigns}
      fieldTemplates={fieldTemplates}
      leadForms={leadForms}
      leadSyncWarnings={leadSyncWarnings}
    />
  )
}
