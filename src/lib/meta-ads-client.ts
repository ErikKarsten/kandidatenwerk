// Dünner Wrapper um die Meta Graph API, analog zu leadtable-client.ts. Nutzt den
// System-User-/Page-Access-Token aus META_ACCESS_TOKEN. Version per Env überschreibbar
// (META_GRAPH_API_VERSION), Default v25.0 (Stand 09/2026) - Meta veröffentlicht neue
// Versionen ca. alle 3-4 Monate, alte Versionen laufen nach ca. 2 Jahren ab.
const GRAPH_API_VERSION = process.env.META_GRAPH_API_VERSION || "v25.0"
const GRAPH_BASE_URL = `https://graph.facebook.com/${GRAPH_API_VERSION}`

// Ersetzt alles, was wie ein Meta-Access-Token aussieht (beginnt praktisch immer mit
// "EAA", danach lang alphanumerisch), durch [REDACTED] - NICHT verlassen auf "Meta gibt
// den Token in Fehlern nie zurück": bei einem fehlerhaften/abgelaufenen Token echot Meta
// ihn im Fehlertext selbst zurück (z.B. "Malformed access token EAA...") - ohne diese
// Funktion würde der volle Token in der an den Browser zurückgegebenen Fehlermeldung
// landen (siehe listMetaPagesAction u.a. in campaigns/[id]/actions.ts, die err.message
// direkt an den Client durchreichen). Wird auf JEDEN Fehlertext von metaGraphFetch/
// metaGraphPost angewendet, bevor er geworfen (und damit potenziell angezeigt) wird.
function redactAccessTokens(text: string): string {
  return text.replace(/EAA[A-Za-z0-9]{15,}/g, "[REDACTED]")
}

export async function metaGraphFetch<T>(
  path: string,
  params?: Record<string, string | number>,
  accessTokenOverride?: string
): Promise<T> {
  const url = new URL(`${GRAPH_BASE_URL}${path}`)
  for (const [key, value] of Object.entries(params ?? {})) {
    url.searchParams.set(key, String(value))
  }
  // Seitengebundene Endpunkte (leadgen_forms, leads) verlangen zwingend den
  // Page-Access-Token DIESER Seite statt des allgemeinen System-User-Tokens, sonst
  // Fehler #190 "This method must be called with a Page Access Token" - daher hier
  // überschreibbar, siehe fetchMetaLeadForms/fetchMetaLeadsForForm.
  url.searchParams.set("access_token", accessTokenOverride ?? process.env.META_ACCESS_TOKEN!)

  const response = await fetch(url)

  if (!response.ok) {
    // Access Token nie in Fehlermeldungen landen lassen, die bis zum Browser
    // durchgereicht werden (siehe redactAccessTokens-Kommentar) - nie die volle url
    // loggen, nur den (redigierten) Fehlerbody von Meta.
    throw new Error(`Meta-Graph-API-Fehler (${response.status}) bei ${path}: ${redactAccessTokens(await response.text())}`)
  }

  return response.json()
}

// POST-Variante von metaGraphFetch (z.B. für test_leads) - Meta akzeptiert Parameter
// bei POST-Aufrufen sowohl im Body als auch im Query-String; hier einheitlich im
// Query-String wie bei metaGraphFetch, um denselben Aufbau/dieselbe Fehlerbehandlung zu
// teilen, statt einen zweiten URL-Konstruktionspfad zu pflegen.
async function metaGraphPost<T>(
  path: string,
  params: Record<string, string | number> | undefined,
  accessToken: string
): Promise<T> {
  const url = new URL(`${GRAPH_BASE_URL}${path}`)
  for (const [key, value] of Object.entries(params ?? {})) {
    url.searchParams.set(key, String(value))
  }
  url.searchParams.set("access_token", accessToken)

  const response = await fetch(url, { method: "POST" })

  if (!response.ok) {
    throw new Error(`Meta-Graph-API-Fehler (${response.status}) bei ${path}: ${redactAccessTokens(await response.text())}`)
  }

  return response.json()
}

