// Täglicher Systembericht (Paket 126): EINE Mail am Morgen an die Agentur-Admins statt
// einzelner Mails je Cron-Fehler, Cron-Wächter und Dublettenprüfung (bis 08.12. kamen
// dafür bis zu vier Mails am Tag, teils doppelt über GitHub). Enthält:
//   - Cron-Jobs, die zuletzt nicht rechtzeitig erfolgreich liefen (vorher Cron-Wächter)
//   - Cron-Jobs mit Fehlern in den letzten 24 Stunden (Fehlermeldungen, Quelle "cron:")
//   - neue Dubletten-Verdachtsfälle (vorher GitHub-Action duplicate-check)
// Ist nichts zu melden, geht keine Mail raus. Einzelheiten stehen weiter unter
// Fehlermeldungen in Kandidatenwerk.
import type { SupabaseClient } from "@supabase/supabase-js"
import { runDuplicateDetection } from "@/lib/duplicates"

// Spätester akzeptabler letzter Erfolg je Job (großzügig über dem jeweiligen Takt). Der
// Bericht läuft täglich 6:30 UTC, nach den Tagesjobs von 6:00.
export const MAX_ALTER_MINUTEN: Record<string, number> = {
  "run-automations": 30, // alle 5 Min.
  "meta-leads-sync": 300, // alle 2 Std. (Paket 108)
  "meta-zentral": 90, // alle 30 Min. (Paket 108)
  "meta-anzeigen": 1800, // täglich 06:00 UTC (Paket 108)
  "setting-bda": 30, // alle 5 Min. (Paket 113)
  "sync-kanzleistelle": 180, // stündlich
  "meta-campaigns-sync": 180, // stündlich
  "sample-feed": 180, // stündlich (Paket 76)
  "cv-werdegang": 30, // alle 5 Min. (Paket 83)
  "task-reminders": 1800, // täglich 06:00 UTC
  "ki-tagesbericht": 180, // stündlich (Paket 120)
  "ki-pruefung": 1800, // täglich 06:00 UTC (Paket 118)
  "lead-waechter": 1800, // täglich 02:30 UTC (Paket 125)
}

const OFFENE_STATUS = ["neu", "in_pruefung", "freigegeben"]

export interface CronFehler {
  titel: string
  anzahl: number
  zuletzt: string
  beschreibung: string
}

export interface Systembericht {
  cronVerspaetet: string[]
  cronFehler: CronFehler[]
  neueDubletten: { kunden: number; kandidaten: number }
}

export function istLeer(b: Systembericht): boolean {
  return b.cronVerspaetet.length === 0 && b.cronFehler.length === 0 && b.neueDubletten.kunden + b.neueDubletten.kandidaten === 0
}

export async function verspaeteteCronJobs(db: SupabaseClient, jetzt = new Date()): Promise<string[]> {
  const probleme: string[] = []
  for (const [job, maxAlter] of Object.entries(MAX_ALTER_MINUTEN)) {
    const { data, error } = await db
      .from("cron_job_runs")
      .select("started_at")
      .eq("job", job)
      .eq("ok", true)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) throw new Error(`cron_job_runs nicht lesbar: ${error.message}`)
    const zuletzt = data?.started_at as string | undefined
    const alter = zuletzt ? Math.round((jetzt.getTime() - new Date(zuletzt).getTime()) / 60000) : null
    if (alter === null) probleme.push(`${job}: noch nie erfolgreich gelaufen`)
    else if (alter > maxAlter) probleme.push(`${job}: zuletzt erfolgreich vor ${formatDauer(alter)} (erwartet höchstens ${formatDauer(maxAlter)})`)
  }
  return probleme
}

