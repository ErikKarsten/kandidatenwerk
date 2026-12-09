import { NextResponse, type NextRequest } from "next/server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import type { SupabaseClient } from "@supabase/supabase-js"
import { runTrackedCronJob } from "@/lib/cron/job-runs"
import { isCronAuthorized } from "@/lib/cron-auth"
import { erstelleSystembericht, istLeer, systemberichtBetreff, systemberichtHtml } from "@/lib/cron/systembericht"
import { getAdminEmails } from "@/lib/get-admin-emails"
import { sendEmail } from "@/lib/brevo-mail"
import { APP_BASE_URL } from "@/lib/app-url"
import { isStaging } from "@/lib/mail-guard"

// Aufgerufen vom Cloudflare Cron Trigger (custom-worker.ts, alle 30 Minuten), arbeitet aber
// nur einmal am Tag um 6:30 UTC, nach den Tagesjobs von 6:00 (?jetzt für Handstarts).
// Paket 126: die eine tägliche Sammelmail für Cron-Fehler, verspätete Cron-Jobs und neue
// Dubletten. Auf Staging ohne Mail (dort scheitern die Abgleiche mit Meta/Kanzleistelle24
// mangels Zugang dauerhaft).
export async function POST(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const jetzt = new Date()
  if (!(jetzt.getUTCHours() === 6 && jetzt.getUTCMinutes() >= 30) && !request.nextUrl.searchParams.has("jetzt")) {
    return NextResponse.json({ skipped: "Nur morgens um 6:30 UTC." })
  }

  const supabase = createSupabaseAdminClient()
  const result = await runTrackedCronJob(supabase, "systembericht", async () => {
    const bericht = await erstelleSystembericht(supabase as unknown as SupabaseClient, jetzt)
    let gesendet = false
    if (!istLeer(bericht) && !isStaging()) {
      const an = await getAdminEmails(supabase)
      if (an.length > 0) gesendet = (await sendEmail(an, systemberichtBetreff(bericht), systemberichtHtml(bericht, APP_BASE_URL))).length > 0
    }
    return {
      result: {
        cronVerspaetet: bericht.cronVerspaetet.length,
        cronFehler: bericht.cronFehler.length,
        neueDubletten: bericht.neueDubletten,
        gesendet,
      },
      ok: true,
    }
  })

  return NextResponse.json(result)
}
