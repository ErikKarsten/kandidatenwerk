"use client"

import { useState, useTransition } from "react"
import { safeAction } from "@/lib/safe-action"
import { saveVorstellungZustaendigAction } from "./agency-settings-actions"
import type { TeamMember } from "./actions"

// Paket 128: Wer zugeordnete Kandidaten anruft, bevor die Kanzlei sie sieht.
export function VorstellungSettings({ team, initialId, isAdmin }: { team: TeamMember[]; initialId: string | null; isAdmin: boolean }) {
  const [value, setValue] = useState(initialId ?? "")
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function change(next: string) {
    const previous = value
    setValue(next)
    setSaved(false)
    setError(null)
    startTransition(async () => {
      const r = await safeAction(() => saveVorstellungZustaendigAction(next || null))
      if (r?.error) {
        setValue(previous)
        setError(r.error)
      } else setSaved(true)
    })
  }

  return (
    <div className="max-w-lg rounded-xl border bg-white p-4" style={{ borderColor: "#dde3ea" }}>
      <p className="text-sm text-gray-700">
        Wird ein Kandidat einer Kanzlei zugeordnet (Matching, Kandidatenseite, Claude), bekommt diese Person die Aufgabe, ihn anzurufen und ihm die Kanzlei vorzustellen. Erst wenn er Interesse hat, sieht ihn die Kanzlei.
        Eigene Bewerbungen über eine Kampagne der Kanzlei gehen weiter sofort an die Kanzlei.
      </p>
      <label className="mt-3 block text-xs font-medium text-gray-500" htmlFor="vorstellung-zustaendig">Zuständig</label>
      <select
        id="vorstellung-zustaendig"
        value={value}
        disabled={!isAdmin || pending}
        onChange={(e) => change(e.target.value)}
        className="mt-1 w-full rounded-md border bg-white px-2.5 py-1.5 text-sm focus:outline-none focus:ring-1 disabled:opacity-60"
        style={{ borderColor: "#dde3ea" }}
      >
        <option value="">Wer zuordnet, ruft selbst an</option>
        {team.map((m) => (
          <option key={m.id} value={m.id}>{m.full_name ?? m.email ?? "Ohne Namen"}</option>
        ))}
      </select>
      {!isAdmin && <p className="mt-1 text-xs text-gray-400">Ändern können nur Admins.</p>}
      {saved && <p className="mt-1 text-xs" style={{ color: "#1a9a6a" }}>Gespeichert.</p>}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  )
}
