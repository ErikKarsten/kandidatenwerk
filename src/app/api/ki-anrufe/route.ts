import { NextResponse, type NextRequest } from "next/server"
import { kiZugang } from "@/lib/ki-anrufe-zugang"
import { inAnrufzeit, warteschlange } from "@/lib/ki-anrufe"

// Überblick für den Bot (Paket 118): Anrufzeit und wie viele Kandidaten gerade dran wären.
export async function GET(request: NextRequest) {
  const z = await kiZugang(request)
  if (z instanceof NextResponse) return z
  const liste = await warteschlange(z.db)
  return NextResponse.json({
    anrufzeit: inAnrufzeit(),
    warteschlange: liste.length,
    rueckrufe: liste.filter((e) => e.f.prio === 0).length,
    neu: liste.filter((e) => e.f.prio === 1).length,
    wiederholungen: liste.filter((e) => e.f.prio === 2).length,
  })
}