export interface MetaPage {
  id: string
  name: string
  // Eigener Page-Access-Token dieser Seite - nötig für leadgen_forms/leads-Aufrufe
  // auf dieser Seite (siehe metaGraphFetch-Kommentar). NIE an den Browser
  // durchreichen (siehe listMetaPagesAction in campaigns/[id]/actions.ts).
  access_token?: string
}

export interface MetaLeadForm {
  id: string
  name: string
  status?: string
}

export interface MetaLeadFieldData {
  name: string
  // Fehlt bei unbeantworteten Fragen (Korn & Kowalski SFW, 02.12. - Paket 121).
  values?: string[]
}

export interface MetaLead {
  id: string
  created_time: string
  field_data: MetaLeadFieldData[]
  // Meta-Kampagne, über deren Anzeige der Lead kam (fehlt bei organischen/Test-Leads).
  // Paket 116: ordnet Leads auch dann zu, wenn das Formular an keiner Kampagne hängt.
  campaign_id?: string
}

const LEAD_FIELDS = "id,created_time,field_data,campaign_id"

// Meta befuellt Test-Leads (egal ob per POST .../test_leads erzeugt oder ueber den
// "Testen"-Button im App-Dashboard) mit erkennbaren Platzhalterwerten wie
// "<test lead: dummy data for full_name>" - das nutzen wir im Webhook
// (handleLeadgenEvent), um solche Leads vom echten Kandidaten-Import auszunehmen und
// stattdessen nur die Kampagne als "Verbindung getestet" zu markieren. Ein ueber
// "Formular testen" im Ads Manager mit echten Werten ausgefuellter Lead greift hier
// bewusst NICHT - der soll wie ein normaler Lead durchlaufen.
export function isMetaTestLead(lead: MetaLead): boolean {
  return (lead.field_data ?? []).some((field) =>
    (field.values ?? []).some((value) => /dummy data for/i.test(value))
  )
}

interface MetaPaging {
  cursors?: { after?: string; before?: string }
  next?: string
}

// Seiten, auf die der im Access Token hinterlegte User/System-User Zugriff hat (Business
// Manager -> "Seiten" bzw. für einen System-User die ihm zugewiesenen Assets).
// Alle Seiten mit Pagination (Paket 59) - vorher nur die ersten 100.
export async function fetchMetaPages(): Promise<MetaPage[]> {
  const pages: MetaPage[] = []
  let after: string | undefined
  do {
    const resp = await metaGraphFetch<{ data: MetaPage[]; paging?: MetaPaging }>("/me/accounts", {
      fields: "id,name,access_token",
      limit: 100,
      ...(after ? { after } : {}),
    })
    pages.push(...resp.data)
    after = resp.paging?.cursors?.after && resp.paging?.next ? resp.paging.cursors.after : undefined
  } while (after)
  return pages
}

// Lead-Formulare einer Seite (nur die Basisdaten - Fragen/Feldnamen liest die KI-
// Extraktion aus den tatsächlichen Leads mit, siehe meta-leads-sync.ts, statt hier
// zusätzlich das Formular-Schema abzufragen).
// Mit Pagination (Paket 59): Die Seite Kanzleistelle24.de hat mehr als 100 Formulare - ältere
// fehlten, deren Kampagnen galten als "Seite nicht freigegeben" und Leads kamen nicht an.
export async function fetchMetaLeadForms(pageId: string, pageAccessToken?: string): Promise<MetaLeadForm[]> {
  const forms: MetaLeadForm[] = []
  let after: string | undefined
  do {
    const resp = await metaGraphFetch<{ data: MetaLeadForm[]; paging?: MetaPaging }>(
      `/${pageId}/leadgen_forms`,
      { fields: "id,name,status", limit: 100, ...(after ? { after } : {}) },
      pageAccessToken
    )
    forms.push(...resp.data)
    after = resp.paging?.cursors?.after && resp.paging?.next ? resp.paging.cursors.after : undefined
  } while (after)
  return forms
}

