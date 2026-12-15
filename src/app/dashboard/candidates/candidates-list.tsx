"use client"

import { useEffect, useState, useTransition } from "react"
import { useRouter, usePathname, useSearchParams } from "next/navigation"
import Link from "@/components/app-link"
import { Copy, Loader2, Search } from "lucide-react"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { PaginationBar, readStoredPageSize, type PageSize } from "@/components/ui/pagination-bar"
import { useBerufsbilder } from "@/components/berufsbild-context"
import { CANDIDATE_STATUS_OPTIONS, CANDIDATE_STATUS_FALLBACK_COLORS } from "@/lib/candidate-status"
import { TagChip } from "@/components/dashboard/tag-editor"
import { anonymousName, useShowMode } from "@/lib/show-mode"
import { visibleTags } from "@/lib/candidate-tags"
import { ASSIGNMENT_STATUS_OPTIONS } from "@/lib/assignment-status"

const STATUS_LABEL = Object.fromEntries(CANDIDATE_STATUS_OPTIONS.map((o) => [o.value, o.label]))
const STATUS_COLORS = Object.fromEntries(CANDIDATE_STATUS_OPTIONS.map((o) => [o.value, o]))

export type CandidatesSortOption = "newest" | "oldest" | "updated" | "name-asc" | "name-desc"

const SORT_OPTIONS: { value: CandidatesSortOption; label: string }[] = [
  { value: "newest", label: "Neueste zuerst" },
  // Paket 66: jede Änderung am Kandidaten und jeder Verlaufseintrag zählt.
  { value: "updated", label: "Zuletzt geändert" },
  { value: "oldest", label: "Älteste zuerst" },
  { value: "name-asc", label: "Name (A-Z)" },
  { value: "name-desc", label: "Name (Z-A)" },
]

const SEARCH_DEBOUNCE_MS = 300

export interface CandidateListItem {
  id: string
  first_name: string
  last_name: string
  email: string | null
  status: string
  berufsbild: string | null
  source: string
  created_at: string
  updated_at: string
  custom_fields: Record<string, string> | null
  tags: string[]
  // Paket 134: andere Einträge derselben Person (gleiche E-Mail oder Telefonnummer).
  dubletten: { otherId: string; ort: string; gleich: string[] }[]
  // Aktive Zuordnungen mit Status beim Kunden (Paket 34: eigene Spalte neben dem internen Status).
  assignments: { client_id: string; client_name: string; status: string }[]
  campaigns: {
    id: string
    title: string
    clients: { id: string; name: string } | null
  } | null
}

interface CandidatesListProps {
  candidates: CandidateListItem[]
  showArchived?: boolean
  // Nur Admins sehen den Tag Musterdatensatz (Paket 76).
  canSeeSamples?: boolean
  trulyEmpty: boolean
  totalCount: number
  page: number
  totalPages: number
  pageSize: PageSize
  search: string
  statusFilter: string
  berufsbildFilter: string
  tagFilter: string
  knownTags: string[]
  sort: CandidatesSortOption
}

