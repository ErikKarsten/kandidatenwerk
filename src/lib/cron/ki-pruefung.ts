// Tägliche Liste "in Prüfung" (Paket 118, Wunsch Noah 02.12.2026): Der Telefon-Bot setzt
// Bewerber nach dem Gespräch auf "in Prüfung", nicht auf "vorqualifiziert". Die prüfende
// Person (agency_settings.ki_pruefer_id, sonst alle Admins) bekommt werktags morgens EINE
// Mail mit allen Kandidaten, die auf Prüfung warten. Nichts zu prüfen: keine Mail.
// Läuft per Cloudflare Cron Trigger (custom-worker.ts -> /api/cron/ki-pruefung, 06:00 UTC).
import type { SupabaseClient } from "@supabase/supabase-js"
import { sendEmail } from "@/lib/brevo-mail"
import { emailButton, renderEmailLayout } from "@/lib/email-layout"
import { APP_BASE_URL } from "@/lib/app-url"
import { SAMPLE_TAG } from "@/lib/candidate-tags"
import { berufsbildLabel } from "@/lib/berufsbild"
import { pruefendePerson } from "@/lib/ki-anrufe"

export interface PruefKandidat {
  id: string
  name: string
  berufsbild: string | null
  // Seit wann "in Prüfung" (ISO), falls im Verlauf zu finden
  seit: string | null
  kiAnruf: boolean
}

export interface KiPruefungResult {
  kandidaten: number
  mailsSent: number
  skipped?: string
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function datum(iso: string): string {
  return new Date(iso).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" })
}

export const PRUEF_LINK = `${APP_BASE_URL}/dashboard/candidates?status=in_pruefung`

export function buildPruefungHtml(liste: PruefKandidat[]): string {
  const items = liste
    .map((k) => {
      const details = [k.berufsbild ? berufsbildLabel(k.berufsbild) : null, k.kiAnruf ? "KI-Anruf" : null, k.seit ? `seit ${datum(k.seit)}` : null].filter(Boolean).join(" · ")
      return `<li style="margin-bottom:8px"><a href="${APP_BASE_URL}/dashboard/candidates/${k.id}" style="color:#1e56a0;text-decoration:none;font-weight:500">${escapeHtml(k.name)}</a>${details ? `<br><span style="font-size:12px;color:#6b7280">${escapeHtml(details)}</span>` : ""}</li>`
    })
    .join("")
  return renderEmailLayout({
    heading: liste.length === 1 ? "1 Kandidat wartet auf Prüfung" : `${liste.length} Kandidaten warten auf Prüfung`,
    contentHtml: `<p style="margin:0 0 12px;color:#374151;font-size:14px">Bitte Profil und Gesprächsnotiz prüfen und den Status setzen (z. B. „Vorqualifiziert“ oder „Abgelehnt“).</p><ul style="padding-left:18px;margin:0">${items}</ul>${emailButton(PRUEF_LINK, "Alle „In Prüfung“ öffnen")}`,
  })
}

function wochenende(now: Date): boolean {
  const tag = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", weekday: "short" }).format(now)
  return tag === "Sat" || tag === "Sun"
}

export async function kandidatenInPruefung(db: SupabaseClient): Promise<PruefKandidat[]> {
  const { data, error } = await db
    .from("candidates")
    .select("id, first_name, last_name, berufsbild, updated_at")
    .eq("status", "in_pruefung")
    .eq("is_demo", false)
    .not("tags", "cs", `{${SAMPLE_TAG}}`)
  if (error) throw new Error(error.message)
  const ids = (data ?? []).map((k) => k.id as string)
  if (ids.length === 0) return []
  const [{ data: wechsel }, { data: anrufe }] = await Promise.all([
    db.from("candidate_history").select("candidate_id, created_at").in("candidate_id", ids).eq("type", "status_change").like("content", "%→ in_pruefung"),
    db.from("ki_anrufe").select("candidate_id").in("candidate_id", ids).not("ergebnis", "is", null),
  ])
  const seit = new Map<string, string>()
  for (const w of wechsel ?? []) {
    const alt = seit.get(w.candidate_id as string)
    if (!alt || alt < (w.created_at as string)) seit.set(w.candidate_id as string, w.created_at as string)
  }
  const mitKi = new Set((anrufe ?? []).map((a) => a.candidate_id as string))
  return (data ?? [])
    .map((k) => ({
      id: k.id as string,
      name: `${k.first_name ?? ""} ${k.last_name ?? ""}`.trim() || "Ohne Namen",
      berufsbild: (k.berufsbild as string | null) ?? null,
      seit: seit.get(k.id as string) ?? null,
      kiAnruf: mitKi.has(k.id as string),
    }))
    // Am längsten wartende zuerst; ohne bekannten Zeitpunkt ans Ende.
    .sort((a, b) => (a.seit ?? "9999").localeCompare(b.seit ?? "9999"))
}

async function empfaenger(db: SupabaseClient): Promise<string[]> {
  const pruefer = await pruefendePerson(db)
  const query = pruefer
    ? db.from("profiles").select("id, email").eq("id", pruefer)
    : db.from("profiles").select("id, email").eq("role", "agency_admin")
  const { data } = await query
  const mails: string[] = []
  for (const p of data ?? []) {
    let email = (p.email as string | null) ?? null
    // profiles.email ist bei älteren Team-Profilen NULL - dann über die Auth-Admin-API.
    if (!email) email = (await db.auth.admin.getUserById(p.id as string)).data.user?.email ?? null
    if (email) mails.push(email)
  }
  return mails
}

export async function sendKiPruefung(db: SupabaseClient, now = new Date()): Promise<KiPruefungResult> {
  if (wochenende(now)) return { kandidaten: 0, mailsSent: 0, skipped: "Wochenende" }
  const liste = await kandidatenInPruefung(db)
  if (liste.length === 0) return { kandidaten: 0, mailsSent: 0 }
  const an = await empfaenger(db)
  if (an.length === 0) return { kandidaten: liste.length, mailsSent: 0, skipped: "Keine Empfänger-Adresse" }
  const subject = liste.length === 1 ? "1 Kandidat wartet auf Prüfung" : `${liste.length} Kandidaten warten auf Prüfung`
  const gesendet = await sendEmail(an, subject, buildPruefungHtml(liste))
  return { kandidaten: liste.length, mailsSent: gesendet.length }
}
