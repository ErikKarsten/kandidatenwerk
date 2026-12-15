// Paket 134: Warnung bei Mehrfachbewerbung. Bewirbt sich jemand über eine zweite Kampagne
// (z. B. direkt beim Markenkunden und zusätzlich über Kanzleistelle24), entsteht bewusst ein
// zweiter Eintrag (Paket 122). Die Datenbankfunktion kandidat_dubletten findet zu einer Liste
// von Kandidaten alle anderen Einträge mit derselben E-Mail oder Telefonnummer - mit den
// Rechten der angemeldeten Person, also nur Einträge, die sie ohnehin sehen darf.
import type { SupabaseClient } from "@supabase/supabase-js"

export interface DublettenHinweis {
  otherId: string
  otherName: string
  gleich: string[]
  status: string
  createdAt: string
  kampagne: string | null
  kunde: string | null
  kundenmarke: boolean
  zuordnungen: string[]
}

interface Row {
  candidate_id: string
  other_id: string
  other_name: string | null
  gleich: string[] | null
  other_status: string | null
  other_created_at: string
  kampagne: string | null
  kampagne_kunde: string | null
  kundenmarke: boolean | null
  zuordnungen: string[] | null
}

// database.ts kennt keine Funktionen (Functions: Record<string, never>) - eng gefasster Cast.
type MitRpc = {
  rpc(fn: "kandidat_dubletten", args: { p_ids: string[] }): PromiseLike<{ data: Row[] | null; error: { message: string } | null }>
}

export async function ladeDublettenHinweise(supabase: unknown, ids: string[]): Promise<Map<string, DublettenHinweis[]>> {
  const result = new Map<string, DublettenHinweis[]>()
  if (ids.length === 0) return result
  const { data, error } = await (supabase as SupabaseClient & MitRpc).rpc("kandidat_dubletten", { p_ids: ids })
  // Die Warnung ist ein Zusatz - fällt sie aus, lädt die Seite trotzdem.
  if (error) {
    console.error("Dubletten-Hinweis konnte nicht geladen werden:", error.message)
    return result
  }
  for (const r of data ?? []) {
    const list = result.get(r.candidate_id) ?? []
    list.push({
      otherId: r.other_id,
      otherName: r.other_name?.trim() || "Ohne Namen",
      gleich: r.gleich ?? [],
      status: r.other_status ?? "",
      createdAt: r.other_created_at,
      kampagne: r.kampagne,
      kunde: r.kampagne_kunde,
      kundenmarke: !!r.kundenmarke,
      zuordnungen: r.zuordnungen ?? [],
    })
    result.set(r.candidate_id, list)
  }
  return result
}

// Kurz: bei welchem Kunden bzw. in welcher Kampagne der andere Eintrag steht.
export function dublettenOrt(h: Pick<DublettenHinweis, "kunde" | "kampagne" | "zuordnungen">): string {
  const kunden = [...new Set([h.kunde, ...h.zuordnungen].filter((k): k is string => !!k))]
  if (kunden.length > 0) return kunden.join(", ")
  if (h.kampagne) return `Kampagne „${h.kampagne}“`
  return "ohne Kampagne"
}

export function dublettenTitel(list: DublettenHinweis[]): string {
  return list.map((h) => `Auch bei ${dublettenOrt(h)} (gleiche ${h.gleich.join(" und ")})`).join("\n")
}
