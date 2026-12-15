import { cache } from "react"
import { createSupabaseServerClient } from "@/lib/supabase-server"

// Paket 133: Wer ist angemeldet? - einmal pro Seitenaufruf statt in Layout, Seite und
// Hilfsfunktionen jeweils neu.
//
// Vorher rief jede Stelle supabase.auth.getUser() auf: das ist jedes Mal eine
// Netzwerkanfrage an Supabase Auth, und Layout + Seite + Hilfsfunktionen fragten pro
// Klick 2-4-mal dasselbe, teils nacheinander. getClaims() prüft das Anmelde-Token
// stattdessen lokal (Signatur per öffentlichem Schlüssel des Projekts, ES256) - ohne
// Netzwerk, sobald der Schlüssel einmal geladen ist. Die Middleware hat die Sitzung zu
// diesem Zeitpunkt bereits geprüft und bei Bedarf erneuert.
//
// React cache(): innerhalb eines Seitenaufrufs (Layout, Seite, Komponenten) wird nur
// einmal gerechnet. In Server Actions merkt sich cache() nichts - dort ist es ein
// normaler Aufruf.

export interface RequestUser {
  id: string
  email: string | null
}

export const getRequestUser = cache(async (): Promise<RequestUser | null> => {
  const supabase = await createSupabaseServerClient()
  const { data } = await supabase.auth.getClaims()
  const claims = data?.claims
  if (!claims?.sub) return null
  return { id: claims.sub, email: typeof claims.email === "string" ? claims.email : null }
})

export interface RequestProfile {
  id: string
  full_name: string | null
  email: string | null
  role: string
  agency_id: string | null
  client_id: string | null
  team: string | null
}

// Eigenes Profil, ebenfalls einmal pro Seitenaufruf.
export const getRequestProfile = cache(async (): Promise<RequestProfile | null> => {
  const user = await getRequestUser()
  if (!user) return null
  const supabase = await createSupabaseServerClient()
  const { data } = await supabase
    .from("profiles")
    .select("id, full_name, email, role, agency_id, client_id, team")
    .eq("id", user.id)
    .maybeSingle()
  return (data as RequestProfile | null) ?? null
})
