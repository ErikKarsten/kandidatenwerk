import { NextResponse, type NextRequest } from "next/server"
import { kiZugang } from "@/lib/ki-anrufe-zugang"
import { anrufFreigeben } from "@/lib/ki-anrufe"

// Geholten Anruf zurückgeben, ohne anzurufen (Testmodus, Probelauf) - zählt nicht als Versuch.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const z = await kiZugang(request)
  if (z instanceof NextResponse) return z
  const { id } = await params
  const r = await anrufFreigeben(z.db, id)
  return r ? NextResponse.json(r, { status: 404 }) : NextResponse.json({ ok: true })
}