// Alle Leads eines Formulars, mit Pagination (per `after`-Cursor, wie leadtableFetch es
// für Leadtable-Seiten macht) und optionalem Zeitfilter sinceUnix (Unix-Timestamp), um bei
// wiederholten Sync-Läufen nicht jedes Mal die komplette Formularhistorie neu zu holen.
export async function fetchMetaLeadsForForm(
  formId: string,
  options?: { sinceUnix?: number },
  pageAccessToken?: string
): Promise<MetaLead[]> {
  const leads: MetaLead[] = []
  let after: string | undefined

  do {
    const params: Record<string, string | number> = {
      fields: LEAD_FIELDS,
      limit: 100,
    }
    // `since` ignoriert der leads-Endpunkt (geprüft 02.10.2026) - nur `filtering` wirkt.
    if (options?.sinceUnix)
      params.filtering = JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: options.sinceUnix }])
    if (after) params.after = after

    const resp = await metaGraphFetch<{ data: MetaLead[]; paging?: MetaPaging }>(
      `/${formId}/leads`,
      params,
      pageAccessToken
    )
    leads.push(...resp.data)
    after = resp.paging?.cursors?.after && resp.paging?.next ? resp.paging.cursors.after : undefined
  } while (after)

  return leads
}

// Alle Lead-Formulare aller dem Systemnutzer zugewiesenen Seiten mit Name, Status und
// Seiten-Token (Paket 80: Auswahl für Kanzlei-Kampagnen). Formulare von Seiten, die dem
// Systemnutzer nicht freigegeben sind, fehlen hier - deren Leads kommen nicht an.
export interface MetaFormInfo {
  name: string
  status: string | null
  pageId: string
  pageName: string
  accessToken: string
}

export async function fetchFormDirectory(): Promise<Map<string, MetaFormInfo>> {
  const pages = await fetchMetaPages()
  const map = new Map<string, MetaFormInfo>()

  for (const page of pages) {
    if (!page.access_token) continue
    try {
      const forms = await fetchMetaLeadForms(page.id, page.access_token)
      for (const form of forms) {
        map.set(form.id, { name: form.name, status: form.status ?? null, pageId: page.id, pageName: page.name, accessToken: page.access_token })
      }
    } catch (err) {
      console.warn(
        `  [Warnung] Formulare der Seite "${page.name}" konnten nicht geladen werden: ${
          err instanceof Error ? err.message : String(err)
        }`
      )
    }
  }

  return map
}

// Baut einmalig eine Formular-ID -> Seiten-Token-Zuordnung über ALLE dem Systemnutzer
// zugewiesenen Seiten auf. Kampagnen speichern aktuell nur die Formular-ID (nicht die
// Seiten-ID), daher lässt sich der passende Page-Access-Token nicht direkt ableiten -
// wird u.a. vom Sync-Skript einmal pro Lauf genutzt (siehe scripts/meta-leads-sync.ts),
// statt bei jeder Kampagne einzeln zu raten oder zu scheitern.
export async function buildFormToPageAccessTokenMap(): Promise<Map<string, string>> {
  const directory = await fetchFormDirectory()
  return new Map([...directory].map(([id, f]) => [id, f.accessToken]))
}

// Wandelt Metas field_data-Array (Frage-Key + Antwort-Werte) in eine flache
// Record<string, string> um - nutzt jeweils den ersten Wert (Meta-Formularfragen sind
// praktisch immer single-value; Mehrfachauswahl kommt bei Lead Ads nicht vor). Wird
// sowohl für die KI-Zusatzfelder-Extraktion (als modifiedData-Ersatz, siehe
// leadtable-sync-shared.ts) als auch zum Herauslesen von Name/E-Mail/Telefon genutzt.
export function metaFieldDataToRecord(fieldData: MetaLeadFieldData[]): Record<string, string> {
  const record: Record<string, string> = {}
  for (const field of fieldData) {
    const value = field.values?.[0]
    if (typeof value === "string" && value.trim() !== "") {
      record[field.name] = value.trim()
    }
  }
  return record
}

