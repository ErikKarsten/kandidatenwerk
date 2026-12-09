// Protokolliert Cron-Läufe in cron_job_runs (Migration 20261002000000_cron_job_runs.sql)
// und legt fehlgeschlagene Läufe bei den Fehlermeldungen ab.
//
// Bewusst fehlertolerant: Protokoll und Fehlermeldung dürfen den eigentlichen Job nie
// scheitern lassen. Fehlt die Tabelle noch (Migration nicht eingespielt), wird nur
// gewarnt. Seit Paket 126 keine Mail mehr je Fehlschlag: die Admins bekommen die Fehler
// gesammelt einmal am Morgen im Systembericht (src/lib/cron/systembericht.ts).

import type { SupabaseClient } from "@supabase/supabase-js"
import { describeCronFailure, isTransientFailure, recordSystemReport, TRANSIENT_FAILURES_BEFORE_REPORT } from "@/lib/bug-reports/system-reports"
import type { Database } from "@/types/database"

const RETENTION_DAYS = 30

export type CronJobName = "run-automations" | "meta-leads-sync" | "sync-kanzleistelle" | "task-reminders" | "meta-campaigns-sync" | "close-meetings" | "sample-feed" | "cv-werdegang" | "matching" | "mail-zustellung" | "meta-zentral" | "meta-anzeigen" | "setting-bda" | "ki-pruefung" | "ki-tagesbericht" | "lead-waechter" | "systembericht"

export interface CronJobOutcome<T> {
  result: T
  // false, wenn der Job zwar durchlief, aber Fehler gemeldet hat (z.B. errors > 0)
  ok: boolean
}

// cron_job_runs ist (noch) nicht in src/types/database.ts generiert - daher ungetypter
// Zugriff nur für diese eine Tabelle.
function untyped(supabase: SupabaseClient<Database>): SupabaseClient {
  return supabase as unknown as SupabaseClient
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function runTrackedCronJob<T>(
  supabase: SupabaseClient<Database>,
  job: CronJobName,
  run: () => Promise<CronJobOutcome<T>>
): Promise<T> {
  const startedAt = new Date().toISOString()
  let outcome: CronJobOutcome<T> | null = null
  let thrown: unknown = null

  try {
    outcome = await run()
  } catch (err) {
    thrown = err
  }

  const ok = thrown === null && outcome !== null && outcome.ok
  await recordRun(supabase, job, {
    startedAt,
    ok,
    summary: outcome?.result ?? null,
    error: thrown !== null ? errorMessage(thrown) : null,
  })

  if (thrown !== null) throw thrown
  return outcome!.result
}

async function recordRun(
  supabase: SupabaseClient<Database>,
  job: CronJobName,
  run: { startedAt: string; ok: boolean; summary: unknown; error: string | null }
): Promise<void> {
  const db = untyped(supabase)
  try {
    const { error: insertError } = await db
      .from("cron_job_runs")
      .insert({ job, started_at: run.startedAt, ok: run.ok, summary: run.summary, error: run.error })
    if (insertError) {
      console.warn(`[cron-monitor] Protokoll für ${job} nicht geschrieben: ${insertError.message}`)
      return
    }

    const retentionCutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 3600 * 1000).toISOString()
    await db.from("cron_job_runs").delete().eq("job", job).lt("started_at", retentionCutoff)

    if (!run.ok) {
      const description = describeCronFailure(run.error, run.summary)
      // Kurze Störung eines fremden Dienstes (Paket 106): nur protokollieren, solange
      // nicht mehrere Läufe in Folge daran scheitern.
      if (isTransientFailure(description) && !(await failedInARow(db, job, TRANSIENT_FAILURES_BEFORE_REPORT))) {
        console.warn(`[cron-monitor] ${job}: vorübergehende Störung, nächster Lauf holt nach - ${description.slice(0, 300)}`)
        return
      }
      // Fehlschlag als System-Eintrag bei den Fehlermeldungen (T-67); weitere
      // Fehlschläge zählen dort nur hoch. Mail: täglicher Systembericht (Paket 126).
      await recordSystemReport(db, {
        sourceKey: `cron:${job}`,
        title: `Cronjob „${job}“ schlägt fehl`,
        description,
      })
    }
  } catch (err) {
    console.warn(`[cron-monitor] Protokoll/Fehlermeldung für ${job} fehlgeschlagen: ${errorMessage(err)}`)
  }
}

// true, wenn die letzten `count` Läufe des Jobs (inklusive des gerade protokollierten)
// alle fehlgeschlagen sind.
async function failedInARow(db: SupabaseClient, job: CronJobName, count: number): Promise<boolean> {
  const { data } = await db.from("cron_job_runs").select("ok").eq("job", job).order("started_at", { ascending: false }).limit(count)
  return (data ?? []).length === count && (data ?? []).every((r) => r.ok === false)
}
