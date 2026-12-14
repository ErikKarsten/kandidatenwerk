"use client"

// Starten-Knopf der Bewerbertelefonie (Paket 121): KI-Anrufe starten/pausieren, Tageslimit,
// und ob das Bot-Programm gerade verbunden ist (Herzschlag ki_bot_kontakt_am).
import { useEffect, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Pause, Play } from "lucide-react"
import { kiTelefonieSteuern } from "./actions"
import { ANRUFZEIT_TEXT } from "@/lib/ki-anrufzeit"

export interface SteuerungProps {
  aktiv: boolean
  tageslimit: number | null
  geaendertText: string | null
  botOnline: boolean
  botKontaktText: string | null
  heute: number
  anrufzeit: boolean
  imGespraech: string | null
}

export function BotSteuerung(p: SteuerungProps) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [limit, setLimit] = useState(p.tageslimit ? String(p.tageslimit) : "")
  const [fehler, setFehler] = useState<string | null>(null)

  // Solange gestartet: alle 30 s neu laden (laufende Gespräche, Zahlen, Verbindung).
  useEffect(() => {
    if (!p.aktiv) return
    const t = setInterval(() => router.refresh(), 30_000)
    return () => clearInterval(t)
  }, [p.aktiv, router])

  const speichern = (aktiv: boolean) => {
    setFehler(null)
    const n = limit.trim() ? Number(limit) : null
    start(async () => {
      const r = await kiTelefonieSteuern({ aktiv, tageslimit: n })
      if (r?.error) setFehler(r.error)
      else router.refresh()
    })
  }

  const farbe = p.aktiv ? "#16a34a" : "#9ca3af"
  const limitGeaendert = (limit.trim() ? Number(limit) : null) !== p.tageslimit

  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-white p-5 lg:flex-row lg:items-center lg:justify-between" style={{ borderColor: "#dde3ea" }}>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <span className="relative flex h-2.5 w-2.5">
            {p.aktiv && <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style={{ backgroundColor: farbe }} />}
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full" style={{ backgroundColor: farbe }} />
          </span>
          <span className="text-base font-semibold text-gray-900">{p.aktiv ? "KI-Anrufe laufen" : "KI-Anrufe pausiert"}</span>
          {p.geaendertText && <span className="text-xs text-gray-400">· {p.geaendertText}</span>}
        </div>
        <p className="text-sm text-gray-600">
          {p.imGespraech ? <>Gerade im Gespräch mit <span className="font-medium">{p.imGespraech}</span>. </> : null}
          Heute {p.heute} {p.heute === 1 ? "Anruf" : "Anrufe"}
          {p.tageslimit ? ` von höchstens ${p.tageslimit}` : ""}.
          {p.aktiv && !p.anrufzeit && ` Außerhalb der Anrufzeit – der Bot ruft ${ANRUFZEIT_TEXT} an.`}
        </p>
        <p className="text-xs" style={{ color: p.botOnline ? "#16a34a" : "#b45309" }}>
          {p.botOnline
            ? `Bot-Programm verbunden${p.botKontaktText ? ` (zuletzt ${p.botKontaktText})` : ""}.`
            : `Bot-Programm nicht verbunden${p.botKontaktText ? ` (zuletzt ${p.botKontaktText})` : ""} – es läuft gerade auf keinem Rechner. „Starten“ wirkt, sobald es läuft.`}
        </p>
        {fehler && <p className="text-xs text-red-600">{fehler}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-gray-500">
          Tageslimit
          <input
            type="number"
            min={1}
            max={500}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            placeholder="ohne"
            className="w-20 rounded-md border bg-white px-2 py-1 text-sm text-gray-800"
            style={{ borderColor: "#dde3ea" }}
          />
        </label>
        {limitGeaendert && (
          <button type="button" disabled={pending} onClick={() => speichern(p.aktiv)} className="rounded-md border px-3 py-1.5 text-xs font-medium text-gray-700" style={{ borderColor: "#dde3ea" }}>
            Limit speichern
          </button>
        )}
        {p.aktiv ? (
          <button type="button" disabled={pending} onClick={() => speichern(false)} className="inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" style={{ backgroundColor: "#6b7280" }}>
            <Pause className="h-4 w-4" /> Pausieren
          </button>
        ) : (
          <button type="button" disabled={pending} onClick={() => speichern(true)} className="inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" style={{ backgroundColor: "#16a34a" }}>
            <Play className="h-4 w-4" /> Starten
          </button>
        )}
      </div>
    </div>
  )
}