// Ersatz-Erkennung von Name/E-Mail/Telefon, falls ein Formular (noch) keine Zuordnung
// hat (lead-form-mapping.ts). Die Keys sind NICHT bei allen Formularen gleich -
// deutschsprachige Formulare nutzen z.B. "e-mail-adresse"/"telefonnummer" (geprüft
// 02.10.2026; vorher wurden solche Leads als "ohne E-Mail" übersprungen).
const NAME_KEYS = ["full_name", "vollständiger_name", "name"]
const EMAIL_KEYS = ["email", "e-mail-adresse", "e-mail", "email-adresse"]
const PHONE_KEYS = ["phone_number", "telefonnummer", "phone", "handynummer"]

function firstMatchingValue(record: Record<string, string>, keys: string[]): string | null {
  for (const key of keys) {
    if (record[key]) return record[key]
  }
  return null
}

export function extractMetaContactFields(fieldData: MetaLeadFieldData[]): {
  name: string | null
  email: string | null
  phone: string | null
  record: Record<string, string>
} {
  const record = metaFieldDataToRecord(fieldData)
  return {
    name: firstMatchingValue(record, NAME_KEYS),
    email: firstMatchingValue(record, EMAIL_KEYS),
    phone: firstMatchingValue(record, PHONE_KEYS),
    record,
  }
}

// DELETE-Variante - genutzt, um einen offenen Test-Lead zu entfernen (siehe
// createMetaTestLead: Meta erlaubt immer nur EINEN offenen Test-Lead pro Formular
// gleichzeitig, ein zweiter POST /test_leads scheitert sonst mit Fehler #1892058).
async function metaGraphDelete(path: string, accessToken: string): Promise<void> {
  const url = new URL(`${GRAPH_BASE_URL}${path}`)
  url.searchParams.set("access_token", accessToken)

  const response = await fetch(url, { method: "DELETE" })

  if (!response.ok) {
    throw new Error(`Meta-Graph-API-Fehler (${response.status}) bei ${path}: ${redactAccessTokens(await response.text())}`)
  }
}

// Fordert bei Meta einen Test-Lead für ein Formular an (Platzhalter-Antworten, kein
// echtes Anzeigenbudget nötig) - Pendant zum "Test Form"-Button im Ads Manager bzw. zum
// offiziellen Lead-Ads-Testing-Tool (developers.facebook.com/tools/lead-ads-testing),
// hier direkt aus der Kampagnen-Einrichtung nutzbar. Braucht den Page-Access-Token
// derselben Seite wie leadgen_forms/leads (siehe metaGraphFetch-Kommentar).
//
// Vorab-Aufräumen eines evtl. noch offenen Test-Leads, aber NICHT blockierend (Stand
// 14.09.2026, zweiter Anlauf): Der erste Versuch (bis 14.09.2026) hat das Löschen
// blockierend gemacht - ein einzelner fehlgeschlagener Meta-seitiger Lösch-Versuch
// ("Could Not Delete Lead", Subcode 1892035) hat dann das gesamte Anfordern verhindert.
// Jetzt wird der Lösch-Versuch in try/catch gekapselt: schlägt er fehl, wird das nur
// geloggt, und trotzdem weiter versucht, einen neuen Test-Lead anzufordern - klappt das
// (weil der alte doch weg war oder Meta es diesmal zulässt), super; klappt es nicht,
// bekommt requestMetaTestLeadAction wie gehabt Metas eigene, klare Fehlermeldung #1892058
// "Test-Lead ist für dieses Formular bereits vorhanden" zum Durchreichen an die UI - der
// Nutzer muss dann in dem seltenen Fall nur noch EINMAL manuell über Metas
// Lead-Ads-Testing-Tool aufräumen, statt das bei jedem Anfordern zu tun.
export async function createMetaTestLead(formId: string, pageAccessToken: string): Promise<{ id: string }> {
  try {
    const existing = await metaGraphFetch<{ data: { id: string }[] }>(`/${formId}/test_leads`, undefined, pageAccessToken)
    for (const lead of existing.data) {
      await metaGraphDelete(`/${lead.id}`, pageAccessToken)
    }
  } catch (err) {
    console.warn(
      `[meta-ads-client] Aufräumen des alten Test-Leads für Formular ${formId} fehlgeschlagen (nicht blockierend, wird trotzdem versucht): ${
        err instanceof Error ? err.message : String(err)
      }`
    )
  }

  return metaGraphPost<{ id: string }>(`/${formId}/test_leads`, undefined, pageAccessToken)
}

