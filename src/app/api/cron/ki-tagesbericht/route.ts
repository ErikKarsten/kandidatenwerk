import { NextResponse, type NextRequest } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { sendKiTagesbericht } from "@/lib/cron/ki-tagesbericht"
import { warteschlange } from "@/lib/ki-anrufe"
import { runTrackedCronJob } from "@/lib/cron/job-runs"
import { isCronAuthorized } from "@/lib/cron-auth"

// Aufgerufen vom Cloudflare Cron Trigger (custom-worker.ts, stündlich, Paket 120) – verschickt nur werktags um 19 Uhr deutscher Zeit.
export async function POST(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const supabase = createSupabaseAdminClient()
  const db = supabase as unknown as SupabaseClient
  const result = await runTrackedCronJob(supabase, "ki-tagesbericht", async () => {
    const r = await sendKiTagesbericht(db, new Date(), { warteschlange: async () => (await warteschlange(db)).length })
    return { result: r, ok: true }
  })
  return NextResponse.json(result)
}
