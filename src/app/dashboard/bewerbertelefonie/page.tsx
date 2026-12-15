import Link from "@/components/app-link"
import { PhoneCall, MessagesSquare, ClipboardCheck, Timer, UserRound, PhoneMissed } from "lucide-react"
import type { SupabaseClient } from "@supabase/supabase-js"
import { KpiCard } from "@/components/dashboard/kpi-card"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { requireStaffUser } from "@/lib/auth-guards"
import { addDays, datePresets, parseDateRange } from "@/lib/dashboard-stats"
import { ANRUFZEIT_TEXT, anrufeHeute, botOnline, inAnrufzeit, steuerungLesen, warteschlange } from "@/lib/ki-anrufe"
import { BotSteuerung } from "./steuerung"
import { berlinDatum, dauerText, ERGEBNIS_FARBE, ergebnisLabel, GESPRAECH, istGespraech, kennzahlen, type AnrufZeileListe } from "@/lib/bewerbertelefonie"

// Bewerbertelefonie (Paket 119): Monitoring der KI-Anrufe bei Bewerbern wie "KI-Vertrieb" im CRM -
// wie viele Anrufe und Gespräche, wie lang, mit welchem Ergebnis, und jedes Gespräch zum Nachlesen.

const shortDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", timeZone: "UTC" })
const longDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" })
const zeit = (iso: string) => new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })

// Zeitpunkt vor n Minuten (ISO) - als Funktion außerhalb der Komponente (react-hooks/purity).
function vorMinuten(n: number): string {
  return new Date(Date.now() - n * 60_000).toISOString()
}

// "vor 2 Min." / "um 10:12" - außerhalb der Komponente (react-hooks/purity).
function seit(iso: string): string {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
  if (min < 1) return "gerade eben"
  if (min < 60) return `vor ${min} Min.`
  return zeit(iso)
}

const FILTER: { key: string; label: string }[] = [
  { key: "alle", label: "Alle" },
  { key: "gespraeche", label: "Gespräche" },
  { key: "profil_aufgenommen", label: "Profil aufgenommen" },
  { key: "mitarbeiter_gewuenscht", label: "Kollegin gewünscht" },
  { key: "rueckruf", label: "Rückruf" },
  { key: "nicht_erreicht", label: "Nicht erreicht / Mailbox" },
]

type Zeile = AnrufZeileListe & { candidates: { first_name: string | null; last_name: string | null } | null }

