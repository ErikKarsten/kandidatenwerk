"use server"

import { redirect } from "next/navigation"
import { revalidatePath } from "next/cache"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getStaffContext, requireStaffUser } from "@/lib/auth-guards"
import { VORSTELLUNG_STATUS } from "@/lib/assignment-status"
import { vorstellungStarten } from "@/lib/vorstellung"
import { ensureCampaignAssignment } from "@/lib/client-assignment"
import {
  rankAvailableCandidates,
  type AvailableCandidate,
  type AvailableSort,
  type CandidateRow,
} from "@/lib/available-candidates"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { campaignPoints, parsePlzList } from "@/lib/campaign-locations"
import { geocodePlz } from "@/lib/geocode-plz"
import { getOrCreateLocationForPlz } from "@/lib/location-clustering"
import { matchCampaignToCandidates } from "@/lib/matching"
import { mapKanzleistelleBerufsbild } from "@/lib/sync-kanzleistelle"
import { fetchMetaPages, fetchMetaLeadForms, createMetaTestLead, ensureLeadgenSubscription, fetchFormDirectory, type MetaPage, type MetaLeadForm } from "@/lib/meta-ads-client"
import { ensureClientAssignment } from "@/lib/client-assignment"
import type { TablesUpdate } from "@/types/database"
import { ASSIGNABLE_STATUS } from "@/lib/client-assignment"
import { triggerAutomationsNow } from "@/lib/automation-trigger"
import { SAMPLE_TAG } from "@/lib/candidate-tags"
import { listOwnMetaCampaigns, type OwnMetaCampaign } from "@/lib/meta-own-campaigns"
import { syncMetaLeadForms } from "@/lib/lead-form-mapping"
import { loadAutomationSends, previewAutomationMail, resendAutomationMail, type AutomationSendLog } from "@/lib/automation-sends"


// requireStaffUser() aus src/lib/auth-guards.ts (Security-Review 08./09.09.2026) -
// schützt u.a. die Meta-Actions unten: die listen Facebook-Seiten-/Formularnamen aller
// Mandanten und dürfen nie von einem Portal-Kunden aufgerufen werden.

export async function getCampaignCandidatesForExport(campaignId: string): Promise<
  { error: string } | { candidates: Array<{ first_name: string; last_name: string; email: string | null; phone: string | null; status: string; custom_fields: Record<string, string> | null }> }
> {
  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const staffError = await requireStaffUser(supabase)
  if (staffError) return staffError
  // Gleiche Auswahl wie der Reiter "Kandidaten": bei Kanzlei-Kampagnen die
  // zugeordneten Kandidaten (Atlas T-40), sonst die Herkunft (candidates.campaign_id).
  const { data: campaign } = await supabase.from("campaigns").select("kind").eq("id", campaignId).maybeSingle()
  if (!campaign) return { error: "Kampagne nicht gefunden." }

  type ExportRow = { first_name: string; last_name: string; email: string | null; phone: string | null; status: string; custom_fields: unknown }
  let data: ExportRow[] = []
  if (campaign.kind === "kanzlei") {
    const { data: rows, error } = await supabase
      .from("client_assignments")
      .select("candidates(first_name, last_name, email, phone, status, custom_fields)")
      .eq("campaign_id", campaignId)
      .is("removed_at", null)
      .order("created_at", { ascending: true })
    if (error) return { error: error.message }
    data = (rows ?? [])
      .map((r) => (Array.isArray(r.candidates) ? r.candidates[0] : r.candidates) as ExportRow | null)
      .filter((c): c is ExportRow => c !== null)
  } else {
    const { data: rows, error } = await supabase
      .from("candidates")
      .select("first_name, last_name, email, phone, status, custom_fields")
      .eq("campaign_id", campaignId)
      .order("created_at", { ascending: true })
    if (error) return { error: error.message }
    data = rows ?? []
  }
  return {
    candidates: data.map((c) => ({
      first_name: c.first_name,
      last_name: c.last_name,
      email: c.email,
      phone: c.phone,
      status: c.status,
      custom_fields: c.custom_fields && typeof c.custom_fields === "object" && !Array.isArray(c.custom_fields)
        ? (c.custom_fields as Record<string, string>)
        : null,
    })),
  }
}