// Offene Fehlermeldungen fehlgeschlagener Cron-Jobs, die in den letzten 24 Stunden
// (wieder) aufgetreten sind - ein Dauerfehler steht so jeden Morgen einmal im Bericht.
export async function cronFehlerSeit(db: SupabaseClient, seit: Date): Promise<CronFehler[]> {
  const { data, error } = await db
    .from("bug_reports")
    .select("title, description, occurrences, last_seen_at")
    .eq("source", "system")
    .like("source_key", "cron:%")
    .in("status", OFFENE_STATUS)
    .gte("last_seen_at", seit.toISOString())
    .order("last_seen_at", { ascending: false })
  if (error) throw new Error(`Fehlermeldungen nicht lesbar: ${error.message}`)
  return (data ?? []).map((r) => ({
    titel: r.title as string,
    anzahl: (r.occurrences as number | null) ?? 1,
    zuletzt: r.last_seen_at as string,
    beschreibung: ((r.description as string | null) ?? "").slice(0, 1500),
  }))
}

export async function erstelleSystembericht(db: SupabaseClient, jetzt = new Date()): Promise<Systembericht> {
  const [cronVerspaetet, cronFehler, dubletten] = await Promise.all([
    verspaeteteCronJobs(db, jetzt),
    cronFehlerSeit(db, new Date(jetzt.getTime() - 24 * 3600 * 1000)),
    runDuplicateDetection(db),
  ])
  const kunden = dubletten.newCases.filter((c) => c.kind === "kunde").length
  return { cronVerspaetet, cronFehler, neueDubletten: { kunden, kandidaten: dubletten.newCases.length - kunden } }
}

function formatDauer(minuten: number): string {
  if (minuten < 120) return `${minuten} Min.`
  if (minuten < 48 * 60) return `${Math.round(minuten / 60)} Std.`
  return `${Math.round(minuten / 1440)} Tagen`
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

export function systemberichtBetreff(b: Systembericht): string {
  const teile: string[] = []
  const cron = b.cronFehler.length + b.cronVerspaetet.length
  if (cron > 0) teile.push(`${cron} Cron-Hinweis${cron === 1 ? "" : "e"}`)
  const dub = b.neueDubletten.kunden + b.neueDubletten.kandidaten
  if (dub > 0) teile.push(`${dub} neue Dublette${dub === 1 ? "" : "n"}`)
  return `Kandidatenwerk-Systembericht: ${teile.join(", ")}`
}

export function systemberichtHtml(b: Systembericht, appUrl: string): string {
  const teile: string[] = []
  const zeit = (iso: string) => new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" })
  if (b.cronFehler.length > 0) {
    teile.push(
      `<h3 style="margin:16px 0 4px">Fehlgeschlagene Cron-Jobs (letzte 24 Stunden)</h3>` +
        b.cronFehler
          .map(
            (f) =>
              `<p style="margin:8px 0 2px"><strong>${escapeHtml(f.titel)}</strong> – zuletzt ${zeit(f.zuletzt)}, bisher ${f.anzahl}× aufgetreten</p>` +
              `<pre style="white-space:pre-wrap;font-size:12px;background:#f3f4f6;padding:8px;margin:0">${escapeHtml(f.beschreibung)}</pre>`
          )
          .join("")
    )
  }
  if (b.cronVerspaetet.length > 0) {
    teile.push(
      `<h3 style="margin:16px 0 4px">Cron-Jobs ohne rechtzeitigen Erfolg</h3><ul>${b.cronVerspaetet.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`
    )
  }
  const dub = b.neueDubletten.kunden + b.neueDubletten.kandidaten
  if (dub > 0) {
    teile.push(
      `<h3 style="margin:16px 0 4px">Neue Dubletten-Verdachtsfälle</h3><p>${b.neueDubletten.kunden} Kundendublette(n), ${b.neueDubletten.kandidaten} Kandidatendublette(n). <a href="${appUrl}/dashboard/fehlermeldungen?bereich=dubletten">In Kandidatenwerk prüfen</a> – dort zusammenführen oder ignorieren.</p>`
    )
  }
  return `<p>Guten Morgen, das ist der tägliche Systembericht von Kandidatenwerk.</p>${teile.join("")}
<p style="margin-top:16px">Alle Einträge stehen unter <a href="${appUrl}/dashboard/fehlermeldungen">Fehlermeldungen</a>. Dieser Bericht kommt höchstens einmal am Tag und nur, wenn es etwas zu melden gibt.</p>`
}
