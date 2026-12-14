import plzCoords from "@/data/plz-coords.json"
import keineWohnorte from "@/data/plz-keine-wohnorte.json"
import { haversineDistanceKm } from "@/lib/geo-distance"

const COORDS = plzCoords as unknown as Record<string, [number, number]>

// Postfach- und Großkunden-PLZ (Paket 132): stehen in plz-coords.json, haben aber kein
// Wohngebiet - abgeglichen am 14.12.2026 mit den PLZ-Gebieten aus OpenStreetMap
// (boundary=postal_code, 8.171 Gebiete). Zum Geocodieren eingegebener PLZ bleiben sie
// erlaubt; selbst vergeben (Schätzung, Musterdatensätze) wird nur eine Wohngebiets-PLZ.
const KEINE_WOHNORTE = new Set(keineWohnorte as string[])

export function istWohnPlz(plz: string | null | undefined): boolean {
  return !!plz && plz in COORDS && !KEINE_WOHNORTE.has(plz)
}

export function geocodePlz(plz: string): { lat: number; lng: number } | null {
  const entry = COORDS[plz]
  if (!entry) return null
  const [lat, lng] = entry
  return { lat, lng }
}

const ENTRIES = Object.entries(COORDS).filter(([plz]) => !KEINE_WOHNORTE.has(plz))

// Nächstgelegene Wohngebiets-PLZ (Flächenmittelpunkt) zu einem Punkt - Umkehrung von geocodePlz,
// z.B. für Kandidaten, die nur ihren Wohnort angegeben haben.
export function nearestPlz(lat: number, lng: number): string | null {
  let best: string | null = null
  let bestDist = Infinity
  const cosLat = Math.cos((lat * Math.PI) / 180)
  for (const [plz, [pLat, pLng]] of ENTRIES) {
    const d = (pLat - lat) ** 2 + ((pLng - lng) * cosLat) ** 2
    if (d < bestDist) {
      bestDist = d
      best = plz
    }
  }
  return best
}

// Alle Wohngebiets-PLZ, deren Flächenmittelpunkt höchstens radiusKm vom Punkt entfernt liegt.
export function plzWithin(lat: number, lng: number, radiusKm: number): string[] {
  return ENTRIES.filter(([, [pLat, pLng]]) => haversineDistanceKm(lat, lng, pLat, pLng) <= radiusKm).map(([plz]) => plz)
}
