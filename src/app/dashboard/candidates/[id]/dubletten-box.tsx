"use client"

// Paket 134: Hinweis oben im Kandidatenprofil, wenn dieselbe Person (gleiche E-Mail oder
// Telefonnummer) noch einen anderen Eintrag hat - z. B. direkt beim Markenkunden beworben
// und zusätzlich über Kanzleistelle24. Von hier aus öffnen oder zusammenführen.
import { useState, useTransition } from "react"
import Link from "@/components/app-link"
import { Copy } from "lucide-react"
import { CANDIDATE_STATUS_OPTIONS } from "@/lib/candidate-status"
import { dublettenOrt, type DublettenHinweis } from "@/lib/dubletten-hinweis"
import { safeAction } from "@/lib/safe-action"
import { mergeDublettAction } from "./actions"

const STATUS_LABEL: Record<string, string> = Object.fromEntries(CANDIDATE_STATUS_OPTIONS.map((o) => [o.value, o.label]))

const datum = (iso: string) => new Date(iso).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })

export function DublettenBox({ candidateId, dubletten }: { candidateId: string; dubletten: DublettenHinweis[] }) {
  const [pending, startTransition] = useTransition()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (dubletten.length === 0) return null

  function merge(h: DublettenHinweis) {
    const ort = dublettenOrt(h)
    if (
      !confirm(
        `Den anderen Eintrag (${ort}) in diesen Kandidaten übernehmen?\n\n` +
          "Verlauf, Dateien, Aufgaben und Zuordnungen wandern hierher, leere Felder werden ergänzt. " +
          "Der andere Eintrag wird danach gelöscht.\n\n" +
          "Soll die Kanzlei den Kandidaten bekommen, danach im Reiter „Zuordnung“ zuordnen."
      )
    )
      return
    setError(null)
    setBusyId(h.otherId)
    // Die Action aktualisiert die Seite selbst (revalidatePath), kein zweites Neuladen (Paket 99).
    startTransition(async () => {
      const result = await safeAction(() => mergeDublettAction(candidateId, h.otherId))
      if (result?.error) setError(result.error)
      setBusyId(null)
    })
  }

  return (
    <div className="mb-3 rounded-lg border px-4 py-3 text-sm" style={{ borderColor: "#f59e0b", backgroundColor: "#fffbeb", color: "#92400e" }}>
      <p className="flex items-center gap-2 font-semibold">
        <Copy size={14} className="shrink-0" />
        {dubletten.length === 1 ? "Dublette: Diese Person gibt es noch einmal" : `Dublette: Diese Person gibt es noch ${dubletten.length}-mal`}
      </p>
      <ul className="mt-2 flex flex-col gap-2">
        {dubletten.map((h) => (
          <li key={h.otherId} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <strong>{dublettenOrt(h)}</strong>
              {h.kundenmarke && " (Markenkunde)"}
              {h.kampagne && h.kunde && <> · Kampagne „{h.kampagne}“</>}
              {" · "}seit {datum(h.createdAt)} · Status „{STATUS_LABEL[h.status] ?? h.status}“ · gleiche {h.gleich.join(" und ")}
            </span>
            <span className="flex shrink-0 gap-2">
              <Link
                href={`/dashboard/candidates/${h.otherId}`}
                className="rounded-md border bg-white px-3 py-1 text-xs font-medium hover:bg-amber-50"
                style={{ borderColor: "#fcd34d" }}
              >
                Anderen Eintrag öffnen
              </Link>
              <button
                type="button"
                onClick={() => merge(h)}
                disabled={pending}
                className="rounded-md border bg-white px-3 py-1 text-xs font-medium hover:bg-amber-50 disabled:opacity-50"
                style={{ borderColor: "#fcd34d" }}
              >
                {busyId === h.otherId ? "Wird zusammengeführt…" : "Hierher zusammenführen"}
              </button>
            </span>
          </li>
        ))}
      </ul>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </div>
  )
}
