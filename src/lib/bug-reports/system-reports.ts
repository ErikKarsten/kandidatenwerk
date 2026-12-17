// Fehlermeldungen vom System (Paket 14, T-67): z.B. fehlgeschlagene Cronjobs laufen bei
// den Fehlermeldungen auf. Gleiche Fehler (source_key) werden zusammengefasst, solange
// der Eintrag offen ist - Zähler/letzter Zeitpunkt statt bei jedem Lauf ein neuer
// Eintrag. Erst wenn der Eintrag erledigt/abgelehnt ist, öffnet ein neuer Fehler wieder
// einen neuen Eintrag.
import type { SupabaseClient } from "@supabase/supabase-js"

const OPEN_STATUSES = ["neu", "in_pruefung", "freigegeben"]

export async function recordSystemReport(
  db: SupabaseClient,
  report: { sourceKey: string; title: string; description: string }
): Promise<{ created: boolean; id: string | null }> {
  const now = new Date().toISOString()
  const description = report.description.slice(0, 4000) || "(keine Details)"
  const { data: existing } = await db
    .from("bug_reports")
    .select("id, occurrences")
    .eq("source_key", report.sourceKey)
    .in("status", OPEN_STATUSES)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()

  if (existing) {
    await db
      .from("bug_reports")
      .update({ occurrences: (existing.occurrences as number) + 1, last_seen_at: now, description })
      .eq("id", existing.id)
    return { created: false, id: existing.id as string }
  }

  const { data: agency } = await db.from("agencies").select("id").limit(1).maybeSingle()
  const { data, error } = await db
    .from("bug_reports")
    .insert({
      agency_id: agency?.id ?? null,
      reporter_id: null,
      reporter_role: "system",
      source: "system",
      source_key: report.sourceKey,
      title: report.title.slice(0, 150),
      description,
      status: "neu",
      last_seen_at: now,
    })
    .select("id")
    .single()
  if (error) throw new Error(error.message)
  return { created: true, id: data.id as string }
}

// Kurzfassung eines Cron-Ergebnisses für die Fehlermeldung (Fehlertexte, gleiche
// zusammengefasst).
export function describeCronFailure(error: string | null, summary: unknown): string {
  if (error) return error
  const errors = (summary as { errors?: unknown[] } | null)?.errors ?? []
  if (errors.length === 0) return JSON.stringify(summary ?? {}).slice(0, 2000)
  const counts = new Map<string, number>()
  for (const e of errors) {
    const msg = typeof e === "string" ? e : String((e as { message?: string })?.message ?? JSON.stringify(e))
    const key = msg.replace(/\d{6,}/g, "…")
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts].map(([msg, n]) => `${n}× ${msg}`).join("\n")
}

// Vorübergehende Störungen fremder Dienste (Paket 106): Meta-Aufruflimit, Überlastung,
// Zeitüberschreitung, Serverfehler. Der nächste Lauf holt das Verpasste nach - gemeldet
// wird erst, wenn die Störung TRANSIENT_FAILURES_BEFORE_REPORT Läufe in Folge anhält.
export const TRANSIENT_FAILURES_BEFORE_REPORT = 3

const TRANSIENT_PATTERNS = [
  /request limit/i,
  /too ?many ?(requests|calls)/i,
  /"is_transient":\s*true/,
  /"code":\s*(4|17|32|613|80004)\b/,
  /\((429|5\d\d)\)/,
  /\b(429|5\d\d):/,
  // Paket 135: "Brevo 429 bei /smtp/statistics/events: …"
  /\b(429|5\d\d) bei /,
  /try again later/i,
  // Paket 126: Meta meldet kurze Ausfälle auch als code 2 / "Service temporarily
  // unavailable" mit is_transient false (meta-zentral, 20.11. und 09.12.).
  /temporarily unavailable/i,
  /"code":\s*2\b/,
  /timed? ?out|timeout/i,
]

// true, wenn jede einzelne Fehlerzeile nach vorübergehender Störung aussieht.
export function isTransientFailure(description: string): boolean {
  const lines = description.split("\n").map((l) => l.trim()).filter(Boolean)
  return lines.length > 0 && lines.every((line) => TRANSIENT_PATTERNS.some((p) => p.test(line)))
}
