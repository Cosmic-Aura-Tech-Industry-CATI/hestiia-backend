export const RESTAURANT_LOCATION = {
  lat: Number(process.env.RESTAURANT_LAT) || 26.4317,
  lng: Number(process.env.RESTAURANT_LNG) || 80.3541,
}

export const FREE_DELIVERY_RADIUS_KM = Number(process.env.FREE_DELIVERY_RADIUS_KM) || 2
export const EXTRA_KM_CHARGE_INR = Number(process.env.EXTRA_KM_CHARGE_INR) || 10
export const ROAD_DISTANCE_MULTIPLIER = 1.25

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180
}

/**
 * Validates that latitude & longitude are finite geographic coordinates.
 */
export function isValidCoordinates(lat?: unknown, lng?: unknown): boolean {
  const nLat = Number(lat)
  const nLng = Number(lng)
  return (
    Number.isFinite(nLat) &&
    Number.isFinite(nLng) &&
    nLat >= -90 &&
    nLat <= 90 &&
    nLng >= -180 &&
    nLng <= 180
  )
}

/**
 * Calculates estimated road distance (km) using the Haversine formula
 * with a city-road multiplier (default 1.25x), rounded to 1 decimal place.
 */
export function calculateRoadDistanceKm(
  destLat: number,
  destLng: number,
  originLat: number = RESTAURANT_LOCATION.lat,
  originLng: number = RESTAURANT_LOCATION.lng,
  roadMultiplier: number = ROAD_DISTANCE_MULTIPLIER
): number {
  const EARTH_RADIUS_KM = 6371
  const dLat = toRadians(destLat - originLat)
  const dLng = toRadians(destLng - originLng)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(originLat)) *
      Math.cos(toRadians(destLat)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  const straightLineKm = EARTH_RADIUS_KM * c
  const safeMultiplier = Number.isFinite(roadMultiplier) && roadMultiplier >= 1 ? roadMultiplier : ROAD_DISTANCE_MULTIPLIER
  return Math.round(straightLineKm * safeMultiplier * 10) / 10
}

export interface DistanceDeliveryResult {
  distanceKm: number
  deliveryFee: number
  isFreeDelivery: boolean
  reason: string
}

/**
 * Computes delivery charge based on estimated road distance:
 * - <= 2 km: FREE (₹0)
 * - > 2 km: ₹10 per extra km (rounded up to whole km)
 */
export function calculateDeliveryFeeByDistance(
  distanceKm: number,
  freeRadiusKm: number = FREE_DELIVERY_RADIUS_KM,
  perExtraKmFee: number = EXTRA_KM_CHARGE_INR
): DistanceDeliveryResult {
  if (distanceKm <= freeRadiusKm) {
    return {
      distanceKm,
      deliveryFee: 0,
      isFreeDelivery: true,
      reason: `Free delivery within ${freeRadiusKm} km`,
    }
  }
  const extraKm = Math.ceil(distanceKm - freeRadiusKm)
  const fee = Math.max(0, extraKm * perExtraKmFee)
  return {
    distanceKm,
    deliveryFee: fee,
    isFreeDelivery: false,
    reason: `Distance charge (${distanceKm.toFixed(1)} km · ₹${perExtraKmFee}/km beyond ${freeRadiusKm} km)`,
  }
}

export interface GeocodeResult {
  lat: number
  lng: number
  displayName: string
}

const geocodeMemCache = new Map<string, { data: GeocodeResult | null; expiresAt: number }>()
const GEOCODE_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours

function cleanExpiredGeocodeCache() {
  if (geocodeMemCache.size < 500) return
  const now = Date.now()
  for (const [k, v] of geocodeMemCache.entries()) {
    if (v.expiresAt <= now) geocodeMemCache.delete(k)
  }
}

/**
 * Free OpenStreetMap Nominatim geocoding scoped to Kanpur, India.
 * Includes 24h in-memory cache and 5s timeout so checkout never hangs.
 */
export async function geocodeAddress(rawAddress?: string, rawPincode?: string): Promise<GeocodeResult | null> {
  const addr = String(rawAddress || '').trim()
  const pin = String(rawPincode || '').replace(/\D/g, '').slice(0, 6)
  if (addr.length < 4 && pin.length !== 6) return null

  const candidateQueries: string[] = []
  if (addr.length >= 6 && pin.length === 6) {
    candidateQueries.push(`${addr}, ${pin}, Kanpur, Uttar Pradesh, India`)
  }
  if (addr.length >= 6) {
    candidateQueries.push(`${addr}, Kanpur, Uttar Pradesh, India`)
  }
  if (pin.length === 6) {
    candidateQueries.push(`${pin}, Kanpur, Uttar Pradesh, India`)
  }

  cleanExpiredGeocodeCache()

  for (const query of candidateQueries) {
    const cacheKey = query.toLowerCase().replace(/\s+/g, ' ').trim()
    const cached = geocodeMemCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      if (cached.data) return cached.data
      continue
    }

    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 5000)
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(query)}`
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'HestiiaRestaurant/1.0 (https://hestiiarestaurant.com)',
          Accept: 'application/json',
        },
        signal: controller.signal,
      })
      clearTimeout(timeoutId)

      if (!res.ok) continue
      const data = (await res.json()) as Array<{ lat?: string; lon?: string; display_name?: string }>
      const first = Array.isArray(data) ? data[0] : undefined
      if (first && isValidCoordinates(first.lat, first.lon)) {
        const result: GeocodeResult = {
          lat: Number(first.lat),
          lng: Number(first.lon),
          displayName: String(first.display_name || query),
        }
        geocodeMemCache.set(cacheKey, { data: result, expiresAt: Date.now() + GEOCODE_TTL_MS })
        return result
      }

      // Cache miss briefly (1 hour) so typos don't hammer Nominatim
      geocodeMemCache.set(cacheKey, { data: null, expiresAt: Date.now() + 60 * 60 * 1000 })
    } catch {
      // Timeout or network error — try next fallback query
    }
  }

  return null
}
