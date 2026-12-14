import { NextResponse, type NextRequest } from "next/server"
import { kiZugang } from "@/lib/ki-anrufe-zugang"
import { anrufeHeute, botKontakt, inAnrufzeit, steuerungLesen, warteschlange } from "@/lib/ki-anrufe"

// Überblick für den Bot (Paket 118): Anrufzeit und wie viele Kandidaten gerade dran wären;
// seit Paket 121 auch, ob in Kandidatenwerk gestartet ist und das Tageslimit.
export async function GET(request: NextRequest) {
  const z = await kiZugang(request)
  if (z instanceof NextResponse) return z
  const [liste, st, heute] = await Promise.all([warteschlange(z.db), steuerungLesen(z.db), anrufeHeute(z.db), botKontakt(z.db)])
  return NextResponse.json({
    aktiv: st.aktiv,
    tageslimit: st.tageslimit,
    heute,
    anrufzeit: inAnrufzeit(),
    warteschlange: liste.length,
    rueckrufe: liste.filter((e) => e.f.prio === 0).length,
    neu: liste.filter((e) => e.f.prio === 1).length,
    wiederholungen: liste.filter((e) => e.f.prio === 2).length,
    // Paket 130: alte Kandidaten mit offener Aufgabe „Jobwechsel relevant?“
    alteKandidaten: liste.filter((e) => e.f.prio === 3).length,
  })
}
