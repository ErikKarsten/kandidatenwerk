// Tagesbericht der KI-Anrufe (Paket 120, Wunsch Noah 02.12.2026): werktags um 19 Uhr deutscher
// Zeit eine Mail mit allen Anrufen des Tages - Gespräche nach Ergebnis, wer nicht erreicht wurde
// (und bei wem der Bot nach dem dritten Versuch aufhört) und wie viele noch warten.
// Empfänger: die prüfende Person (agency_settings.ki_pruefer_id) und wer den Bot laufen lässt
// (Inhaber des API-Schlüssels, ki_anrufe.geholt_von). Ohne Anrufe am Tag: keine Mail.
// Läuft stündlich (custom-worker.ts -> /api/cron/ki-tagesbericht) und verschickt nur um 19 Uhr.
import type { SupabaseClient } from "@supabase/supabase-js"
import { sendEmail } from "@/lib/brevo-mail"
import { emailButton, renderEmailLayout } from "@/lib/email-layout"
import { APP_BASE_URL } from "@/lib/app-url"
import { MAX_NICHT_ERREICHT, pruefendePerson } from "@/lib/ki-anrufe"
import { berlinDatum, dauerText, ergebnisLabel, istGespraech, kennzahlen, type AnrufZeileListe } from "@/lib/bewerbertelefonie"

export const BERICHT_STUNDE = 19

export interface TagesberichtZeile extends AnrufZeileListe {
  name: string
  // Versuche ohne Erfolg bei dieser Person insgesamt (alle Tage)
  ohneErfolgGesamt: number
}

