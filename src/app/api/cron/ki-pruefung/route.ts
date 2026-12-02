import { NextResponse, type NextRequest } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { sendKiPruefung } from "@/lib/cron/ki-pruefung"
import { runTrackedCronJob } from "@/lib/cron/job-runs"
import { isCronAuthorized } from "@/lib/cron-auth"

// Aufgerufen vom Cloudflare Cron Trigger (custom-worker.ts, täglich 06:00 UTC, Paket 118).
export async function POST(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const supabase = createSupabaseAdminClient()
  const result = await runTrackedCronJob(supabase, "ki-pruefung", async () => {
    const r = await sendKiPruefung(supabase as unknown as SupabaseClient)
    return { result: r, ok: true }
  })
  return NextResponse.json(result)
}
