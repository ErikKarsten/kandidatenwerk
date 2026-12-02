"use server"

// Starten / Pausieren der KI-Anrufe bei Bewerbern (Paket 121). Darf das ganze Team.
import { revalidatePath } from "next/cache"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getStaffContext } from "@/lib/auth-guards"

export async function kiTelefonieSteuern(eingabe: { aktiv: boolean; tageslimit: number | null }): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  const ctx = await getStaffContext(supabase)
  if ("error" in ctx) return ctx
  if (!ctx.staff.agencyId) return { error: "Eigene Agentur konnte nicht ermittelt werden." }
  const limit = eingabe.tageslimit
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 500)) return { error: "Tageslimit bitte zwischen 1 und 500 (oder leer lassen)." }
  const db = createSupabaseAdminClient()
  const { error } = await db
    .from("agency_settings")
    // ki_anrufe_* sind neuer als src/types/database.ts
    .update({ ki_anrufe_aktiv: eingabe.aktiv === true, ki_anrufe_tageslimit: limit, ki_anrufe_geaendert_von: ctx.staff.userId, ki_anrufe_geaendert_am: new Date().toISOString() } as never)
    .eq("agency_id", ctx.staff.agencyId)
  if (error) return { error: error.message }
  revalidatePath("/dashboard/bewerbertelefonie")
  return null
}