export interface KiTagesberichtResult {
  anrufe: number
  mailsSent: number
  skipped?: string
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function berlinStunde(now: Date): { tag: string; stunde: number } {
  const teile = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", hour12: false }).formatToParts(now)
  return { tag: teile.find((t) => t.type === "weekday")?.value ?? "", stunde: Number(teile.find((t) => t.type === "hour")?.value) }
}

function abschnitt(titel: string, zeilen: string[]): string {
  if (!zeilen.length) return ""
  return `<h3 style="margin:20px 0 8px;font-size:14px;color:#111827">${titel} (${zeilen.length})</h3><ul style="padding-left:18px;margin:0">${zeilen.join("")}</ul>`
}

export function buildTagesberichtHtml(zeilen: TagesberichtZeile[], datum: string, warteschlange: number | null): string {
  const k = kennzahlen(zeilen, { from: datum, to: datum })
  const link = (z: TagesberichtZeile, text: string) => `<a href="${APP_BASE_URL}/dashboard/bewerbertelefonie/${z.id}" style="color:#1e56a0;text-decoration:none;font-weight:500">${escapeHtml(text)}</a>`
  const kandidat = (z: TagesberichtZeile) => `<a href="${APP_BASE_URL}/dashboard/candidates/${z.candidate_id}" style="color:#1e56a0;text-decoration:none;font-weight:500">${escapeHtml(z.name)}</a>`
  const zusatz = (text: string) => `<br><span style="font-size:12px;color:#6b7280">${escapeHtml(text)}</span>`
  const gespraech = (z: TagesberichtZeile) =>
    `<li style="margin-bottom:8px">${link(z, z.name)} · ${dauerText(z.dauer_sekunden)}${z.zusammenfassung ? zusatz(z.zusammenfassung.slice(0, 220)) : ""}</li>`
  const nach = (...e: string[]) => zeilen.filter((z) => z.ergebnis && e.includes(z.ergebnis) && istGespraech(z))

  // Nicht erreicht: je Person nur der letzte Anruf des Tages.
  const ohne = new Map<string, TagesberichtZeile>()
  for (const z of zeilen) if (!istGespraech(z) && z.ergebnis !== "rueckruf") ohne.set(z.candidate_id, z)
  const nichtErreicht = [...ohne.values()].map((z) => {
    const schluss = z.ohneErfolgGesamt >= MAX_NICHT_ERREICHT
    return `<li style="margin-bottom:6px">${kandidat(z)} · ${ergebnisLabel(z.ergebnis)} · Versuch ${Math.min(z.ohneErfolgGesamt, MAX_NICHT_ERREICHT)}/${MAX_NICHT_ERREICHT}${schluss ? zusatz("Der Bot ruft nicht mehr an – bitte entscheiden, z. B. „2x nicht erreicht + Mail“.") : ""}</li>`
  })

  const kopf = `<p style="margin:0 0 12px;color:#374151;font-size:14px">${k.anrufe} Anrufe, davon ${k.gespraeche} Gespräche (${k.quote} %) mit ${k.minuten} Gesprächsminuten.${warteschlange != null ? ` Noch in der Warteschlange: ${warteschlange}.` : ""}</p>`
  const inhalt = [
    kopf,
    abschnitt("Profil aufgenommen → „In Prüfung“", nach("profil_aufgenommen", "nicht_auf_suche", "sonstiges").map(gespraech)),
    abschnitt("Möchte mit einer Kollegin sprechen (Aufgabe angelegt)", nach("mitarbeiter_gewuenscht").map(gespraech)),
    abschnitt("Kein Interesse → „Abgelehnt“", nach("kein_interesse", "do_not_call").map(gespraech)),
    abschnitt(
      "Rückruf vereinbart",
      zeilen.filter((z) => z.ergebnis === "rueckruf").map((z) => `<li style="margin-bottom:6px">${link(z, z.name)}${z.rueckruf_um ? ` · Bot ruft am ${new Date(z.rueckruf_um).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} wieder an` : ""}</li>`)
    ),
    abschnitt("Nicht erreicht", nichtErreicht),
    emailButton(`${APP_BASE_URL}/dashboard/bewerbertelefonie?von=${datum}&bis=${datum}`, "Alle Anrufe des Tages ansehen"),
  ].join("")
  const [y, m, d] = datum.split("-")
  return renderEmailLayout({ heading: `KI-Anrufe am ${d}.${m}.${y}`, contentHtml: inhalt })
}

export async function sendKiTagesbericht(db: SupabaseClient, now = new Date(), opts: { erzwingen?: boolean; warteschlange?: () => Promise<number> } = {}): Promise<KiTagesberichtResult> {
  const { tag, stunde } = berlinStunde(now)
  if (!opts.erzwingen && (tag === "Sat" || tag === "Sun")) return { anrufe: 0, mailsSent: 0, skipped: "Wochenende" }
  if (!opts.erzwingen && stunde !== BERICHT_STUNDE) return { anrufe: 0, mailsSent: 0, skipped: `erst um ${BERICHT_STUNDE} Uhr` }
  const datum = berlinDatum(now.toISOString())
  const { data, error } = await db
    .from("ki_anrufe")
    .select("id, candidate_id, versuch, geholt_am, beendet_am, ergebnis, dauer_sekunden, zusammenfassung, stimme, aufnahme_pfad, rueckruf_um, geholt_von, candidates(first_name, last_name)")
    .gte("geholt_am", new Date(now.getTime() - 26 * 3600_000).toISOString())
    .not("ergebnis", "is", null)
    .neq("ergebnis", "freigegeben")
    .order("geholt_am", { ascending: true })
  if (error) throw new Error(error.message)
  const heute = (data ?? []).filter((z) => berlinDatum(z.geholt_am as string) === datum)
  if (heute.length === 0) return { anrufe: 0, mailsSent: 0, skipped: "keine Anrufe heute" }

  const ids = [...new Set(heute.map((z) => z.candidate_id as string))]
  const { data: alle } = await db.from("ki_anrufe").select("candidate_id, ergebnis").in("candidate_id", ids)
  const ohneErfolg = new Map<string, number>()
  for (const a of alle ?? []) if (["nicht_erreicht", "voicemail", "fehler"].includes(a.ergebnis as string)) ohneErfolg.set(a.candidate_id as string, (ohneErfolg.get(a.candidate_id as string) ?? 0) + 1)
  const zeilen: TagesberichtZeile[] = heute.map((z) => {
    const c = (Array.isArray(z.candidates) ? z.candidates[0] : z.candidates) as { first_name: string | null; last_name: string | null } | null
    return { ...(z as unknown as AnrufZeileListe), name: `${c?.first_name ?? ""} ${c?.last_name ?? ""}`.trim() || "(ohne Namen)", ohneErfolgGesamt: ohneErfolg.get(z.candidate_id as string) ?? 0 }
  })

  const empfaengerIds = new Set<string>(heute.map((z) => z.geholt_von as string | null).filter((id): id is string => !!id))
  const pruefer = await pruefendePerson(db)
  if (pruefer) empfaengerIds.add(pruefer)
  const { data: profile } = empfaengerIds.size ? await db.from("profiles").select("id, email").in("id", [...empfaengerIds]) : { data: [] }
  const an: string[] = []
  for (const p of profile ?? []) {
    const email = (p.email as string | null) ?? (await db.auth.admin.getUserById(p.id as string)).data.user?.email ?? null
    if (email) an.push(email)
  }
  if (!an.length) return { anrufe: heute.length, mailsSent: 0, skipped: "Keine Empfänger-Adresse" }

  const warteschlange = opts.warteschlange ? await opts.warteschlange().catch(() => null) : null
  const k = kennzahlen(zeilen, { from: datum, to: datum })
  const subject = `KI-Anrufe heute: ${k.anrufe} Anrufe, ${k.gespraeche} Gespräche, ${k.profile} Profile`
  const gesendet = await sendEmail(an, subject, buildTagesberichtHtml(zeilen, datum, warteschlange))
  return { anrufe: heute.length, mailsSent: gesendet.length }
}
