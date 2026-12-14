"use client"

import { useState, useTransition } from "react"
import Link from "@/components/app-link"
import { useBerufsbilder } from "@/components/berufsbild-context"
import { MAX_VERSUCHE, type VorstellungErgebnis } from "@/lib/vorstellung-text"
import { vorstellungErgebnisAction } from "./vorstellung-actions"

// Matching → Anrufen (Paket 128): zugeordnete Kandidaten, denen das Team die Kanzlei noch
// vorstellen muss. Die Kanzlei sieht sie erst nach „Hat Interesse“.
export interface AnrufItem {
  assignmentId: string
  candidateId: string
  name: string
  phone: string | null
  email: string | null
  plz: string | null
  berufsbild: string | null
  clientId: string
  clientName: string
  campaignId: string | null
  campaignTitle: string | null
  seit: string
  versuche: number
  zustaendig: string | null
  faellig: string | null
}

const borderStyle = { borderColor: "#dde3ea" }

type Stand = { kind: "weitergegeben" } | { kind: "abgesagt" } | { kind: "error"; message: string }

export function AnrufenListe({ items }: { items: AnrufItem[] }) {
  const bb = useBerufsbilder()
  const [stand, setStand] = useState<Map<string, Stand>>(new Map())
  const [versuche, setVersuche] = useState<Map<string, number>>(new Map())
  const [busy, setBusy] = useState<string | null>(null)
  const [, startTransition] = useTransition()

  function ergebnis(i: AnrufItem, e: VorstellungErgebnis) {
    setBusy(i.assignmentId)
    startTransition(async () => {
      const r = await vorstellungErgebnisAction(i.assignmentId, e)
      setBusy(null)
      setStand((prev) => {
        const next = new Map(prev)
        if ("error" in r) next.set(i.assignmentId, { kind: "error", message: r.error })
        else if (e === "interesse") next.set(i.assignmentId, { kind: "weitergegeben" })
        else if (e === "kein_interesse") next.set(i.assignmentId, { kind: "abgesagt" })
        else next.delete(i.assignmentId)
        return next
      })
      if (!("error" in r) && e === "nicht_erreicht") setVersuche((prev) => new Map(prev).set(i.assignmentId, r.versuche))
    })
  }

  if (items.length === 0) {
    return (
      <div className="rounded-xl border bg-white p-6 text-sm text-gray-400" style={borderStyle}>
        Niemand muss gerade angerufen werden. Wer im Matching oder auf der Kandidatenseite einer Kanzlei zugeordnet wird, steht hier, bis das Ergebnis des Anrufs eingetragen ist.
      </div>
    )
  }

  return (
    <div className="overflow-x-auto rounded-xl border bg-white" style={borderStyle}>
      <table className="w-full min-w-[860px] text-sm">
        <thead>
          <tr className="border-b text-left text-xs text-gray-500" style={{ borderColor: "#eef2f6" }}>
            <th className="px-4 py-2 font-medium">Kandidat</th>
            <th className="px-4 py-2 font-medium">Kanzlei</th>
            <th className="px-4 py-2 font-medium">Zugeordnet / Aufgabe</th>
            <th className="px-4 py-2 font-medium text-right">Ergebnis des Anrufs</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => {
            const s = stand.get(i.assignmentId)
            const n = versuche.get(i.assignmentId) ?? i.versuche
            const entscheiden = n >= MAX_VERSUCHE
            const laeuft = busy === i.assignmentId
            return (
              <tr key={i.assignmentId} className="border-b align-top last:border-0" style={{ borderColor: "#eef2f6" }}>
                <td className="px-4 py-2.5">
                  <Link href={`/dashboard/candidates/${i.candidateId}`} className="font-medium hover:underline" style={{ color: "#1e56a0" }}>
                    {i.name}
                  </Link>
                  {i.phone && (
                    <div className="text-xs">
                      <a href={`tel:${i.phone}`} className="text-gray-700 hover:underline">{i.phone}</a>
                    </div>
                  )}
                  <div className="text-xs text-gray-400">
                    {[bb.label(i.berufsbild), i.plz, i.email].filter(Boolean).join(" · ")}
                  </div>
                </td>
                <td className="px-4 py-2.5">
                  <Link href={`/dashboard/clients/${i.clientId}`} className="font-medium hover:underline" style={{ color: "#1e56a0" }}>
                    {i.clientName}
                  </Link>
                  {i.campaignTitle && <div className="text-xs text-gray-500">{i.campaignTitle}</div>}
                </td>
                <td className="px-4 py-2.5 text-gray-500">
                  {new Date(i.seit).toLocaleDateString("de-DE")}
                  <div className="text-xs text-gray-400">
                    {[i.zustaendig, i.faellig ? `fällig ${new Date(`${i.faellig}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC" })}` : null].filter(Boolean).join(" · ")}
                  </div>
                  {n > 0 && (
                    <div className="text-xs font-medium" style={{ color: entscheiden ? "#b45309" : "#6b7280" }}>
                      {n}× nicht erreicht{entscheiden ? " – bitte entscheiden" : ""}
                    </div>
                  )}
                </td>
                <td className="px-4 py-2.5 text-right">
                  {s?.kind === "weitergegeben" ? (
                    <span className="text-xs font-medium" style={{ color: "#1a9a6a" }}>An die Kanzlei weitergegeben</span>
                  ) : s?.kind === "abgesagt" ? (
                    <span className="text-xs text-gray-500">Wollte nicht vermittelt werden</span>
                  ) : (
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {s?.kind === "error" && <span className="max-w-56 text-xs text-red-600">{s.message}</span>}
                      {!entscheiden && (
                        <button
                          type="button"
                          disabled={laeuft}
                          onClick={() => ergebnis(i, "nicht_erreicht")}
                          className="rounded-md border bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                          style={borderStyle}
                        >
                          Nicht erreicht
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={laeuft}
                        onClick={() => ergebnis(i, "kein_interesse")}
                        className="rounded-md border bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        style={borderStyle}
                      >
                        Will nicht vermittelt werden
                      </button>
                      <button
                        type="button"
                        disabled={laeuft}
                        onClick={() => ergebnis(i, "interesse")}
                        className="rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                        style={{ backgroundColor: "#1a9a6a" }}
                      >
                        {laeuft ? "…" : entscheiden ? "Trotzdem an Kanzlei geben" : "Hat Interesse – an Kanzlei geben"}
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
