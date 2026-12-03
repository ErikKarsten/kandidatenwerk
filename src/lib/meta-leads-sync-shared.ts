// Gemeinsame Verarbeitungslogik für einen einzelnen Meta-Lead - genutzt sowohl vom
// periodischen Batch-Sync (scripts/meta-leads-sync.ts, alle 30 Min. per GitHub Action)
// als auch vom Echtzeit-Webhook (src/app/api/webhooks/meta-leadgen/route.ts), der einen
// einzelnen Lead sofort verarbeitet, sobald er bei Meta eingeht. Aus meta-leads-sync.ts
// ausgelagert, damit beide Wege exakt dieselbe Dublettenschutz-/Anlage-Logik nutzen,
// statt sie zweimal zu pflegen.
import type { SupabaseClient as GenericSupabaseClient } from "@supabase/supabase-js"
import type { Database, Json } from "@/types/database"
import { extractMetaContactFields, isMetaTestLead, type MetaLead } from "@/lib/meta-ads-client"
import { extractCleanName } from "@/lib/leadtable-import"
import { mapKanzleistelleBerufsbild } from "@/lib/sync-kanzleistelle"
import { applyFormMapping, loadFormQuestions, rememberFormKeys, resolvePlzFromAnswer } from "@/lib/lead-form-mapping"
import { nearestPlz } from "@/lib/geocode-plz"
import { notifyLeadRecipients } from "@/lib/lead-notifications"
import { WEITERE_ANTWORTEN_KEY } from "@/lib/candidate-custom-fields"
import { enrichCandidateFromLeadtable, leadtableConfigured } from "@/lib/leadtable-enrich"

export type SupabaseClient = GenericSupabaseClient<Database>

const NOTIFY_MAX_LEAD_AGE_MS = 48 * 60 * 60 * 1000

export const META_FALLBACK_CANDIDATE_STATUS = "neu"

export interface MetaSyncCampaign {
  id: string
  title: string
  client_id: string | null
  // Bei Lead-Kampagnen (kind = 'lead', ohne Kunde) kommt die Agentur von hier (T-36).
  agency_id?: string | null
  // Formular, über das der Lead kam - bestimmt die Feld-Zuordnung (meta_lead_forms).
  meta_form_id?: string | null
  // "kanzlei": eigene Meta-Kampagne einer Kanzlei (Paket 80) - der Lead kommt mit dieser
  // Kampagne als Herkunft ins Team, die Kanzlei sieht ihn erst nach Vorqualifizierung
  // und Zuordnung (deshalb ohne candidates.client_id). Er steht nur in dieser Kampagne,
  // nicht in "Alle Kandidaten" (campaign_only, Paket 83).
  kind?: string | null
}

export type ProcessMetaLeadOutcome =
  | { status: "created"; candidateId: string }
  | { status: "linked_existing"; candidateId: string }
  | { status: "skipped_no_email" }
  | { status: "already_known" }
  | { status: "test_lead" }

