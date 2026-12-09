// Täglicher Cron-Wächter (.github/workflows/cron-health.yml): prüft in cron_job_runs,
// ob die Cloudflare-Crons überhaupt laufen, und schickt sonst eine Mail an alle
// Agentur-Admins. Läuft bewusst außerhalb von Cloudflare, damit auch auffällt, wenn die
// Cron Trigger im Worker komplett ausfallen (dann schreibt der Worker selbst ja nichts
// mehr). Fehler einzelner Jobs meldet der Systembericht (Paket 126).
//
// Exit-Code 1 nur, wenn das Skript selbst scheitert (z. B. Datenbank nicht erreichbar).
//
// Usage:
//   npx tsx scripts/check-cron-health.ts             (prüft, verschickt bei Problemen eine Mail)
//   npx tsx scripts/check-cron-health.ts --dry-run   (zeigt nur das Ergebnis, keine Mail)

import path from "node:path"
import { fileURLToPath } from "node:url"
import dotenv from "dotenv"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "../src/types/database"
import { sendEmail } from "../src/lib/brevo-mail"
import { getAdminEmails } from "../src/lib/get-admin-emails"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(__dirname, "../.env.local") })

// Seit Paket 126 prüft der tägliche Systembericht (Cloudflare, 6:30 UTC) alle Cron-Jobs
// und schickt die eine Morgen-Mail. Hier nur noch die Notbremse von außen: laufen die
// Cloudflare-Crons überhaupt (run-automations, alle 5 Min., auch fehlgeschlagene Läufe
// zählen) und kam der Systembericht zuletzt durch? Sonst Mail an die Admins.
const PRUEFUNGEN: { job: string; maxAlterMinuten: number; nurErfolgreich: boolean }[] = [
  { job: "run-automations", maxAlterMinuten: 60, nurErfolgreich: false },
  { job: "systembericht", maxAlterMinuten: 30 * 60, nurErfolgreich: true },
]

async function main() {
  const dryRun = process.argv.includes("--dry-run")
  const supabase = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SECRET_KEY!
  )
  // cron_job_runs ist (noch) nicht in database.ts generiert
  const db = supabase as unknown as SupabaseClient

  const problems: string[] = []
  for (const { job, maxAlterMinuten: maxAge, nurErfolgreich } of PRUEFUNGEN) {
    let query = db.from("cron_job_runs").select("started_at").eq("job", job)
    if (nurErfolgreich) query = query.eq("ok", true)
    const { data, error } = await query.order("started_at", { ascending: false }).limit(1).maybeSingle()
    if (error) throw new Error(`cron_job_runs nicht lesbar: ${error.message}`)
    // Gerade erst eingeführter Job ohne jeden Lauf (z. B. direkt nach dem Deploy): kein
    // Alarm - sonst Fehlalarm wie am 08.12. beim Lead-Wächter.
    if (!data) {
      const { count } = await db.from("cron_job_runs").select("id", { count: "exact", head: true }).eq("job", job)
      if (!count) {
        console.log(`${job}: noch kein Lauf protokolliert - übersprungen.`)
        continue
      }
    }

    const lastOk = data?.started_at as string | undefined
    const ageMinutes = lastOk ? Math.round((Date.now() - new Date(lastOk).getTime()) / 60000) : null
    const was = nurErfolgreich ? "erfolgreich" : "gelaufen"
    const status = ageMinutes === null ? `nie ${was}` : `zuletzt ${was} vor ${ageMinutes} Min.`
    console.log(`${job}: ${status} (Grenze ${maxAge} Min.)`)
    if (ageMinutes === null || ageMinutes > maxAge) problems.push(`${job}: ${status} (erwartet höchstens ${maxAge} Min.)`)
  }

  if (problems.length === 0) {
    console.log("Alle Cron-Jobs laufen.")
    return
  }

  if (dryRun) {
    console.log("\n[DRY-RUN] Würde Admins benachrichtigen:\n" + problems.join("\n"))
  } else {
    const recipients = await getAdminEmails(supabase)
    if (recipients.length > 0) {
      await sendEmail(
        recipients,
        "Kandidatenwerk: Cron-Jobs stehen",
        `<p>Der tägliche Cron-Wächter (GitHub) hat Probleme gefunden – vermutlich laufen die Cloudflare-Crons nicht, dann kommt auch kein Systembericht:</p><ul>${problems
          .map((p) => `<li>${p}</li>`)
          .join("")}</ul><p>Prüfen mit <code>npx wrangler tail kandidatenwerk</code> bzw. im Cloudflare-Dashboard unter Workers → kandidatenwerk → Logs.</p>`
      )
    }
  }
  // Kein Exit-Code 1 mehr (Paket 126): sonst kam zusätzlich die GitHub-Mail über den
  // fehlgeschlagenen Workflow. Nur echte Ausfälle des Skripts (catch unten) schlagen fehl.
}

main().catch((err) => {
  console.error("FATALER FEHLER:", err instanceof Error ? err.message : err)
  process.exit(1)
})