// Wohin nach Löschen/Archivieren (Paket 30, T-124): Kanzlei-Kampagne zurück zum Kunden,
// Lead-Kampagne in die Einstellungen (Lead-Anbindung). Die Kampagnenübersicht gibt es nicht mehr.
async function campaignReturnPath(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, campaignId: string): Promise<string> {
  const { data } = await supabase.from("campaigns").select("client_id").eq("id", campaignId).maybeSingle()
  return data?.client_id ? `/dashboard/clients/${data.client_id}` : "/dashboard/einstellungen"
}

// Kanzlei-Kampagnen (Paket 46): Kandidaten hängen über client_assignments.campaign_id an der
// Kampagne, nicht über candidates.campaign_id (das ist die Herkunft). Vorher blieben sie
// beim Löschen stehen - mit Zuordnung "Kanzlei allgemein". Jetzt: Beispiel-Leads werden
// immer gelöscht; echte Kandidaten je nach Wahl gelöscht oder nur von der Kanzlei gelöst.
async function clearKanzleiCampaignAssignments(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  campaignId: string,
  deleteCandidates: boolean,
  userId: string | null
): Promise<string | null> {
  const { data: campaign } = await supabase.from("campaigns").select("kind, title").eq("id", campaignId).maybeSingle()
  if (campaign?.kind !== "kanzlei") return null
  const { data: rows, error } = await supabase
    .from("client_assignments")
    .select("id, removed_at, candidates(id, is_demo)")
    .eq("campaign_id", campaignId)
  if (error) return error.message
  const candidates = (rows ?? []).map((r) => ({ assignmentId: r.id, active: !r.removed_at, ...((Array.isArray(r.candidates) ? r.candidates[0] : r.candidates) as { id: string; is_demo: boolean }) }))
  const toDelete = candidates.filter((c) => c.is_demo || deleteCandidates).map((c) => c.id)
  if (toDelete.length > 0) {
    const { error: deleteError } = await supabase.from("candidates").delete().in("id", toDelete)
    if (deleteError) return deleteError.message
  }
  const toRelease = candidates.filter((c) => !c.is_demo && !deleteCandidates && c.active)
  if (toRelease.length > 0) {
    const { error: releaseError } = await supabase
      .from("client_assignments")
      .update({ removed_at: new Date().toISOString() })
      .in("id", toRelease.map((c) => c.assignmentId))
    if (releaseError) return releaseError.message
    await supabase.from("candidate_history").insert(
      toRelease.map((c) => ({ candidate_id: c.id, type: "note", content: `Zuordnung beendet: Kampagne „${campaign.title}“ wurde gelöscht.`, created_by: userId }))
    )
  }
  return null
}

export async function deleteCampaignWithCandidatesAction(campaignId: string): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const guard = await getStaffContext(supabase)
  if ("error" in guard) return guard
  const returnPath = await campaignReturnPath(supabase, campaignId)
  const kanzleiError = await clearKanzleiCampaignAssignments(supabase, campaignId, true, guard.staff.userId)
  if (kanzleiError) return { error: kanzleiError }
  const { error: candidateErr } = await supabase.from("candidates").delete().eq("campaign_id", campaignId)
  if (candidateErr) return { error: candidateErr.message }
  const { error } = await supabase.from("campaigns").delete().eq("id", campaignId)
  if (error) return { error: error.message }
  revalidatePath(returnPath)
  redirect(returnPath)
}

export async function archiveCampaignAction(campaignId: string): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const staffError = await requireStaffUser(supabase)
  if (staffError) return staffError
  const returnPath = await campaignReturnPath(supabase, campaignId)
  const { error } = await supabase
    .from("campaigns")
    .update({ status: "Archiviert" })
    .eq("id", campaignId)
  if (error) return { error: error.message }
  revalidatePath(returnPath)
  redirect(returnPath)
}

export async function deleteCampaignAction(campaignId: string): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const guard = await getStaffContext(supabase)
  if ("error" in guard) return guard
  const returnPath = await campaignReturnPath(supabase, campaignId)
  // Kanzlei-Kampagne: Kandidaten bleiben im Pool, die Zuordnung zur Kanzlei endet.
  const kanzleiError = await clearKanzleiCampaignAssignments(supabase, campaignId, false, guard.staff.userId)
  if (kanzleiError) return { error: kanzleiError }
  // Lead-Kampagne: ON DELETE SET NULL löst die Herkunft der Kandidaten automatisch.
  const { error } = await supabase.from("campaigns").delete().eq("id", campaignId)
  if (error) return { error: error.message }
  revalidatePath(returnPath)
  redirect(returnPath)
}

