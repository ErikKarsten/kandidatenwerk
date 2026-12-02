// Anmeldung für /api/ki-anrufe (Paket 118): persönlicher API-Schlüssel wie bei der
// Claude-Schnittstelle (Einstellungen → Mein Konto → Claude-Zugang). Der Bot handelt im
// Namen der Person, der der Schlüssel gehört (Verlauf, Statusänderungen, Aufgaben).
import { NextResponse, type NextRequest } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { pruefeSchluessel, type ApiZugang } from "@/lib/claude-api/schluessel"
import { checkApiKeyFailureRateLimit } from "@/lib/ratelimit"

export async function kiZugang(request: NextRequest): Promise<{ db: SupabaseClient; zugang: ApiZugang } | NextResponse> {
  const db = createSupabaseAdminClient() as unknown as SupabaseClient
  const zugang = await pruefeSchluessel(db, request.headers.get("authorization"))
  if (zugang) return { db, zugang }
  if (!(await checkApiKeyFailureRateLimit(request.headers.get("cf-connecting-ip")))) {
    return NextResponse.json({ error: "Zu viele Fehlversuche. Bitte kurz warten." }, { status: 429 })
  }
  return NextResponse.json({ error: "API-Schlüssel fehlt, ist ungültig oder widerrufen." }, { status: 401 })
}
