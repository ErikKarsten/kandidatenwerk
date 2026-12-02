import { NextResponse, type NextRequest } from "next/server"
import { kiZugang } from "@/lib/ki-anrufe-zugang"
import { AUFNAHME_MAX_BYTES, aufnahmeSpeichern } from "@/lib/ki-anrufe"

// Aufnahme eines KI-Anrufs als MP3 (Paket 119), abspielbar unter Bewerbertelefonie.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const z = await kiZugang(request)
  if (z instanceof NextResponse) return z
  if (!(request.headers.get("content-type") ?? "").startsWith("audio/mpeg")) return NextResponse.json({ error: "Bitte als audio/mpeg senden." }, { status: 415 })
  const { id } = await params
  const mp3 = await request.arrayBuffer()
  if (mp3.byteLength === 0) return NextResponse.json({ error: "Leere Aufnahme." }, { status: 400 })
  if (mp3.byteLength > AUFNAHME_MAX_BYTES) return NextResponse.json({ error: "Aufnahme zu groß (max. 20 MB)." }, { status: 413 })
  const r = await aufnahmeSpeichern(z.db, id, mp3)
  if (r) return NextResponse.json(r, { status: r.error.includes("nicht gefunden") ? 404 : 500 })
  return NextResponse.json({ ok: true })
}