export async function updateCampaignTitleAction(
  campaignId: string,
  title: string
): Promise<{ error: string } | null> {
  const trimmed = title.trim()
  if (!trimmed) return { error: "Titel darf nicht leer sein." }

  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const staffError = await requireStaffUser(supabase)
  if (staffError) return staffError
  const { error } = await supabase
    .from("campaigns")
    .update({ title: trimmed })
    .eq("id", campaignId)

  if (error) return { error: error.message }

  revalidatePath(`/dashboard/campaigns/${campaignId}`)
  revalidatePath("/dashboard/campaigns")
  return null
}

export async function updateCampaignSettingsAction(
  campaignId: string,
  formData: FormData
): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const staffError = await requireStaffUser(supabase)
  if (staffError) return staffError

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: "Nicht eingeloggt." }

  const meta_form_id = formData.get("meta_form_id") as string
  const meta_form_name = formData.get("meta_form_name") as string
  const meta_field_mapping_json = formData.get("meta_field_mapping_json") as string

  let meta_field_mapping: string[] = []
  try {
    const parsed = JSON.parse(meta_field_mapping_json || "[]")
    meta_field_mapping = Array.isArray(parsed) ? parsed : []
  } catch {
    meta_field_mapping = []
  }

  const { data: before } = await supabase
    .from("campaigns")
    .select("berufsbild, plz, radius_km, title, extra_plz, kind, meta_form_id, agency_id, client_id")
    .eq("id", campaignId)
    .single()

  // Eigene Meta-Kampagne einer Kanzlei (Paket 80): ein Formular nur an einer Kanzlei-
  // Kampagne, sonst wüsste der Import nicht, wohin die Leads gehören.
  const newFormId = formData.has("meta_form_id") ? (meta_form_id || null) : undefined
  if (before?.kind === "kanzlei" && newFormId && newFormId !== before.meta_form_id) {
    const { data: other } = await supabase
      .from("campaigns")
      .select("title")
      .eq("meta_form_id", newFormId)
      .eq("kind", "kanzlei")
      .neq("id", campaignId)
      .limit(1)
      .maybeSingle()
    if (other) return { error: `Dieses Formular ist schon mit der Kampagne „${other.title}“ verknüpft.` }
  }

  // Meta-Formular nur bei Lead-Kampagnen (Kanzlei-Kampagnen schicken stattdessen die
  // Feld-Vorlage, Paket 8).
  const update: TablesUpdate<"campaigns"> = formData.has("meta_form_id")
    ? { meta_form_id: meta_form_id || null, meta_form_name: meta_form_name || null, meta_field_mapping }
    : {}
  if (formData.has("field_template_id")) {
    update.field_template_id = (formData.get("field_template_id") as string) || null
  }
  if (formData.has("skip_lead_confirmation")) {
    update.skip_lead_confirmation = formData.get("skip_lead_confirmation") === "1"
  }

  let matchingRelevantChanged = false

  if (formData.has("berufsbild")) {
    const berufsbildInput = (formData.get("berufsbild") as string) || null
    // Automatischer Vorschlag NUR, wenn im Formular nichts gewählt wurde UND aktuell
    // noch gar kein Wert gesetzt ist - ein bereits vorhandener Wert (auch manuell
    // gesetzt) wird dadurch nie überschrieben; das bewusste Leeren eines gesetzten
    // Werts über das Dropdown bleibt davon unberührt möglich.
    update.berufsbild =
      berufsbildInput ??
      (!before?.berufsbild && before?.title ? mapKanzleistelleBerufsbild(before.title) : null)
    if (update.berufsbild !== (before?.berufsbild ?? null)) matchingRelevantChanged = true
  }
  if (formData.has("extra_plz")) {
    const mainPlz = formData.has("plz") ? (formData.get("plz") as string) || null : (before?.plz ?? null)
    update.extra_plz = parsePlzList(formData.get("extra_plz") as string, mainPlz)
    if (update.extra_plz.join() !== (before?.extra_plz ?? []).join()) matchingRelevantChanged = true
  }
  if (formData.has("plz")) {
    const plz = (formData.get("plz") as string) || ""
    const coords = plz ? geocodePlz(plz) : null
    update.plz = plz || null
    update.lat = coords?.lat ?? null
    update.lng = coords?.lng ?? null
    update.location_id = await getOrCreateLocationForPlz(supabase, plz)
    if (update.plz !== (before?.plz ?? null)) matchingRelevantChanged = true
  }
  if (formData.has("radius_km")) {
    const radiusRaw = formData.get("radius_km") as string
    update.radius_km = radiusRaw ? parseInt(radiusRaw, 10) : 25
    if (update.radius_km !== (before?.radius_km ?? 25)) matchingRelevantChanged = true
  }

  const { error } = await supabase
    .from("campaigns")
    .update(update)
    .eq("id", campaignId)

  if (error) return { error: error.message }

  // Neu verknüpftes Formular: Fragen gleich einlesen, damit schon der erste Lead richtig
  // auf die Zusatzfelder verteilt wird (sonst erst beim nächsten Abgleich), und die Seite für
  // Echtzeit-Leads anmelden (Paket 81).
  if (newFormId && newFormId !== before?.meta_form_id) {
    try {
      const form = (await fetchFormDirectory()).get(newFormId)
      const warning = form ? await ensureLeadgenSubscription(form) : null
      if (warning) console.warn(`[kampagne ${campaignId}] ${warning}`)
    } catch (subError) {
      console.error("Webhook-Anmeldung fehlgeschlagen", newFormId, subError)
    }
    try {
      let agencyId = before?.agency_id ?? null
      if (!agencyId && before?.client_id) {
        const { data: client } = await supabase.from("clients").select("agency_id").eq("id", before.client_id).maybeSingle()
        agencyId = client?.agency_id ?? null
      }
      if (agencyId) {
        const db = createSupabaseAdminClient()
        const { data: fieldRows } = await db.from("custom_field_definitions").select("key").eq("agency_id", agencyId).eq("active", true)
        await syncMetaLeadForms(db as never, agencyId, [newFormId], new Set((fieldRows ?? []).map((r) => r.key)))
      }
    } catch (formError) {
      console.error("Formularfragen konnten nicht eingelesen werden", newFormId, formError)
    }
  }

  if (matchingRelevantChanged) {
    try {
      await matchCampaignToCandidates(supabase, campaignId)
    } catch (matchError) {
      console.error("Matching fehlgeschlagen für Kampagne", campaignId, matchError)
    }
  }

  revalidatePath(`/dashboard/campaigns/${campaignId}`)
  return null
}


