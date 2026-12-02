import { NextResponse, type NextRequest } from "next/server"
import { kiZugang } from "@/lib/ki-anrufe-zugang"
import { anrufErgebnis, pruefeEingabe } from "@/lib/ki-anrufe"

// Ergebnis eines KI-Anrufs (Paket 118): Profil, Verlauf, Status "in Prüfung" bzw. Aufgabe.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const z = await kiZugang(request)
  if (z instanceof NextResponse) return z
  const { id } = await params
  const roh = await request.text()
  if (roh.length > 100_000) return NextResponse.json({ error: "Anfrage zu groß." }, { status: 413 })
  let body: unknown
  try {
    body = JSON.parse(roh)
  } catch {
    return NextResponse.json({ error: "Kein gültiges JSON." }, { status: 400 })
  }
  const eingabe = pruefeEingabe(body)
  if ("error" in eingabe) return NextResponse.json(eingabe, { status: 400 })
  try {
    const r = await anrufErgebnis(z.db, z.zugang.profileId, id, eingabe)
    if ("error" in r) return NextResponse.json(r, { status: r.error.includes("nicht gefunden") ? 404 : 409 })
    return NextResponse.json({ ok: true, ...r })
  } catch (err) {
    console.error("[ki-anrufe] ergebnis:", err)
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