// Suche/Filter/Sortierung/Pagination laufen über URL-Suchparameter statt lokalem
// Client-State (siehe Performance-Review 09.09.2026, Punkt 3 - gleiches Muster wie bei
// der Kunden-Übersicht). Die Suchbox bleibt bewusst mit einem lokalen State entkoppelt
// (debounced), damit Tippen nicht bei jedem Zeichen eine Navigation auslöst.
export function CandidatesList({
  candidates,
  showArchived = false,
  canSeeSamples = true,
  trulyEmpty,
  totalCount,
  page,
  totalPages,
  pageSize,
  search,
  statusFilter,
  berufsbildFilter,
  tagFilter,
  knownTags,
  sort,
}: CandidatesListProps) {
  const bb = useBerufsbilder()
  // Anonymisierter Modus: Schalter in der Seitenleiste (Paket 70).
  const [showMode] = useShowMode()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()

  // "Zustand waehrend des Renderns anpassen"-Muster statt useEffect (siehe React-Doku)
  // - synchronisiert searchInput nur bei EXTERNEN Aenderungen von `search` (z.B.
  // Browser-Zurueck), ohne den fuer setState-in-Effect ueblichen Extra-Render-Zyklus.
  // Paket 99: Ergebnisse der eigenen Suche zählen nicht als extern. Vorher setzte jedes
  // ankommende Ergebnis das Feld auf den älteren Suchbegriff zurück, während man schon
  // weitertippte. Buchstaben verschwanden, die Suche wirkte verzögert.
  const [prevSearch, setPrevSearch] = useState(search)
  const [searchInput, setSearchInput] = useState(search)
  const [pushedSearch, setPushedSearch] = useState(search)
  const [searching, startSearch] = useTransition()
  if (search !== prevSearch) {
    setPrevSearch(search)
    if (search !== pushedSearch) {
      setSearchInput(search)
      setPushedSearch(search)
    }
  }

  function updateParams(next: Record<string, string | null>, { replace = false }: { replace?: boolean } = {}) {
    const params = new URLSearchParams(searchParams.toString())
    for (const [key, value] of Object.entries(next)) {
      if (value === null || value === "") params.delete(key)
      else params.set(key, value)
    }
    const query = params.toString()
    const url = query ? `${pathname}?${query}` : pathname
    // Suchen ersetzt den Eintrag im Browserverlauf, statt pro Buchstabe einen neuen anzulegen.
    if (replace) startSearch(() => router.replace(url, { scroll: false }))
    else router.push(url, { scroll: false })
  }

  // Erster Seitenaufruf ohne pageSize-Parameter in der URL -> gespeicherte
  // Präferenz aus localStorage übernehmen (gleiches Verhalten wie vorher über
  // usePaginatedList/readStoredPageSize, jetzt als URL-Param statt reinem
  // Client-State).
  useEffect(() => {
    if (searchParams.get("pageSize")) return
    const stored = readStoredPageSize("candidates_page_size")
    if (stored !== pageSize) {
      updateParams({ pageSize: String(stored) })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const handle = setTimeout(() => {
      const term = searchInput.trim()
      if (term !== search) {
        setPushedSearch(term)
        updateParams({ q: term || null, page: null }, { replace: true })
      }
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(handle)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput])

  function handleStatusFilterChange(value: string) {
    updateParams({ status: value === "alle" ? null : value, page: null })
  }

  function handleBerufsbildFilterChange(value: string) {
    updateParams({ berufsbild: value === "alle" ? null : value, page: null })
  }

  function handleTagFilterChange(value: string) {
    updateParams({ tag: value === "alle" ? null : value, page: null })
  }

  function handleSortChange(value: string) {
    updateParams({ sort: value === "newest" ? null : value, page: null })
  }

  function handlePageChange(p: number) {
    updateParams({ page: p === 1 ? null : String(p) })
  }

  function handlePageSizeChange(size: PageSize) {
    window.localStorage.setItem("candidates_page_size", String(size))
    updateParams({ pageSize: size === 10 ? null : String(size), page: null })
  }

  if (trulyEmpty) {
    return (
      <div className="rounded-xl border bg-white overflow-hidden" style={{ borderColor: "#dde3ea" }}>
        <Table>
          <TableHeader>
            <TableRow style={{ borderColor: "#dde3ea" }}>
              <TableHead className="text-gray-600">Name</TableHead>
              <TableHead className="text-gray-600">Status</TableHead>
              <TableHead className="text-gray-600">E-Mail</TableHead>
              <TableHead className="text-gray-600">Erstellt am</TableHead>
              <TableHead className="text-gray-600">Ausbildung</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell colSpan={5} className="py-12 text-center text-gray-400">
                {showArchived ? "Keine archivierten Kandidaten vorhanden." : "Noch keine Kandidaten vorhanden."}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400"
          />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Name oder E-Mail suchen…"
            className="rounded-md border py-1.5 pl-8 pr-8 text-sm focus:outline-none"
            style={{ borderColor: "#dde3ea", minWidth: "220px" }}
          />
          {searching && (
            <Loader2 size={14} aria-label="Sucht…" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 animate-spin text-gray-400" />
          )}
        </div>
        <select
          value={statusFilter}
          onChange={(e) => handleStatusFilterChange(e.target.value)}
          className="rounded-md border px-2.5 py-1.5 text-sm text-gray-700 focus:outline-none"
          style={{ borderColor: "#dde3ea" }}
        >
          <option value="alle">Alle Status</option>
          <optgroup label="Intern">
            {Object.entries(STATUS_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </optgroup>
          <optgroup label="Status Zuordnung">
            {ASSIGNMENT_STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={`kunde:${o.value}`}>
                Kunde: {o.label}
              </option>
            ))}
          </optgroup>
        </select>
        <select
          value={berufsbildFilter}
          onChange={(e) => handleBerufsbildFilterChange(e.target.value)}
          className="rounded-md border px-2.5 py-1.5 text-sm text-gray-700 focus:outline-none"
          style={{ borderColor: "#dde3ea" }}
        >
          <option value="alle">Alle Berufsbilder</option>
          {bb.all.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        {knownTags.length > 0 && (
          <select
            value={tagFilter}
            onChange={(e) => handleTagFilterChange(e.target.value)}
            className="rounded-md border px-2.5 py-1.5 text-sm text-gray-700 focus:outline-none"
            style={{ borderColor: "#dde3ea" }}
          >
            <option value="alle">Alle Tags</option>
            {visibleTags(knownTags, showMode, canSeeSamples).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        )}
        <select
          value={sort}
          onChange={(e) => handleSortChange(e.target.value)}
          className="rounded-md border px-2.5 py-1.5 text-sm text-gray-700 focus:outline-none"
          style={{ borderColor: "#dde3ea" }}
        >
          {SORT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <span className="text-sm text-gray-500">
          {totalCount} Kandidat{totalCount !== 1 ? "en" : ""}
        </span>
      </div>
      {showMode && (
        <p className="rounded-lg px-3 py-2 text-xs" style={{ backgroundColor: "#7c3aed14", color: "#5b21b6" }}>
          Anonymisierter Modus: Namen, Kontaktdaten und interne Tags sind ausgeblendet. Beenden über den Schalter in der Seitenleiste.
        </p>
      )}

      {candidates.length === 0 ? (
        <div className="rounded-xl border bg-white py-12 text-center text-sm text-gray-400" style={{ borderColor: "#dde3ea" }}>
          Keine Kandidaten entsprechen den aktuellen Filtern.
        </div>
      ) : (
        <div className="flex flex-col gap-0">
          <div className="rounded-xl border bg-white overflow-hidden" style={{ borderColor: "#dde3ea" }}>
            <Table>
              <TableHeader>
                <TableRow style={{ borderColor: "#dde3ea" }}>
                  <TableHead className="text-gray-600">Name</TableHead>
                  <TableHead className="text-gray-600">Status</TableHead>
                  {!showMode && <TableHead className="text-gray-600">E-Mail</TableHead>}
                  <TableHead className="text-gray-600">{sort === "updated" ? "Zuletzt geändert" : "Erstellt am"}</TableHead>
                  <TableHead className="text-gray-600">Ausbildung</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {candidates.map((c) => {
                  const colors = STATUS_COLORS[c.status] ?? CANDIDATE_STATUS_FALLBACK_COLORS
                  return (
                    <TableRow key={c.id} style={{ borderColor: "#dde3ea" }}>
                      <TableCell className="font-medium">
                        <Link
                          href={`/dashboard/candidates/${c.id}`}
                          className="hover:underline"
                          style={{ color: "#1e56a0" }}
                        >
                          {showMode ? anonymousName(c.id) : `${c.first_name} ${c.last_name}`}
                        </Link>
                        {!showMode && c.dubletten.length > 0 && (
                          <Link
                            href={`/dashboard/candidates/${c.id}`}
                            title={c.dubletten.map((d) => `Auch bei ${d.ort} (gleiche ${d.gleich.join(" und ")})`).join("\n")}
                            className="ml-2 inline-flex max-w-[16rem] items-center gap-1 rounded-full px-2 py-0.5 align-middle text-xs font-medium"
                            style={{ backgroundColor: "#fff4e5", color: "#b45309", border: "1px solid #fcd9a8" }}
                          >
                            <Copy size={11} className="shrink-0" />
                            <span className="truncate">Dublette: {[...new Set(c.dubletten.map((d) => d.ort))].join(", ")}</span>
                          </Link>
                        )}
                        {visibleTags(c.tags, showMode, canSeeSamples).length > 0 && (
                          <span className="ml-2 inline-flex flex-wrap gap-1 align-middle">
                            {visibleTags(c.tags, showMode, canSeeSamples).map((t) => (
                              <TagChip key={t} tag={t} />
                            ))}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <span
                          className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium"
                          style={{ backgroundColor: colors.bg, color: colors.text }}
                        >
                          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: colors.dot }} />
                          {STATUS_LABEL[c.status] ?? c.status}
                        </span>
                      </TableCell>
                      {!showMode && (
                        <TableCell className="text-gray-600">
                          {c.email ? (
                            <a href={`mailto:${c.email}`} className="hover:underline" style={{ color: "#1e56a0" }}>{c.email}</a>
                          ) : "—"}
                        </TableCell>
                      )}
                      <TableCell className="text-gray-500 text-sm">
                        {sort === "updated"
                          ? new Date(c.updated_at || c.created_at).toLocaleString("de-DE", {
                              day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin",
                            })
                          : new Date(c.created_at).toLocaleDateString("de-DE", {
                              day: "2-digit", month: "2-digit", year: "numeric",
                            })}
                      </TableCell>
                      <TableCell className="text-gray-600">
                        {c.custom_fields?.ausbildung ?? "—"}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>

          <PaginationBar
            page={page}
            totalPages={totalPages}
            pageSize={pageSize}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
          />
        </div>
      )}
    </div>
  )
}