// Eigene Meta-Kampagnen von Kanzleien (Paket 80): laufende Kampagnen ohne "KS24" im Namen
// mit ihren Lead-Formularen - zur Auswahl unter "Einrichtung" einer Kanzlei-Kampagne.
export async function listOwnMetaCampaignsAction(): Promise<{ success: true; campaigns: OwnMetaCampaign[] } | { success: false; error: string }> {
  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return { success: false, error: staffError.error }
  try {
    return { success: true, campaigns: await listOwnMetaCampaigns(supabase as never) }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function listMetaPagesAction(): Promise<
  { success: true; pages: MetaPage[] } | { success: false; error: string }
> {
  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return { success: false, error: staffError.error }

  try {
    const pages = await fetchMetaPages()
    // access_token NIE an den Browser durchreichen (siehe Kommentar in meta-ads-client.ts) -
    // wird serverseitig in listMetaLeadFormsAction erneut per fetchMetaPages() nachgeschlagen.
    return { success: true, pages: pages.map(({ id, name }) => ({ id, name })) }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function listMetaLeadFormsAction(
  pageId: string
): Promise<{ success: true; forms: MetaLeadForm[] } | { success: false; error: string }> {
  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return { success: false, error: staffError.error }

  try {
    // leadgen_forms verlangt den Page-Access-Token DIESER Seite statt des System-User-
    // Tokens (siehe metaGraphFetch-Kommentar) - daher hier erst die Seite nachschlagen.
    const pages = await fetchMetaPages()
    const page = pages.find((p) => p.id === pageId)
    if (!page?.access_token) {
      return { success: false, error: "Kein Zugriffstoken für diese Seite gefunden." }
    }
    const forms = await fetchMetaLeadForms(pageId, page.access_token)
    return { success: true, forms }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) }
  }
}

// Fordert einen Test-Lead bei Meta an (siehe createMetaTestLead-Kommentar). Braucht nur
// die Formular-ID - die passende Seite (und deren Access-Token) wird selbst über
// fetchFormDirectory() nachgeschlagen (iteriert einmal alle Seiten/Formulare,
// wie scripts/meta-leads-sync.ts es auch tut), statt eine zuvor im Browser-State
// ausgewählte Seiten-ID vorauszusetzen (bis 14.09.2026 der Fall - Button war dadurch nach
// jedem Neuladen/Speichern erst wieder nutzbar, nachdem man das Formular über "Formular
// ändern" neu ausgewählt hatte, unnötig umständlich für ein bereits hinterlegtes
// Formular).
export async function requestMetaTestLeadAction(
  formId: string
): Promise<{ success: true; leadId: string } | { success: false; error: string }> {
  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return { success: false, error: staffError.error }

  try {
    const form = (await fetchFormDirectory()).get(formId)
    if (!form) {
      return { success: false, error: "Kein Zugriff auf das Formular: Die Facebook-Seite ist dem Meta-Systemnutzer nicht freigegeben." }
    }
    // Ohne angemeldeten Webhook käme die Bestätigung nie an (Paket 81).
    const warning = await ensureLeadgenSubscription(form)
    if (warning) return { success: false, error: warning }
    const result = await createMetaTestLead(formId, form.accessToken)
    return { success: true, leadId: result.id }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) }
  }
}