export default async function BewerbertelefoniePage({ searchParams }: { searchParams: Promise<{ von?: string; bis?: string; filter?: string }> }) {
  const sp = await searchParams
  const range = parseDateRange(sp.von, sp.bis)
  const filter = FILTER.some((f) => f.key === sp.filter) ? sp.filter! : "alle"
  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return <p className="p-8 text-sm text-gray-500">{staffError.error}</p>
  // ki_anrufe ist neuer als src/types/database.ts; Lesen per RLS (nur Team).
  const db = supabase as unknown as SupabaseClient

  // Einen Tag Puffer je Seite (UTC vs. deutsche Zeit), gefiltert wird nach deutschem Datum.
  const admin = createSupabaseAdminClient() as unknown as SupabaseClient
  // Paket 133: laufende Anrufe und "geändert von" in derselben Runde statt danach.
  const [{ data, error }, queue, st, heute, { data: laufend }] = await Promise.all([
    db
      .from("ki_anrufe")
      .select("id, candidate_id, versuch, geholt_am, beendet_am, ergebnis, dauer_sekunden, zusammenfassung, stimme, aufnahme_pfad, rueckruf_um, candidates(first_name, last_name)")
      .gte("geholt_am", `${addDays(range.from, -1)}T00:00:00Z`)
      .lte("geholt_am", `${addDays(range.to, 1)}T23:59:59Z`)
      .neq("ergebnis", "freigegeben")
      .order("geholt_am", { ascending: false })
      .limit(5000),
    warteschlange(admin).catch(() => null),
    steuerungLesen(admin),
    anrufeHeute(admin),
    // .neq lässt NULL (laufende Anrufe) weg - die holen wir extra.
    db
      .from("ki_anrufe")
      .select("id, candidate_id, versuch, geholt_am, beendet_am, ergebnis, dauer_sekunden, zusammenfassung, stimme, aufnahme_pfad, rueckruf_um, candidates(first_name, last_name)")
      .is("ergebnis", null)
      .gte("geholt_am", vorMinuten(20)),
  ])
  const { data: geaendertVon } = st.geaendertVon ? await admin.from("profiles").select("full_name").eq("id", st.geaendertVon).maybeSingle() : { data: null }

  const zeilen = ((data ?? []) as unknown as Zeile[]).filter((z) => berlinDatum(z.geholt_am) >= range.from && berlinDatum(z.geholt_am) <= range.to)
  const k = kennzahlen(zeilen, range)
  const maxProTag = Math.max(1, ...k.proTag.map((t) => t.gespraeche + t.ohne))
  const activePreset = datePresets().find((p) => p.range.from === range.from && p.range.to === range.to)?.label
  const qs = (extra: Record<string, string>) => new URLSearchParams({ von: range.from, bis: range.to, ...(filter !== "alle" ? { filter } : {}), ...extra }).toString()

  const gefiltert = [...((laufend ?? []) as unknown as Zeile[]), ...zeilen].filter((z) => {
    if (filter === "alle") return true
    if (filter === "gespraeche") return istGespraech(z)
    if (filter === "nicht_erreicht") return z.ergebnis === "nicht_erreicht" || z.ergebnis === "voicemail" || z.ergebnis === "fehler"
    return z.ergebnis === filter
  })
  const sichtbar = gefiltert.slice(0, 300)

  return (
    <div className="flex flex-col gap-6 p-4 sm:p-8" style={{ backgroundColor: "#f0f4f8", minHeight: "100%" }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Bewerbertelefonie</h1>
          <p className="mt-1 text-sm text-gray-500">
            KI-Anrufe bei Bewerbern: {longDate(range.from)} – {longDate(range.to)}.{" "}
            {queue ? (
              <>
                Jetzt in der Warteschlange: <span className="font-medium text-gray-700">{queue.length}</span>
                {queue.some((e) => e.art === "reaktivierung") && ` (davon ${queue.filter((e) => e.art === "reaktivierung").length} alte Kandidaten zum Nachfassen)`}
                {!inAnrufzeit() && ` (außerhalb der Anrufzeit ${ANRUFZEIT_TEXT})`}
              </>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {datePresets().map((p) => (
            <Link
              key={p.label}
              href={`/dashboard/bewerbertelefonie?${new URLSearchParams({ von: p.range.from, bis: p.range.to, ...(filter !== "alle" ? { filter } : {}) })}`}
              className="rounded-md border px-2.5 py-1 text-xs font-medium"
              style={activePreset === p.label ? { backgroundColor: "#1e56a0", borderColor: "#1e56a0", color: "#fff" } : { backgroundColor: "#fff", borderColor: "#dde3ea", color: "#374151" }}
            >
              {p.label}
            </Link>
          ))}
          <form method="get" action="/dashboard/bewerbertelefonie" className="flex flex-wrap items-center gap-1.5">
            <input type="date" name="von" defaultValue={range.from} className="rounded-md border bg-white px-2 py-1 text-xs" style={{ borderColor: "#dde3ea" }} />
            <span className="text-xs text-gray-400">bis</span>
            <input type="date" name="bis" defaultValue={range.to} className="rounded-md border bg-white px-2 py-1 text-xs" style={{ borderColor: "#dde3ea" }} />
            <button type="submit" className="rounded-md px-2.5 py-1 text-xs font-medium text-white" style={{ backgroundColor: "#1e56a0" }}>
              Anzeigen
            </button>
          </form>
        </div>
      </div>

      <BotSteuerung
        aktiv={st.aktiv}
        tageslimit={st.tageslimit}
        geaendertText={st.geaendertAm ? `${st.aktiv ? "gestartet" : "pausiert"} ${seit(st.geaendertAm)}${geaendertVon?.full_name ? ` von ${geaendertVon.full_name}` : ""}` : null}
        botOnline={botOnline(st.botKontaktAm)}
        botKontaktText={st.botKontaktAm ? seit(st.botKontaktAm) : null}
        heute={heute}
        anrufzeit={inAnrufzeit()}
        imGespraech={(() => {
          const z = ((laufend ?? []) as unknown as Zeile[])[0]
          return z ? `${z.candidates?.first_name ?? ""} ${z.candidates?.last_name ?? ""}`.trim() || "(ohne Namen)" : null
        })()}
      />

      {error && <p className="text-sm text-red-600">Anrufe konnten nicht geladen werden: {error.message}</p>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <KpiCard icon={PhoneCall} label="Anrufe" value={k.anrufe} iconColor="#1e56a0" hint={`${k.nichtErreicht + k.mailbox} nicht erreicht/Mailbox${k.fehler ? `, ${k.fehler} Fehler` : ""}`} />
        <KpiCard icon={MessagesSquare} label="Gespräche" value={k.gespraeche} iconColor="#4ba3c3" hint={`${k.quote} % der Anrufe erreicht`} />
        <KpiCard icon={ClipboardCheck} label="Profile aufgenommen" value={k.profile} iconColor="#16a34a" hint={k.gespraeche ? `${Math.round((k.profile / k.gespraeche) * 100)} % der Gespräche → „In Prüfung“` : undefined} />
        <KpiCard icon={Timer} label="Ø Gesprächsdauer" value={dauerText(k.dauerSchnitt)} iconColor="#0ea5e9" hint={`${k.minuten} Gesprächsminuten insgesamt`} />
        <KpiCard icon={UserRound} label="Kollegin gewünscht" value={k.mensch} iconColor="#7c3aed" hint="Aufgabe an die prüfende Person" />
        <KpiCard icon={PhoneMissed} label="Rückrufe / Absagen" value={`${k.rueckrufe} / ${k.absagen}`} iconColor="#f59e0b" hint="Absagen: nicht auf Suche, kein Interesse, keine Anrufe" />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="rounded-xl border bg-white p-5 xl:col-span-2" style={{ borderColor: "#dde3ea" }}>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-gray-700">Anrufe pro Tag</h3>
            <div className="flex items-center gap-3 text-xs text-gray-500">
              <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: "#16a34a" }} />Gespräch</span>
              <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: "#cbd5e1" }} />nicht erreicht</span>
            </div>
          </div>
          <div className="flex h-40 items-end gap-0.5">
            {k.proTag.map((t) => (
              <div key={t.datum} className="flex h-full flex-1 flex-col justify-end" title={`${shortDate(t.datum)}: ${t.gespraeche} Gespräche, ${t.ohne} nicht erreicht`}>
                <div style={{ height: `${(t.ohne / maxProTag) * 100}%`, backgroundColor: "#cbd5e1" }} className={t.gespraeche ? "" : "rounded-t-sm"} />
                <div style={{ height: `${(t.gespraeche / maxProTag) * 100}%`, backgroundColor: "#16a34a" }} className={t.ohne ? "" : "rounded-t-sm"} />
              </div>
            ))}
          </div>
          <div className="mt-2 flex justify-between text-xs text-gray-400">
            <span>{shortDate(range.from)}</span>
            <span>{shortDate(range.to)}</span>
          </div>
        </div>

        <div className="rounded-xl border bg-white p-5" style={{ borderColor: "#dde3ea" }}>
          <h3 className="mb-4 text-sm font-semibold text-gray-700">Ergebnisse</h3>
          {k.proErgebnis.length === 0 ? (
            <p className="text-sm text-gray-400">Keine Anrufe im Zeitraum.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {k.proErgebnis.map((e) => (
                <li key={e.ergebnis} className="flex items-center justify-between gap-2 text-sm">
                  <span className="flex items-center gap-2 text-gray-600">
                    <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: ERGEBNIS_FARBE[e.ergebnis] ?? "#9ca3af" }} />
                    {ergebnisLabel(e.ergebnis)}
                  </span>
                  <span className="font-medium text-gray-900">{e.anzahl}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="rounded-xl border bg-white" style={{ borderColor: "#dde3ea" }}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3" style={{ borderColor: "#eef1f5" }}>
          <h3 className="text-sm font-semibold text-gray-700">
            Anrufe <span className="font-normal text-gray-400">({gefiltert.length})</span>
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {FILTER.map((f) => (
              <Link
                key={f.key}
                href={`/dashboard/bewerbertelefonie?${new URLSearchParams({ von: range.from, bis: range.to, ...(f.key !== "alle" ? { filter: f.key } : {}) })}`}
                className="rounded-full border px-2.5 py-0.5 text-xs"
                style={filter === f.key ? { backgroundColor: "#1e56a0", borderColor: "#1e56a0", color: "#fff" } : { borderColor: "#dde3ea", color: "#374151" }}
              >
                {f.label}
              </Link>
            ))}
          </div>
        </div>
        {sichtbar.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-gray-400">Keine Anrufe für diese Auswahl.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-gray-400">
                  <th className="px-5 py-2 font-medium">Zeit</th>
                  <th className="px-3 py-2 font-medium">Kandidat</th>
                  <th className="px-3 py-2 font-medium">Ergebnis</th>
                  <th className="px-3 py-2 font-medium">Dauer</th>
                  <th className="px-3 py-2 font-medium">Zusammenfassung</th>
                  <th className="px-5 py-2" />
                </tr>
              </thead>
              <tbody>
                {sichtbar.map((z) => {
                  const name = `${z.candidates?.first_name ?? ""} ${z.candidates?.last_name ?? ""}`.trim() || "(ohne Namen)"
                  const farbe = ERGEBNIS_FARBE[z.ergebnis ?? "laeuft"] ?? "#9ca3af"
                  return (
                    <tr key={z.id} className="border-t align-top hover:bg-gray-50" style={{ borderColor: "#f1f4f8" }}>
                      <td className="whitespace-nowrap px-5 py-2.5 text-gray-500">{zeit(z.geholt_am)}</td>
                      <td className="px-3 py-2.5">
                        <Link href={`/dashboard/candidates/${z.candidate_id}`} className="font-medium hover:underline" style={{ color: "#1e56a0" }}>
                          {name}
                        </Link>
                        <div className="text-xs text-gray-400">Versuch {z.versuch}</div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium" style={{ backgroundColor: `${farbe}18`, color: farbe }}>
                          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: farbe }} />
                          {ergebnisLabel(z.ergebnis)}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-gray-600">{dauerText(z.dauer_sekunden)}</td>
                      <td className="max-w-md px-3 py-2.5 text-gray-600">
                        <span className="line-clamp-2">{z.zusammenfassung ?? "–"}</span>
                      </td>
                      <td className="whitespace-nowrap px-5 py-2.5 text-right">
                        {z.ergebnis && (GESPRAECH.has(z.ergebnis) || z.aufnahme_pfad) ? (
                          <Link href={`/dashboard/bewerbertelefonie/${z.id}?${qs({})}`} className="text-xs font-medium hover:underline" style={{ color: "#1e56a0" }}>
                            Gespräch ansehen →
                          </Link>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {gefiltert.length > sichtbar.length && <p className="px-5 py-3 text-xs text-gray-400">Die neuesten {sichtbar.length} von {gefiltert.length} – Zeitraum eingrenzen für ältere.</p>}
          </div>
        )}
      </div>
    </div>
  )
}
