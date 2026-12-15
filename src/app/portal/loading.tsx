import { ListPageSkeleton } from "@/components/layout/page-skeleton"

// Paket 133: sofortige Rückmeldung beim Seitenwechsel im Kunden-Portal.
export default function Loading() {
  return <ListPageSkeleton rows={6} />
}