// Dupliziert eine Kampagne, optional zu einem anderen Kunden ("Kopieren zu anderem
// Kunden" ist serverseitig exakt dieselbe Action wie ein "echtes" Duplikat, nur mit
// targetClientId = aktueller Kunde). Externe Verknüpfungen (Meta-Formular,
// Kanzleistelle24-Job, Leadtable-Kampagne) werden NIE mitkopiert - diese IDs müssen pro
// echter externer Kampagne eindeutig sein, sonst würden zwei Kandidatenwerk-Kampagnen
// denselben Meta-Webhook/Job verarbeiten.
export async function duplicateCampaignAction(
  campaignId: string,
  targetClientId: string,
  includeLeads: boolean
): Promise<{ error: string } | { newCampaignId: string }> {
  const supabase = await createSupabaseServerClient()
  const guardError = await requireStaffUser(supabase)
  if (guardError) return guardError
  // Nur für den campaign_automation_runs-Dedup-Insert unten nötig (RLS dort bewusst
  // ohne Policies, siehe Kommentar am Insert weiter unten) - alles andere in dieser
  // Funktion läuft weiterhin über den normalen, RLS-gebundenen supabase-Client.
  const admin = createSupabaseAdminClient()

  const { data: original, error: fetchError } = await supabase
    .from("campaigns")
    .select("*")
    .eq("id", campaignId)
    .single()
  if (fetchError || !original) return { error: fetchError?.message ?? "Kampagne nicht gefunden." }

  const { data: newCampaign, error: insertError } = await supabase
    .from("campaigns")
    .insert({
      client_id: targetClientId,
      title: `${original.title} (Kopie)`,
      description: original.description,
      status: original.status,
      berufsbild: original.berufsbild,
      plz: original.plz,
      lat: original.lat,
      lng: original.lng,
      radius_km: original.radius_km,
      location_id: original.location_id,
      meta_campaign_id: null,
      meta_form_id: null,
      meta_field_mapping: null,
      meta_form_name: null,
      meta_webhook_last_test_at: null,
      kanzleistelle_job_id: null,
      leadtable_campaign_id: null,
    })
    .select("id")
    .single()
  if (insertError || !newCampaign) return { error: insertError?.message ?? "Kampagne konnte nicht angelegt werden." }

  // Automatisierungen immer mitkopieren (Kampagnen-Einstellung, unabhängig von Leads) -
  // Dedup-Historie (campaign_automation_runs) bewusst NICHT mitkopiert, die neue Kampagne
  // startet dafür frisch.
  const { data: automations } = await supabase
    .from("campaign_automations")
    .select("*")
    .eq("campaign_id", campaignId)

  const newAutomationIds: string[] = []
  if (automations && automations.length > 0) {
    for (const a of automations) {
      const { data: newAutomation, error: autoError } = await supabase
        .from("campaign_automations")
        .insert({
          campaign_id: newCampaign.id,
          name: a.name,
          trigger: a.trigger,
          trigger_status: a.trigger_status,
          delay_seconds: a.delay_seconds,
          active: a.active,
          recipient: a.recipient,
          subject: a.subject,
          body_html: a.body_html,
        })
        .select("id")
        .single()
      if (autoError) return { error: autoError.message }
      if (newAutomation) newAutomationIds.push(newAutomation.id)
    }
  }

  if (includeLeads) {
    const { data: candidates } = await supabase
      .from("candidates")
      .select("*")
      .eq("campaign_id", campaignId)

    for (const c of candidates ?? []) {
      const { data: newCandidate, error: candError } = await supabase
        .from("candidates")
        .insert({
          campaign_id: newCampaign.id,
          client_id: targetClientId,
          first_name: c.first_name,
          last_name: c.last_name,
          email: c.email,
          phone: c.phone,
          status: c.status,
          source: c.source,
          notes: c.notes,
          custom_fields: c.custom_fields,
          description: c.description,
          berufsbild: c.berufsbild,
          plz: c.plz,
          lat: c.lat,
          lng: c.lng,
          // meta_lead_id / leadtable-spezifische IDs bewusst NICHT mitkopiert - siehe
          // gleiche Begründung wie bei den externen Kampagnen-Verknüpfungen oben.
        })
        .select("id")
        .single()
      if (candError) return { error: candError.message }
      if (!newCandidate) continue

      try {
        await ensureClientAssignment(supabase, newCandidate.id, targetClientId)
      } catch (assignError) {
        console.error("Kunden-Zuordnung fehlgeschlagen für kopierten Kandidaten", newCandidate.id, assignError)
      }

      // Verhindert Doppel-Mails durch kopierte "Neuer Lead"-Automatisierungen: die Kopien
      // bekommen ein frisches created_at, ohne diesen Dedup-Eintrag würde eine aktive
      // "Neuer Lead"-Automatisierung beim nächsten Cron-Lauf sofort für alle kopierten
      // (historischen) Kandidaten feuern, obwohl sie die Mail schon vom Original bekommen
      // haben - für künftige NEUE Leads auf der neuen Kampagne bleibt sie ganz normal aktiv.
      // campaign_automation_runs hat bewusst RLS ohne Policies (siehe Migration
      // 20260922000001) - ein Insert über den normalen, an die Staff-Session gebundenen
      // supabase-Client wird von RLS lautlos verworfen (0 statt der erwarteten Zeilen,
      // Fehler wurde hier bisher auch gar nicht geprüft). Deshalb wie in
      // inviteClientPortalUserAction/scripts/run-automations.ts über den
      // Service-Role-Client schreiben.
      for (const newAutomationId of newAutomationIds) {
        const { error: dedupError } = await admin.from("campaign_automation_runs").insert({
          automation_id: newAutomationId,
          candidate_id: newCandidate.id,
        })
        if (dedupError) {
          console.error(
            "Dedup-Vorab-Eintrag fehlgeschlagen für kopierten Kandidaten",
            newCandidate.id,
            "Automatisierung",
            newAutomationId,
            dedupError
          )
        }
      }
    }
  }

  revalidatePath("/dashboard/campaigns")
  return { newCampaignId: newCampaign.id }
}

