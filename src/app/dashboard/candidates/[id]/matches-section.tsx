"use client"

import { useState, useTransition } from "react"
import { updateAssignmentStatusAction, removeClientAssignmentAction } from "./actions"
import { safeAction } from "@/lib/safe-action"
import { VORSTELLUNG_STATUS, waehlbareZuordnungsStatus } from "@/lib/assignment-status"
import { MAX_VERSUCHE } from "@/lib/vorstellung-text"
import { vorstellungErgebnisAction } from "@/app/dashboard/matching/vorstellung-actions"

// Status-Liste und Farben zentral in src/lib/assignment-status.ts (Paket 15, T-71).
export { ASSIGNMENT_STATUS_OPTIONS, assignmentStatusLabel } from "@/lib/assignment-status"

export interface ActiveAssignment {
  id: string
  clientId: string
  status: string
  // Zuordnung zu einer Kanzlei-Kampagne (T-36); null = ältere Zuordnung "Kanzlei allgemein"
  campaignId?: string | null
  campaignTitle?: string | null
  // Paket 128: "nicht erreicht" beim Vorstellungsanruf
  versuche?: number
}

// Kompakte Status-/Entfernen-Steuerung für eine bestehende aktive Zuordnung - genutzt im
// Reiter Zuordnung (assignment-tab.tsx). Die frühere Match-Liste dieser Datei
// (MatchesSection) ist seit Atlas T-35 durch den Reiter ersetzt.
export function AssignmentControl({ assignment }: { assignment: ActiveAssignment }) {
  const [statusPending, startStatusTransition] = useTransition()
  const [removeConfirm, setRemoveConfirm] = useState(false)
  const [removePending, startRemoveTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  function handleStatusChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const newStatus = e.target.value
    setError(null)
    // Kein router.refresh(): die Actions aktualisieren die Seite selbst (Paket 99).
    startStatusTransition(async () => {
      const result = await safeAction(() => updateAssignmentStatusAction(assignment.id, newStatus))
      if (result?.error) setError(result.error)
    })
  }

  function handleRemove() {
    setError(null)
    startRemoveTransition(async () => {
      const result = await safeAction(() => removeClientAssignmentAction(assignment.id))
      if (result?.error) setError(result.error)
    })
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-gray-400">Bereits zugeordnet</span>
      <select
        value={assignment.status}
        onChange={handleStatusChange}
        disabled={statusPending}
        className="rounded border px-1.5 py-0.5 text-xs focus:outline-none disabled:opacity-50"
        style={{ borderColor: "#dde3ea", backgroundColor: "white" }}
      >
        {waehlbareZuordnungsStatus(assignment.status).map((opt) => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>

      {assignment.status === VORSTELLUNG_STATUS && (
        <NichtErreicht assignmentId={assignment.id} versuche={assignment.versuche ?? 0} />
      )}

      {removeConfirm ? (
        <span className="flex items-center gap-1">
          <button
            onClick={handleRemove}
            disabled={removePending}
            className="rounded px-1.5 py-0.5 text-xs font-medium text-white disabled:opacity-50"
            style={{ backgroundColor: "#dc2626" }}
          >
            Ja
          </button>
          <button
            onClick={() => setRemoveConfirm(false)}
            disabled={removePending}
            className="text-xs text-gray-500 hover:text-gray-700 disabled:opacity-50"
          >
            Nein
          </button>
        </span>
      ) : (
        <button
          onClick={() => setRemoveConfirm(true)}
          className="text-xs text-gray-400 hover:text-red-600"
        >
          Entfernen
        </button>
      )}

      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  )
}

// Vorstellungsanruf (Paket 128): "nicht erreicht" zählt mit und schiebt die Aufgabe einen
// Werktag; nach MAX_VERSUCHE muss über die Auswahl entschieden werden.
function NichtErreicht({ assignmentId, versuche }: { assignmentId: string; versuche: number }) {
  const [n, setN] = useState(versuche)
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  if (n >= MAX_VERSUCHE) {
    return <span className="text-xs font-medium" style={{ color: "#b45309" }}>{n}× nicht erreicht – bitte entscheiden</span>
  }
  return (
    <span className="flex items-center gap-1">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null)
            const r = await safeAction(() => vorstellungErgebnisAction(assignmentId, "nicht_erreicht"))
            if (r && "error" in r) setError(r.error)
            else if (r && "versuche" in r) setN(r.versuche)
          })
        }
        className="rounded border px-1.5 py-0.5 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50"
        style={{ borderColor: "#dde3ea" }}
      >
        Nicht erreicht{n > 0 ? ` (${n}×)` : ""}
      </button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </span>
  )
}
