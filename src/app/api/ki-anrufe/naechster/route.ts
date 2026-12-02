import { NextResponse, type NextRequest } from "next/server"
import { kiZugang } from "@/lib/ki-anrufe-zugang"
import { naechsterAnruf } from "@/lib/ki-anrufe"

// Nächsten Kandidaten für den Telefon-Bot holen (Paket 118); gesperrt für 20 Minuten.
// Antwort: { auftrag: {...} } oder { auftrag: null, grund }.
export async function POST(request: NextRequest) {
  const z = await kiZugang(request)
  if (z instanceof NextResponse) return z
  try {
    return NextResponse.json(await naechsterAnruf(z.db, z.zugang.profileId))
  } catch (err) {
    console.error("[ki-anrufe] naechster:", err)
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