// Verschiebt eine bestehende Kampagne zu einem anderen Kunden (Kampagne bleibt
// dieselbe, bekommt nur eine neue client_id) - im Unterschied zu
// duplicateCampaignAction, die eine neue Kampagne anlegt.
export async function moveCampaignToClientAction(
  campaignId: string,
  targetClientId: string,
  takeLeadsAlong: boolean
): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  const guardError = await requireStaffUser(supabase)
  if (guardError) return guardError

  const { error: updateError } = await supabase
    .from("campaigns")
    .update({ client_id: targetClientId })
    .eq("id", campaignId)
  if (updateError) return { error: updateError.message }

  if (takeLeadsAlong) {
    const { data: candidates } = await supabase
      .from("candidates")
      .select("id, client_id")
      .eq("campaign_id", campaignId)

    for (const c of candidates ?? []) {
      const { error: candUpdateError } = await supabase
        .from("candidates")
        .update({ client_id: targetClientId })
        .eq("id", c.id)
      if (candUpdateError) return { error: candUpdateError.message }

      // Alte aktive Zuordnung(en) zum bisherigen Kunden beenden (Soft-Delete, gleiches
      // Prinzip wie removeClientAssignmentAction), neue zum Zielkunden sicherstellen -
      // andere Zuordnungen des Kandidaten zu WEITEREN Kunden (aus anderen Kampagnen)
      // bleiben unangetastet.
      if (c.client_id) {
        await supabase
          .from("client_assignments")
          .update({ removed_at: new Date().toISOString() })
          .eq("candidate_id", c.id)
          .eq("client_id", c.client_id)
          .is("removed_at", null)
      }
      try {
        await ensureClientAssignment(supabase, c.id, targetClientId)
      } catch (assignError) {
        console.error("Kunden-Zuordnung fehlgeschlagen beim Verschieben, Kandidat", c.id, assignError)
      }
    }
  }
  // Bei "nicht mitnehmen": campaigns.client_id ändert sich, candidates.client_id und
  // ihre client_assignments bleiben bewusst unverändert beim bisherigen Kunden - die
  // historischen Leads "gehören" weiter dorthin, nur die Kampagne selbst wandert.

  revalidatePath(`/dashboard/campaigns/${campaignId}`)
  revalidatePath("/dashboard/campaigns")
  return null
}

