import { ListPageSkeleton } from "@/components/layout/page-skeleton"

// Paket 133: sofortige Rückmeldung beim Seitenwechsel im Dashboard (Seiten mit eigener
// loading.tsx - Kandidat, Kunde, Kampagne - behalten ihren Detail-Platzhalter).
export default function Loading() {
  return <ListPageSkeleton />
}
