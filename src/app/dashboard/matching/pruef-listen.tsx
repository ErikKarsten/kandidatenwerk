"use client"

import { useState, useTransition } from "react"
import Link from "@/components/app-link"
import { useBerufsbilder } from "@/components/berufsbild-context"
import { CANDIDATE_STATUS_OPTIONS } from "@/lib/candidate-status"
import { updateCandidateStatusAction } from "../candidates/actions"
import { updateTaskStatusAction } from "../tasks/actions"

// Matching → „In Prüfung“ und „Rückruf gewünscht“ (Paket 129): alles, was vor der Vermittlung
// noch ein Mensch anfassen muss, in einer Übersicht.

export interface PruefItem {
  candidateId: string
  name: string
  phone: string | null
  email: string | null
  plz: string | null
  berufsbild: string | null
  seit: string | null
  kiAnruf: { am: string; zusammenfassung: string | null } | null
}

export interface RueckrufItem {
  taskId: string
  candidateId: string | null
  name: string
  phone: string | null
  status: string | null
  wunschzeit: string | null
  details: string | null
  faellig: string | null
  zustaendig: string | null
}

const borderStyle = { borderColor: "#dde3ea" }
const datum = (iso: string) => new Date(iso).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })
const tag = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC" })

function Leer({ text }: { text: string }) {
  return (
    <div className="rounded-xl border bg-white p-6 text-sm text-gray-400" style={borderStyle}>
      {text}
    </div>
  )
}