// ============================================================
// "Passende Kandidaten" einer Kanzlei-Kampagne (Atlas T-40, Zielbild T-31): Kandidaten
// mit gleichem Berufsbild im Umkreis der Kampagne, die ihr noch nicht zugeordnet sind -
// mit Ein-Klick-Zuordnung. Zugeordnet wird nur hier, nicht mehr im Kundenprofil.
// Filter laufen in der DB, Entfernung/Umkreis/Sortierung in rankAvailableCandidates().
// Obergrenze MAX_CANDIDATE_ROWS hält die Abfrage klein; bei deutlich mehr Kandidaten
// müsste die Umkreissuche in die DB wandern.
const AVAILABLE_PAGE_SIZE = 20
const MAX_CANDIDATE_ROWS = 3000

async function loadKanzleiCampaign(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, campaignId: string) {
  const { data } = await supabase
    .from("campaigns")
    .select("id, title, berufsbild, plz, lat, lng, radius_km, kind, client_id, extra_plz")
    .eq("id", campaignId)
    .eq("kind", "kanzlei")
    .maybeSingle()
  return data
}

export async function searchAvailableCandidatesAction(
  campaignId: string,
  filters: {
    q: string
    status: string
    radius: "kampagne" | "alle" | number // Umkreis der Kampagne, ohne Grenze oder km
    sort: AvailableSort
    page: number
  }
): Promise<
  | { error: string }
  | {
      items: AvailableCandidate[]
      total: number
      totalPages: number
      page: number
      truncated: boolean
      campaignHasLocation: boolean
      effectiveRadiusKm: number | null
    }
