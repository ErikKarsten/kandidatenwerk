import Link from "@/components/app-link"
import type { SupabaseClient } from "@supabase/supabase-js"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { requireStaffUser } from "@/lib/auth-guards"
import { AUFNAHME_BUCKET, type TranskriptZeile } from "@/lib/ki-anrufe"
import { dauerText, ERGEBNIS_FARBE, ergebnisLabel, PROFIL_FELDER } from "@/lib/bewerbertelefonie"

// Ein KI-Anruf im Detail (Paket 119): Zusammenfassung, Aufnahme, Profil und Mitschrift.

const zeit = (iso: string) => new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin", weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })
const mmss = (ms: number | null) => (ms == null ? "" : `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`)

interface Anruf {
  id: string
  candidate_id: string
  versuch: number
  geholt_am: string
  ergebnis: string | null
  dauer_sekunden: number | null
  zusammenfassung: string | null
  stimme: string | null
  aufnahme_pfad: string | null
  rueckruf_um: string | null
  transkript: TranskriptZeile[] | null
  profil: Record<string, unknown> | null
  candidates: { first_name: string | null; last_name: string | null; status: string } | null
}

export default async function KiAnrufPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams])
  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return <p className="p-8 text-sm text-gray-500">{staffError.error}</p>
  const db = supabase as unknown as SupabaseClient

  const { data } = await db
    .from("ki_anrufe")
    .select("id, candidate_id, versuch, geholt_am, ergebnis, dauer_sekunden, zusammenfassung, stimme, aufnahme_pfad, rueckruf_um, transkript, profil, candidates(first_name, last_name, status)")
    .eq("id", id)
    .maybeSingle()
  const zurueck = `/dashboard/bewerbertelefonie${Object.keys(sp).length ? `?${new URLSearchParams(sp)}` : ""}`
  if (!data) {
    return (
      <div className="p-8 text-sm text-gray-500">
        Anruf nicht gefunden. <Link href={zurueck} className="hover:underline" style={{ color: "#1e56a0" }}>Zurück zur Bewerbertelefonie</Link>
      </div>
    )
  }
  const a = data as unknown as Anruf
  const name = `${a.candidates?.first_name ?? ""} ${a.candidates?.last_name ?? ""}`.trim() || "(ohne Namen)"
  const farbe = ERGEBNIS_FARBE[a.ergebnis ?? "laeuft"] ?? "#9ca3af"

  // Aufnahme: privater Bucket, signierter Link für eine Stunde.
  let aufnahmeUrl: string | null = null
  if (a.aufnahme_pfad) {
    const admin = createSupabaseAdminClient() as unknown as SupabaseClient
    const { data: signed } = await admin.storage.from(AUFNAHME_BUCKET).createSignedUrl(a.aufnahme_pfad, 3600)
    aufnahmeUrl = signed?.signedUrl ?? null
  }

  // Weitere Anrufe bei derselben Person.
  const { data: weitere } = await db
    .from("ki_anrufe")
    .select("id, versuch, geholt_am, ergebnis, dauer_sekunden")
    .eq("candidate_id", a.candidate_id)
    .neq("id", a.id)
    .neq("ergebnis", "freigegeben")
    .order("geholt_am", { ascending: true })

  const profil = PROFIL_FELDER.map(([key, label]) => [label, a.profil?.[key]] as const).filter(([, v]) => typeof v === "string" && v.trim())
  const notiz = typeof a.profil?.kandidatenprofil === "string" ? a.profil.kandidatenprofil : null

  return (
    <div className="flex flex-col gap-6 p-4 sm:p-8" style={{ backgroundColor: "#f0f4f8", minHeight: "100%" }}>
      <div>
        <Link href={zurueck} className="text-xs hover:underline" style={{ color: "#1e56a0" }}>
          ← Bewerbertelefonie
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold text-gray-900">{name}</h1>
          <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium" style={{ backgroundColor: `${farbe}18`, color: farbe }}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: farbe }} />
            {ergebnisLabel(a.ergebnis)}
          </span>
        </div>
        <p className="mt-1 text-sm text-gray-500">
          {zeit(a.geholt_am)} · Versuch {a.versuch} · {dauerText(a.dauer_sekunden)}
          {a.stimme ? ` · Stimme ${a.stimme}` : ""}
          {a.rueckruf_um ? ` · Rückruf ${zeit(a.rueckruf_um)}` : ""} ·{" "}
          <Link href={`/dashboard/candidates/${a.candidate_id}`} className="font-medium hover:underline" style={{ color: "#1e56a0" }}>
            Zum Kandidaten
          </Link>
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="flex flex-col gap-4 xl:col-span-2">
          {a.zusammenfassung && (
            <section className="rounded-xl border bg-white p-5" style={{ borderColor: "#dde3ea" }}>
              <h3 className="mb-2 text-sm font-semibold text-gray-700">Zusammenfassung</h3>
              <p className="text-sm leading-relaxed text-gray-700">{a.zusammenfassung}</p>
            </section>
          )}

          <section className="rounded-xl border bg-white p-5" style={{ borderColor: "#dde3ea" }}>
            <h3 className="mb-3 text-sm font-semibold text-gray-700">Aufnahme</h3>
            {aufnahmeUrl ? (
              <audio controls preload="none" src={aufnahmeUrl} className="w-full" />
            ) : (
              <p className="text-sm text-gray-400">Keine Aufnahme gespeichert.</p>
            )}
          </section>

          <section className="rounded-xl border bg-white p-5" style={{ borderColor: "#dde3ea" }}>
            <h3 className="mb-3 text-sm font-semibold text-gray-700">Mitschrift</h3>
            {a.transkript?.length ? (
              <ol className="flex flex-col gap-2.5">
                {a.transkript.map((t, i) => {
                  const bot = t.speaker === "bot"
                  return (
                    <li key={i} className={`flex flex-col ${bot ? "items-start" : "items-end"}`}>
                      <span className="mb-0.5 text-[11px] text-gray-400">
                        {bot ? "KI" : name} {mmss(t.startMs)}
                      </span>
                      <span
                        className="max-w-[85%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm leading-relaxed"
                        style={bot ? { backgroundColor: "#f1f5f9", color: "#1f2937" } : { backgroundColor: "#1e56a0", color: "#fff" }}
                      >
                        {t.text}
                      </span>
                    </li>
                  )
                })}
              </ol>
            ) : (
              <p className="text-sm text-gray-400">Keine Mitschrift gespeichert.</p>
            )}
          </section>
        </div>

        <div className="flex flex-col gap-4">
          <section className="rounded-xl border bg-white p-5" style={{ borderColor: "#dde3ea" }}>
            <h3 className="mb-3 text-sm font-semibold text-gray-700">Profil aus dem Gespräch</h3>
            {profil.length ? (
              <dl className="flex flex-col gap-2 text-sm">
                {profil.map(([label, wert]) => (
                  <div key={label}>
                    <dt className="text-xs text-gray-400">{label}</dt>
                    <dd className="text-gray-800">{String(wert)}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-sm text-gray-400">Kein Profil aufgenommen.</p>
            )}
          </section>

          {notiz && (
            <section className="rounded-xl border bg-white p-5" style={{ borderColor: "#dde3ea" }}>
              <h3 className="mb-2 text-sm font-semibold text-gray-700">Gesprächsnotiz</h3>
              <p className="whitespace-pre-wrap text-xs leading-relaxed text-gray-700">{notiz}</p>
            </section>
          )}

          {(weitere ?? []).length > 0 && (
            <section className="rounded-xl border bg-white p-5" style={{ borderColor: "#dde3ea" }}>
              <h3 className="mb-2 text-sm font-semibold text-gray-700">Weitere Anrufe</h3>
              <ul className="flex flex-col gap-1.5 text-sm">
                {(weitere ?? []).map((w) => (
                  <li key={w.id as string}>
                    <Link href={`/dashboard/bewerbertelefonie/${w.id}`} className="hover:underline" style={{ color: "#1e56a0" }}>
                      {zeit(w.geholt_am as string)}
                    </Link>
                    <span className="text-gray-500"> · {ergebnisLabel(w.ergebnis as string | null)} · {dauerText(w.dauer_sekunden as number | null)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