// Verarbeitet EINEN Meta-Lead für eine Kampagne (Dublettenschutz per meta_lead_id, dann
// per E-Mail, sonst neuer Kandidat mit Feld-Zuordnung des Formulars) - siehe
// scripts/meta-leads-sync.ts für den ursprünglichen Kontext/die Kommentare dazu. Wirft
// bei DB-/KI-Fehlern, statt sie zu schlucken - der Aufrufer (Batch-Sync oder Webhook)
// entscheidet, wie er damit umgeht.
export async function processMetaLead(
  supabase: SupabaseClient,
  campaign: MetaSyncCampaign,
  lead: MetaLead
): Promise<ProcessMetaLeadOutcome> {
  // 1. Bereits per meta_lead_id bekannt (z.B. wiederholter Lauf, oder Webhook UND
  // Batch-Sync erwischen denselben Lead) -> überspringen.
  const { data: existingByMetaId, error: metaIdLookupError } = await supabase
    .from("candidates")
    .select("id")
    .eq("meta_lead_id", lead.id)
    .maybeSingle()
  if (metaIdLookupError) throw new Error(metaIdLookupError.message)
  if (existingByMetaId) return { status: "already_known" }
  // Meta-Testleads (Platzhalter-Antworten, E-Mail test@meta.com) nie als Kandidat anlegen -
  // der Webhook bestätigt damit nur die Verbindung (Paket 81; vorher landeten sie über den
  // 30-Minuten-Abgleich als Kandidat "for full_name>").
  if (isMetaTestLead(lead)) return { status: "test_lead" }

  const { name: fallbackName, email: fallbackEmail, phone: fallbackPhone, record } = extractMetaContactFields(lead.field_data)

  // Feld-Zuordnung des Formulars (Einstellungen -> Lead-Formulare, Paket 8). Unbekannte
  // Formulare/Fragen werden mit Vorschlägen vorgemerkt.
  let agencyId: string | null = campaign.agency_id ?? null
  if (!agencyId && campaign.client_id) {
    const { data: clientRow } = await supabase.from("clients").select("agency_id").eq("id", campaign.client_id).maybeSingle()
    agencyId = clientRow?.agency_id ?? null
  }
  const db = supabase as unknown as GenericSupabaseClient
  const { data: fieldRows } = agencyId
    ? await supabase.from("custom_field_definitions").select("key, label").eq("agency_id", agencyId).eq("active", true)
    : { data: [] }
  const fieldKeys = new Set((fieldRows ?? []).map((f) => f.key))
  const questions = campaign.meta_form_id ? await loadFormQuestions(db, campaign.meta_form_id) : null
  if (campaign.meta_form_id && agencyId) {
    try {
      await rememberFormKeys(db, agencyId, campaign.meta_form_id, Object.keys(record), fieldKeys)
    } catch (err) {
      console.error(`Formularfragen konnten nicht vorgemerkt werden (${campaign.meta_form_id}):`, err)
    }
  }
  const mapped = applyFormMapping(questions ?? [], record, fieldKeys)

  const email =
    mapped.email ?? fallbackEmail?.toLowerCase() ?? Object.values(record).find((v) => /^\S+@\S+\.\S+$/.test(v.trim()))?.trim().toLowerCase() ?? null
  const phone = mapped.phone ?? fallbackPhone
  const name = mapped.fullName ?? ([mapped.firstName, mapped.lastName].filter(Boolean).join(" ") || fallbackName)

  if (!email) return { status: "skipped_no_email" }

  // 2. Per E-Mail bekannt. Erneute Bewerbung über eine ANDERE Kampagne wird als eigener
  // Kandidat in dieser Kampagne angelegt (Paket 122) - vorher blieb sie unsichtbar (zwei
  // Zweitbewerbungen über Grone & Krull bzw. KS24 Niederbayern am 03.12.). Kein
  // zweiter Eintrag nur, wenn die Person schon in DIESER Kampagne steht, oder wenn eine
  // Kanzlei-Kampagne einen Kandidaten ohne Kampagne übernimmt (Paket 93).
  // Dieselbe E-Mail kann mehrfach vorkommen (Dubletten, Paket 116) - daher alle Einträge.
  const { data: byEmailRows, error: emailLookupError } = await supabase
    .from("candidates")
    .select("id, meta_lead_id, campaign_id, status, created_at")
    .eq("email", email)
    .order("created_at", { ascending: true })
    .limit(50)
  if (emailLookupError) throw new Error(emailLookupError.message)
  const emailTreffer = byEmailRows ?? []
  const inDieserKampagne = emailTreffer.find((r) => r.campaign_id === campaign.id)
  const aeltester = emailTreffer[0]
  const existingByEmail =
    inDieserKampagne ?? (aeltester && !aeltester.campaign_id && campaign.kind === "kanzlei" ? aeltester : null)
  // Person ist schon da, aber in einer anderen Kampagne: neuer Eintrag, Hinweis auf den früheren.
  const frueher = existingByEmail ? null : (emailTreffer[emailTreffer.length - 1] ?? null)

  if (existingByEmail) {
    if (!existingByEmail.meta_lead_id) {
      const { error: linkError } = await supabase
        .from("candidates")
        .update({ meta_lead_id: lead.id })
        .eq("id", existingByEmail.id)
      if (linkError) throw new Error(linkError.message)
    }

    // Bewirbt sich ein schon bekannter Kandidat ueber eine ANDERE Kampagne (z.B. eine
    // zweite Anzeige einer anderen Kanzlei), soll diese neue Kanzlei ihn ebenfalls
    // sehen koennen - ueber dieselbe Mehrfachzuordnung wie bei der manuellen Zuordnung
    // (client_assignments, siehe ensureClientAssignment in
    // src/lib/client-assignment.ts, seit 20260902000000 ohne
    // Unique-Beschraenkung mehr auf eine aktive Zuordnung pro Kandidat). ensureClientAssignment
    // legt nur an, wenn noch keine AKTIVE Zuordnung zu dieser Kanzlei besteht, sonst wuerden
    // wiederholte Leads/Sync-Laeufe die Zuordnungsliste unnoetig aufblaehen - die History-
    // Notiz braucht also ebenfalls die vorherige Existenzprüfung, um nicht bei jedem Lauf
    // erneut zu schreiben.
    // Keine automatische Kanzlei-Zuordnung mehr (Paket 19, T-86): Kanzleien bekommen nur
    // vorqualifizierte Kandidaten - bei eigenen Kampagnen der Kanzlei automatisch, sobald
    // das Team den Lead vorqualifiziert (Paket 93, own-campaign-leads.ts).

    // Eigenes Formular einer Kanzlei (Paket 93): Kandidaten ohne Herkunftskampagne (z. B.
    // früher aus Leadtable importiert) gehören damit zu dieser Kampagne und stehen dort in
    // der Liste. Eine bestehende andere Herkunft bleibt unverändert.
    if (campaign.kind === "kanzlei" && !existingByEmail.campaign_id) {
      const { error: adoptError } = await supabase
        .from("candidates")
        .update({ campaign_id: campaign.id, campaign_only: true })
        .eq("id", existingByEmail.id)
      if (adoptError) throw new Error(adoptError.message)
      await supabase.from("candidate_history").insert({
        candidate_id: existingByEmail.id,
        type: "note",
        content: `Über das Formular der eigenen Meta-Kampagne „${campaign.title}“ beworben – steht jetzt in dieser Kampagne.`,
      })
    }

    return { status: "linked_existing", candidateId: existingByEmail.id }
  }

  // 3. Neuer Kandidat: Name bereinigen (gleiche Heuristik wie beim Leadtable-Import),
  // Zusatzfelder/Beschreibung aus der Formular-Zuordnung.
  const { firstName, lastName, usedLongNameHeuristic } =
    mapped.firstName || mapped.lastName
      ? { firstName: mapped.firstName ?? "", lastName: mapped.lastName ?? "", usedLongNameHeuristic: false }
      : extractCleanName(name ?? "")
  // Beschreibung bleibt leer (Paket 18, T-83): Antworten ohne passendes Feld kommen ins
  // Zusatzfeld "Weitere Formularangaben", Import-Hinweise in den Verlauf.
  const customFields: Record<string, string> = { ...mapped.fields }
  if (mapped.descriptionLines.length > 0) customFields[WEITERE_ANTWORTEN_KEY] = mapped.descriptionLines.join("\n")

  // Berufsbild: eigene Angabe (Berufsbild-/Ausbildungsfrage) vor Kampagnentitel.
  const berufsbild =
    (mapped.berufsbildAnswer && mapKanzleistelleBerufsbild(mapped.berufsbildAnswer)) ||
    (customFields.ausbildung && mapKanzleistelleBerufsbild(customFields.ausbildung)) ||
    mapKanzleistelleBerufsbild(campaign.title)

  // PLZ (wichtigstes Feld fürs Matching): aus der Wohnort-Antwort, sonst geschätzt aus
  // dem Werbegebiet der Kampagne.
  let location: { plz: string; lat: number; lng: number } | null = null
  let locationNote = ""
  if (mapped.plzAnswer) {
    const resolved = await resolvePlzFromAnswer(mapped.plzAnswer)
    if (resolved) {
      location = resolved
      if (resolved.fromPlace) locationNote = `PLZ aus Wohnort „${mapped.plzAnswer}“ ermittelt.`
    }
  }
  // Eigene Kampagne einer Kanzlei: Standort der Kampagne als Schätzung.
  if (!location && campaign.kind === "kanzlei") {
    const { data: own } = await supabase.from("campaigns").select("plz, lat, lng").eq("id", campaign.id).maybeSingle()
    if (own?.plz && own.lat !== null && own.lng !== null) {
      location = { plz: own.plz, lat: own.lat, lng: own.lng }
      locationNote = "PLZ geschätzt (kein Wohnort angegeben): Standort der Kampagne."
    }
  }
  if (!location) {
    const { data: area } = await db
      .from("campaign_ad_areas")
      .select("lat, lng")
      .eq("campaign_id", campaign.id)
      .not("lat", "is", null)
      .order("adset_active", { ascending: false })
      .limit(1)
      .maybeSingle()
    const plz = area ? nearestPlz(area.lat, area.lng) : null
    if (area && plz) {
      location = { plz, lat: area.lat, lng: area.lng }
      locationNote = "PLZ geschätzt (kein Wohnort angegeben): Werbegebiet der Meta-Kampagne."
    }
  }

  const notePrefix = usedLongNameHeuristic ? "[Automatisch bereinigter Name, bitte prüfen] " : ""

  const { data: inserted, error: insertError } = await supabase
    .from("candidates")
    .insert({
      first_name: firstName,
      last_name: lastName,
      email,
      phone: phone ?? null,
      berufsbild,
      plz: location?.plz ?? null,
      lat: location?.lat ?? null,
      lng: location?.lng ?? null,
      status: META_FALLBACK_CANDIDATE_STATUS,
      source: "meta_ads",
      campaign_id: campaign.id,
      client_id: campaign.kind === "kanzlei" ? null : campaign.client_id,
      campaign_only: campaign.kind === "kanzlei",
      meta_lead_id: lead.id,
      custom_fields: customFields as Json,
    })
    .select("id")
    .single()
  if (insertError) throw new Error(insertError.message)
  await supabase.from("candidate_history").insert({
    candidate_id: inserted.id,
    type: "note",
    content: [
      `${notePrefix}Import direkt aus Meta, Kampagne „${campaign.title}“${campaign.kind === "kanzlei" ? " (eigene Meta-Kampagne der Kanzlei – geht mit der Vorqualifizierung an die Kanzlei)" : ""}.`,
      locationNote,
    ]
      .filter(Boolean)
      .join(" "),
  })

  if (frueher) {
    const { data: alt } = frueher.campaign_id
      ? await supabase.from("campaigns").select("title").eq("id", frueher.campaign_id).maybeSingle()
      : { data: null }
    const wo = alt?.title ? `Kampagne „${alt.title}“` : "ohne Kampagne"
    const seit = new Date(frueher.created_at).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })
    await supabase.from("candidate_history").insert([
      {
        candidate_id: inserted.id,
        type: "note",
        content: `Erneute Bewerbung: Dieselbe E-Mail ist schon seit ${seit} in Kandidatenwerk (${wo}, Status „${frueher.status}“). Bei Bedarf als Dublette zusammenführen.`,
      },
      {
        candidate_id: frueher.id,
        type: "note",
        content: `Erneut beworben über „${campaign.title}“ – dort als neuer Kandidat angelegt.`,
      },
    ])
  }

  // Eigene Kampagne einer Kanzlei (Paket 93): Stand aus Leadtable übernehmen, falls das
  // Team den Lead dort schon bearbeitet hat. Fehler hier verhindern die Anlage nicht.
  if (campaign.kind === "kanzlei" && leadtableConfigured()) {
    try {
      await enrichCandidateFromLeadtable(supabase, inserted.id, {
        fieldLabels: Object.fromEntries((fieldRows ?? []).map((f) => [f.key, f.label])),
      })
    } catch (enrichError) {
      console.error(`Leadtable-Abgleich fehlgeschlagen für Kandidat ${inserted.id}:`, enrichError)
    }
  }

  // Nur frische Leads melden: Wird ein Formular neu verknüpft (z.B. durch den
  // Meta-Kampagnen-Abgleich, Atlas T-38), holt der Sync auch dessen alte Leads - dafür
  // keine "Neuer Lead"-Mail, sonst gäbe es eine Mail-Flut ans Team.
  const leadAgeMs = Date.now() - new Date(lead.created_time).getTime()
  if (Number.isFinite(leadAgeMs) && leadAgeMs <= NOTIFY_MAX_LEAD_AGE_MS) {
    try {
      await notifyLeadRecipients(inserted.id, `${firstName} ${lastName}`.trim())
    } catch (notifyError) {
      console.error(`Lead-Benachrichtigung fehlgeschlagen für Kandidat ${inserted.id}:`, notifyError)
    }
  } else if (Number.isFinite(leadAgeMs)) {
    // Nachgeholte Leads (älter als 2 Tage) bekommen auch keine Eingangsbestätigung mehr -
    // als erledigt vermerken, bevor der 5-Minuten-Job sie verschickt (Paket 116).
    const { error: skipError } = await supabase.from("candidate_mail_runs").insert({ kind: "eingangsbestaetigung", candidate_id: inserted.id })
    if (!skipError) {
      await supabase.from("candidate_history").insert({
        candidate_id: inserted.id,
        type: "automation",
        content: "Keine Eingangsbestätigung: Lead ist älter als 2 Tage (nachträglich importiert).",
      })
    }
  }

  return { status: "created", candidateId: inserted.id }
}
