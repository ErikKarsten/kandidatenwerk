"use server"

// Ergebnis des Vorstellungsanrufs (Paket 128) - aus Matching → Vor Vermittlung und von der
// Kandidatenseite (Zuordnung). Logik in src/lib/vorstellung.ts.
import { revalidatePath } from "next/cache"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getStaffContext } from "@/lib/auth-guards"
import { vorstellungAbschliessen } from "@/lib/vorstellung"
import type { VorstellungErgebnis } from "@/lib/vorstellung-text"

const ERGEBNISSE: VorstellungErgebnis[] = ["interesse", "kein_interesse", "nicht_erreicht"]

export async function vorstellungErgebnisAction(
  assignmentId: string,
  ergebnis: VorstellungErgebnis
): Promise<{ error: string } | { versuche: number }> {
  if (!ERGEBNISSE.includes(ergebnis)) return { error: "Unbekanntes Ergebnis." }
  const supabase = await createSupabaseServerClient()
  const guard = await getStaffContext(supabase)
  if ("error" in guard) return guard

  const r = await vorstellungAbschliessen(supabase, guard.staff.userId, assignmentId, ergebnis)
  if ("error" in r) return r

  revalidatePath(`/dashboard/candidates/${r.candidateId}`)
  revalidatePath(`/dashboard/clients/${r.clientId}`)
  if (r.campaignId) revalidatePath(`/dashboard/campaigns/${r.campaignId}`)
  return { versuche: r.versuche }
}
