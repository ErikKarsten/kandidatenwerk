import { NextResponse, type NextRequest } from "next/server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { metaConfigured } from "@/lib/meta-zentral"
import { leadWaechter, leadWaechterMelden } from "@/lib/cron/lead-waechter"
import { runTrackedCronJob } from "@/lib/cron/job-runs"
import { isCronAuthorized } from "@/lib/cron-auth"

const datum = (iso: string) => new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" })

// Aufgerufen vom Cloudflare Cron Trigger (custom-worker.ts, alle 30 Minuten), arbeitet aber
// nur einmal nachts um 2:30 UTC (Paket 125): ca. 370 Meta-Anfragen, daher nicht öfter und
// nicht zur selben Stunde wie der Lead-Abgleich (gerade Stunden). ?jetzt für Handstarts.
export async function POST(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const jetzt = new Date()
  if (!(jetzt.getUTCHours() === 2 && jetzt.getUTCMinutes() >= 30) && !request.nextUrl.searchParams.has("jetzt")) {
    return NextResponse.json({ skipped: "Nur nachts um 2:30 UTC." })
  }
  // Staging hat keinen Meta-Zugang - dann nicht als Fehler werten.
  if (!metaConfigured()) return NextResponse.json({ skipped: "Meta ist nicht eingerichtet." })

  const supabase = createSupabaseAdminClient()
  const result = await runTrackedCronJob(supabase, "lead-waechter", async () => {
    const r = await leadWaechter(supabase)
    await leadWaechterMelden(supabase, r)
    // errors: Grundlage für Fehlermeldung und Admin-Mail (job-runs.ts) - ohne Namen.
    const errors = [
      ...r.fehlend.map((f) => `Lead fehlt in Kandidatenwerk: Formular „${f.formName}“ (Seite ${f.pageName}), Eingang ${datum(f.eingang)} – ${f.grund}`),
      ...r.errors.map((e) => `Formular ${e.formId}: Leads nicht lesbar (${e.message.slice(0, 200)})`),
    ]
    return {
      result: { formulareGeprueft: r.formulareGeprueft, leadsGeprueft: r.leadsGeprueft, fehlend: r.fehlend.length, errors },
      ok: errors.length === 0,
    }
  })

  return NextResponse.json(result)
}