> {
  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return staffError

  const campaign = await loadKanzleiCampaign(supabase, campaignId)
  if (!campaign) return { error: "Kampagne nicht gefunden." }
  if (!campaign.berufsbild) return { error: "Für diese Kampagne ist kein Berufsbild hinterlegt." }

  let query = supabase
    .from("candidates")
    .select("id, first_name, last_name, email, plz, lat, lng, berufsbild, status, source, created_at")
    // Kanzleien bekommen nur vorqualifizierte Kandidaten (Paket 19, T-86).
    .eq("status", ASSIGNABLE_STATUS)
    .eq("is_demo", false)
    // Leads aus der eigenen Meta-Kampagne einer Kanzlei nur dort (Paket 83).
    .eq("campaign_only", false)
    // Musterdatensätze sind keiner Kanzlei zuordenbar (Paket 62).
    .not("tags", "cs", `{${SAMPLE_TAG}}`)
    .eq("berufsbild", campaign.berufsbild)
    .order("created_at", { ascending: false })
    .limit(MAX_CANDIDATE_ROWS)

  // Zeichen entfernen, die in der PostgREST-or()-Syntax eine Bedeutung haben.
  const q = filters.q.replace(/[%,()"\\*]/g, " ").trim()
  if (q) query = query.or(`first_name.ilike.%${q}%,last_name.ilike.%${q}%,email.ilike.%${q}%,plz.ilike.${q}%`)

  const [{ data: rows, error }, { data: assigned }] = await Promise.all([
    query,
    supabase.from("client_assignments").select("candidate_id").eq("campaign_id", campaign.id).is("removed_at", null),
  ])
  if (error) return { error: error.message }

  const effectiveRadiusKm =
    filters.radius === "kampagne" ? campaign.radius_km : filters.radius === "alle" ? null : filters.radius
  const ranked = rankAvailableCandidates((rows ?? []) as CandidateRow[], new Set((assigned ?? []).map((a) => a.candidate_id)), {
    points: campaignPoints(campaign),
    radiusKm: effectiveRadiusKm,
    sort: filters.sort,
    page: filters.page,
    pageSize: AVAILABLE_PAGE_SIZE,
  })

  return {
    ...ranked,
    truncated: (rows ?? []).length >= MAX_CANDIDATE_ROWS,
    campaignHasLocation: campaignPoints(campaign).length > 0,
    effectiveRadiusKm,
  }
}

// Ein-Klick-Zuordnung aus "Passende Kandidaten" - idempotent über
// ensureCampaignAssignment, mit Verlaufseintrag.
export async function assignCandidateToCampaignAction(
  campaignId: string,
  candidateId: string
): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  const guard = await getStaffContext(supabase)
  if ("error" in guard) return guard

  const campaign = await loadKanzleiCampaign(supabase, campaignId)
  if (!campaign) return { error: "Kampagne nicht gefunden." }

  let zuordnung: Awaited<ReturnType<typeof ensureCampaignAssignment>>
  try {
    // Mails dazu laufen ausschließlich über die Automatisierungen der Kampagne (Auslöser
    // "Kandidat der Kampagne zugeordnet", Paket 21).
    // Paket 128: erst Vorstellung durchs Team (außer eigene Bewerbung über die Kampagne).
    zuordnung = await ensureCampaignAssignment(supabase, candidateId, campaignId, guard.staff.userId, { vorstellen: true })
    if (zuordnung.status !== VORSTELLUNG_STATUS) triggerAutomationsNow([campaignId])
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }

  const { error: historyError } = await supabase.from("candidate_history").insert({
    candidate_id: candidateId,
    type: "note",
    content: `Zugeordnet zu Kampagne „${campaign.title}“`,
    created_by: guard.staff.userId,
  })
  if (historyError) console.error("Verlaufseintrag fehlgeschlagen:", historyError.message)
  if (zuordnung.created && zuordnung.status === VORSTELLUNG_STATUS) await vorstellungStarten(supabase, guard.staff.userId, zuordnung.id)

  revalidatePath(`/dashboard/campaigns/${campaignId}`)
  revalidatePath(`/dashboard/candidates/${candidateId}`)
  if (campaign.client_id) revalidatePath(`/dashboard/clients/${campaign.client_id}`)
  return null
}

// Versandprotokoll der Automatisierungen (Paket 84): Anzahl und Liste der gesendeten Mails,
// Vorschau und erneut senden. campaign_automation_runs liest nur die Service-Role.
export async function loadAutomationSendsAction(campaignId: string): Promise<{ logs: AutomationSendLog[] } | { error: string }> {
  const supabase = await createSupabaseServerClient()
  const guard = await getStaffContext(supabase)
  if ("error" in guard) return guard
  try {
    return { logs: await loadAutomationSends(createSupabaseAdminClient(), campaignId) }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

export async function previewAutomationMailAction(
  automationId: string,
  candidateId: string
): Promise<{ recipients: string[]; subject: string; html: string } | { error: string }> {
  const supabase = await createSupabaseServerClient()
  const guard = await getStaffContext(supabase)
  if ("error" in guard) return guard
  try {
    return await previewAutomationMail(createSupabaseAdminClient(), automationId, candidateId)
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

export async function resendAutomationMailAction(automationId: string, candidateId: string): Promise<{ recipients: string[] } | { error: string }> {
  const supabase = await createSupabaseServerClient()
  const guard = await getStaffContext(supabase)
  if ("error" in guard) return guard
  try {
    const recipients = await resendAutomationMail(createSupabaseAdminClient(), automationId, candidateId, guard.staff.userId)
    revalidatePath(`/dashboard/candidates/${candidateId}`)
    return { recipients }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}