// Status direkt in der Liste setzen - wie auf der Kandidatenseite (Verlauf, Automatisierungen).
function StatusWahl({ candidateId, status }: { candidateId: string; status: string }) {
  const [wert, setWert] = useState(status)
  const [fehler, setFehler] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const opt = CANDIDATE_STATUS_OPTIONS.find((o) => o.value === wert)
  return (
    <div className="flex flex-col items-end gap-1">
      <select
        value={wert}
        disabled={pending}
        onChange={(e) => {
          const neu = e.target.value
          const alt = wert
          setWert(neu)
          setFehler(null)
          start(async () => {
            const r = await updateCandidateStatusAction(candidateId, neu)
            if (r?.error) {
              setWert(alt)
              setFehler(r.error)
            }
          })
        }}
        className="rounded-md border px-2 py-1 text-xs font-medium focus:outline-none disabled:opacity-50"
        style={{ borderColor: opt?.dot ?? "#dde3ea", backgroundColor: opt?.bg, color: opt?.text }}
        aria-label="Status setzen"
      >
        {CANDIDATE_STATUS_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {fehler && <span className="max-w-56 text-xs text-red-600">{fehler}</span>}
    </div>
  )
}

function Kontakt({ candidateId, name, phone, extra }: { candidateId: string | null; name: string; phone: string | null; extra?: string }) {
  return (
    <>
      {candidateId ? (
        <Link href={`/dashboard/candidates/${candidateId}`} className="font-medium hover:underline" style={{ color: "#1e56a0" }}>
          {name}
        </Link>
      ) : (
        <span className="font-medium text-gray-900">{name}</span>
      )}
      {phone && (
        <div className="text-xs">
          <a href={`tel:${phone}`} className="text-gray-700 hover:underline">{phone}</a>
        </div>
      )}
      {extra && <div className="text-xs text-gray-400">{extra}</div>}
    </>
  )
}

export function PruefListe({ items }: { items: PruefItem[] }) {
  const bb = useBerufsbilder()
  if (items.length === 0) return <Leer text="Niemand ist gerade in Prüfung. Hier landen Kandidaten, die der KI-Telefonist ins Gespräch bekommen hat oder die von Hand auf „In Prüfung“ stehen." />
  return (
    <div className="overflow-x-auto rounded-xl border bg-white" style={borderStyle}>
      <table className="w-full min-w-[860px] text-sm">
        <thead>
          <tr className="border-b text-left text-xs text-gray-500" style={{ borderColor: "#eef2f6" }}>
            <th className="px-4 py-2 font-medium">Kandidat</th>
            <th className="px-4 py-2 font-medium">KI-Anruf</th>
            <th className="px-4 py-2 font-medium">In Prüfung seit</th>
            <th className="px-4 py-2 text-right font-medium">Status setzen</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.candidateId} className="border-b align-top last:border-0" style={{ borderColor: "#eef2f6" }}>
              <td className="px-4 py-2.5">
                <Kontakt candidateId={i.candidateId} name={i.name} phone={i.phone} extra={[bb.label(i.berufsbild), i.plz, i.email].filter(Boolean).join(" · ")} />
              </td>
              <td className="max-w-md px-4 py-2.5 text-xs text-gray-600">
                {i.kiAnruf ? (
                  <>
                    <span className="text-gray-400">{datum(i.kiAnruf.am)}: </span>
                    {i.kiAnruf.zusammenfassung ?? "ohne Zusammenfassung"}
                  </>
                ) : (
                  <span className="text-gray-400">—</span>
                )}
              </td>
              <td className="px-4 py-2.5 text-gray-500">{i.seit ? datum(i.seit) : "—"}</td>
              <td className="px-4 py-2.5 text-right">
                <StatusWahl candidateId={i.candidateId} status="in_pruefung" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function RueckrufListe({ items }: { items: RueckrufItem[] }) {
  const [erledigt, setErledigt] = useState<Set<string>>(new Set())
  const [fehler, setFehler] = useState<Map<string, string>>(new Map())
  const [busy, setBusy] = useState<string | null>(null)
  const [offen, setOffen] = useState<Set<string>>(new Set())
  const [, start] = useTransition()

  function abhaken(taskId: string) {
    setBusy(taskId)
    start(async () => {
      const r = await updateTaskStatusAction(taskId, "erledigt")
      setBusy(null)
      if (r?.error) setFehler((prev) => new Map(prev).set(taskId, r.error))
      else setErledigt((prev) => new Set(prev).add(taskId))
    })
  }

  if (items.length === 0) return <Leer text="Gerade wartet niemand auf einen Rückruf. Hier stehen Bewerber, die dem KI-Telefonisten gesagt haben, dass sie lieber mit einem Menschen sprechen möchten." />
  return (
    <div className="overflow-x-auto rounded-xl border bg-white" style={borderStyle}>
      <table className="w-full min-w-[860px] text-sm">
        <thead>
          <tr className="border-b text-left text-xs text-gray-500" style={{ borderColor: "#eef2f6" }}>
            <th className="px-4 py-2 font-medium">Kandidat</th>
            <th className="px-4 py-2 font-medium">Wunschzeit / Gespräch</th>
            <th className="px-4 py-2 font-medium">Aufgabe</th>
            <th className="px-4 py-2 text-right font-medium">Nach dem Anruf</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => {
            const zu = erledigt.has(i.taskId)
            return (
              <tr key={i.taskId} className="border-b align-top last:border-0" style={{ borderColor: "#eef2f6", opacity: zu ? 0.55 : 1 }}>
                <td className="px-4 py-2.5">
                  <Kontakt candidateId={i.candidateId} name={i.name} phone={i.phone} />
                </td>
                <td className="max-w-md px-4 py-2.5 text-xs text-gray-600">
                  <div className="font-medium text-gray-800">{i.wunschzeit ?? "keine Wunschzeit genannt"}</div>
                  {i.details && (
                    <>
                      <button
                        type="button"
                        onClick={() => setOffen((prev) => { const n = new Set(prev); if (n.has(i.taskId)) n.delete(i.taskId); else n.add(i.taskId); return n })}
                        className="mt-0.5 hover:underline"
                        style={{ color: "#1e56a0" }}
                      >
                        {offen.has(i.taskId) ? "Gespräch ausblenden" : "Gespräch anzeigen"}
                      </button>
                      {offen.has(i.taskId) && <p className="mt-1 whitespace-pre-line">{i.details}</p>}
                    </>
                  )}
                </td>
                <td className="px-4 py-2.5 text-xs text-gray-500">
                  {[i.zustaendig, i.faellig ? `fällig ${tag(i.faellig)}` : null].filter(Boolean).join(" · ") || "—"}
                </td>
                <td className="px-4 py-2.5 text-right">
                  <div className="flex flex-wrap items-start justify-end gap-2">
                    {i.candidateId && i.status && <StatusWahl candidateId={i.candidateId} status={i.status} />}
                    {zu ? (
                      <span className="py-1 text-xs font-medium" style={{ color: "#1a9a6a" }}>Erledigt</span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy === i.taskId}
                        onClick={() => abhaken(i.taskId)}
                        className="rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                        style={{ backgroundColor: "#1a9a6a" }}
                      >
                        {busy === i.taskId ? "…" : "Angerufen – erledigt"}
                      </button>
                    )}
                  </div>
                  {fehler.get(i.taskId) && <div className="mt-1 text-xs text-red-600">{fehler.get(i.taskId)}</div>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
