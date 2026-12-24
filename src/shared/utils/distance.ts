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
  originLng: number = RESTAURANT_LOCATION.lng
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
  return Math.round(straightLineKm * ROAD_DISTANCE_MULTIPLIER * 10) / 10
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