// Holt EINEN einzelnen Lead per ID - genutzt vom Echtzeit-Webhook (siehe
// src/app/api/webhooks/meta-leadgen/route.ts), der von Meta nur die leadgen_id
// zugeschickt bekommt (keine Formular-Antworten) und die vollen Daten separat
// nachladen muss. fetchMetaLeadsForForm (Liste + Pagination) wäre hier überdimensioniert
// für einen einzelnen bekannten Lead.
export async function fetchMetaLead(leadgenId: string, pageAccessToken: string): Promise<MetaLead> {
  return metaGraphFetch<MetaLead>(`/${leadgenId}`, { fields: LEAD_FIELDS }, pageAccessToken)
}

// Abonniert eine Seite für Leadgen-Webhooks (damit Meta uns aktiv benachrichtigt, sobald
// ein neuer Lead reinkommt, statt dass wir per Cron alle 30 Min. nachfragen müssen) -
// setzt voraus, dass die Facebook-App bereits im Meta-App-Dashboard für das Webhook-Feld
// "leadgen" konfiguriert ist (einmaliger manueller Schritt, nicht per API möglich). Wird
// von scripts/meta-subscribe-pages-to-webhook.ts einmalig für alle Seiten aufgerufen,
// statt das für jede der aktuell 54 Seiten einzeln im Business Manager anzuklicken.
export async function subscribePageToLeadgenWebhook(pageId: string, pageAccessToken: string): Promise<void> {
  await metaGraphPost(`/${pageId}/subscribed_apps`, { subscribed_fields: "leadgen" }, pageAccessToken)
}

// Seite eines Formulars für den Leadgen-Webhook anmelden, falls noch nicht geschehen
// (Paket 81): Neu freigegebene Kundenseiten fehlen sonst - Leads kommen dann nur über den
// 30-Minuten-Abgleich, Testleads werden nie bestätigt. null = angemeldet, sonst der Grund.
export async function ensureLeadgenSubscription(form: Pick<MetaFormInfo, "pageId" | "pageName" | "accessToken">): Promise<string | null> {
  try {
    const subs = await metaGraphFetch<{ data: { subscribed_fields?: string[] }[] }>(`/${form.pageId}/subscribed_apps`, undefined, form.accessToken)
    if (subs.data.some((a) => a.subscribed_fields?.includes("leadgen"))) return null
    await subscribePageToLeadgenWebhook(form.pageId, form.accessToken)
    return null
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return /administrative permission|\(#200\)/i.test(message)
      ? `Die Facebook-Seite „${form.pageName}“ ließ sich nicht für Echtzeit-Leads anmelden: Dem Meta-Systemnutzer fehlen Admin-Rechte auf der Seite. Leads kommen trotzdem alle 30 Minuten, Testleads werden aber nicht bestätigt.`
      : `Die Facebook-Seite „${form.pageName}“ ließ sich nicht für Echtzeit-Leads anmelden: ${message}`
  }
}
