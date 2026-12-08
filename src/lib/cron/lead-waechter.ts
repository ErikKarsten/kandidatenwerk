// Lead-Wächter (Paket 125): prüft einmal nachts, ob jeder Meta-Lead der letzten Tage als
// Kandidat in Kandidatenwerk angekommen ist. Unabhängig vom Import (meta-leads-sync,
// Webhook): Er liest nur bei Meta und in der Datenbank und ändert nichts.
//
// Hintergrund: Erneute Bewerbungen über eine andere Kampagne wurden still verworfen
// (Paket 122), aufgefallen ist das erst durch Vergleich mit Leadtable. Leadtable selbst
// eignet sich nicht als Quelle: knapp 300 Kunden, stark gedrosselt (40 Kunden = 4 Minuten).
//
// Als angekommen gilt ein Lead, wenn ein Kandidat seine Meta-Lead-ID trägt oder dieselbe
// E-Mail schon in der Kampagne steht, in die der Lead gehört (Zweitbewerbung über dieselbe
// Kampagne legt bewusst keinen zweiten Kandidaten an). Nicht geprüft werden Test-Leads,
// ganz frische Leads (der Import läuft alle 2 Stunden) und Formulare ohne Kampagne bzw.
// bewusst ignorierte Formulare - die stehen schon in der roten Leiste bzw. gehören nicht
// nach Kandidatenwerk.

import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/types/database"
import { extractMetaContactFields, fetchFormDirectory, fetchMetaLeadsForForm, isMetaTestLead, type MetaFormInfo, type MetaLead } from "@/lib/meta-ads-client"
import { kampagneFuerLead } from "@/lib/lead-zuordnung"

type Db = SupabaseClient<Database>

export const LEAD_WAECHTER_SCHLUESSEL = "lead-waechter"
const TAGE = 3
// Jüngere Leads können noch unterwegs sein (Abgleich alle 2 Stunden).
const MINDESTALTER_STUNDEN = 3

export interface FehlenderLead {
  leadId: string
  name: string | null
  formName: string
  pageName: string
  kampagne: string
  eingang: string
  grund: string
}

export interface LeadWaechterStand {
  fehlend: FehlenderLead[]
  geprueft: number
  aktualisiert: string
}

export interface LeadWaechterErgebnis {
  formulareGeprueft: number
  leadsGeprueft: number
  fehlend: FehlenderLead[]
  // Formulare, deren Leads Meta nicht herausgab - der Lauf gilt dann als unvollständig.
  errors: { formId: string; message: string }[]
}

export interface LeadQuellen {
  formulare: () => Promise<Map<string, MetaFormInfo>>
  leads: (formId: string, sinceUnix: number, accessToken: string) => Promise<MetaLead[]>
}

const metaQuellen: LeadQuellen = {
  formulare: fetchFormDirectory,
  leads: (formId, sinceUnix, token) => fetchMetaLeadsForForm(formId, { sinceUnix }, token),
}

function emailDes(lead: MetaLead): string | null {
  const { email, record } = extractMetaContactFields(lead.field_data ?? [])
  const wert = email ?? Object.values(record).find((v) => /^\S+@\S+\.\S+$/.test(v.trim())) ?? null
  return wert ? wert.trim().toLowerCase() : null
}

export async function leadWaechter(db: Db, { quellen = metaQuellen, jetzt = Date.now() }: { quellen?: LeadQuellen; jetzt?: number } = {}): Promise<LeadWaechterErgebnis> {
  const ergebnis: LeadWaechterErgebnis = { formulareGeprueft: 0, leadsGeprueft: 0, fehlend: [], errors: [] }
  const verzeichnis = await quellen.formulare()
  const { data: verknuepft } = await db.from("campaigns").select("meta_form_id").not("meta_form_id", "is", null)
  const verknuepftIds = new Set((verknuepft ?? []).map((r) => r.meta_form_id as string))
  const formIdsJeSeite = new Map<string, string[]>()
  for (const [id, f] of verzeichnis) formIdsJeSeite.set(f.pageId, [...(formIdsJeSeite.get(f.pageId) ?? []), id])

  const sinceUnix = Math.floor(jetzt / 1000) - TAGE * 86_400
  const spaetestens = jetzt - MINDESTALTER_STUNDEN * 3_600_000

  for (const [formId, form] of verzeichnis) {
    // Archivierte Formulare bekommen keine neuen Leads mehr - außer sie hängen an einer Kampagne.
    if (!verknuepftIds.has(formId) && (form.status ?? "ACTIVE") !== "ACTIVE") continue
    ergebnis.formulareGeprueft++
    let leads: MetaLead[]
    try {
      leads = await quellen.leads(formId, sinceUnix, form.accessToken)
    } catch (err) {
      ergebnis.errors.push({ formId, message: err instanceof Error ? err.message : String(err) })
      continue
    }
    leads = leads.filter((l) => Date.parse(l.created_time) <= spaetestens && !isMetaTestLead(l))
    if (!leads.length) continue
    ergebnis.leadsGeprueft += leads.length

    const { data: bekannt, error } = await db.from("candidates").select("meta_lead_id").in("meta_lead_id", leads.map((l) => l.id))
    if (error) throw new Error(error.message)
    const bekannteIds = new Set((bekannt ?? []).map((r) => r.meta_lead_id))

    for (const lead of leads.filter((l) => !bekannteIds.has(l.id))) {
      const treffer = await kampagneFuerLead(
        db,
        { formId, formName: form.name, metaCampaignId: lead.campaign_id ?? null, seite: { name: form.pageName, formIds: formIdsJeSeite.get(form.pageId) ?? [] } },
        { nurLesen: true }
      )
      if (!treffer || treffer === "ignoriert") continue
      const email = emailDes(lead)
      let grund = "ohne E-Mail-Adresse, nicht importiert"
      if (email) {
        const { data: perEmail } = await db.from("candidates").select("campaign_id").ilike("email", email.replace(/[%_\\]/g, (m) => `\\${m}`)).limit(50)
        if ((perEmail ?? []).some((c) => c.campaign_id === treffer.kampagne.id)) continue
        grund = perEmail?.length ? "Person schon bekannt, Bewerbung über diese Kampagne fehlt" : "fehlt in Kandidatenwerk"
      }
      ergebnis.fehlend.push({
        leadId: lead.id,
        name: extractMetaContactFields(lead.field_data ?? []).name,
        formName: form.name,
        pageName: form.pageName,
        kampagne: treffer.kampagne.title,
        eingang: lead.created_time,
        grund,
      })
    }
  }
  return ergebnis
}

// Stand für die rote Leiste (gleiche Ablage wie die offenen Formulare, lead-zuordnung.ts).
export async function leadWaechterMelden(db: Db, ergebnis: LeadWaechterErgebnis): Promise<void> {
  const stand: LeadWaechterStand = { fehlend: ergebnis.fehlend, geprueft: ergebnis.leadsGeprueft, aktualisiert: new Date().toISOString() }
  const { error } = await (db as unknown as SupabaseClient)
    .from("meta_konto_status")
    .upsert({ konto_id: LEAD_WAECHTER_SCHLUESSEL, stand, geprueft_am: stand.aktualisiert }, { onConflict: "konto_id" })
  if (error) throw new Error(`Stand des Lead-Wächters nicht gespeichert: ${error.message}`)
}
