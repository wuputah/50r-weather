export interface RawAdsbAircraft {
  hex?: unknown;
  type?: unknown;
  flight?: unknown;
  r?: unknown;
  t?: unknown;
  desc?: unknown;
  lat?: unknown;
  lon?: unknown;
  alt_baro?: unknown;
  alt_geom?: unknown;
  gs?: unknown;
  track?: unknown;
  true_heading?: unknown;
  mag_heading?: unknown;
  baro_rate?: unknown;
  geom_rate?: unknown;
  squawk?: unknown;
  category?: unknown;
  seen_pos?: unknown;
  seen?: unknown;
}

export interface RawAdsbResponse {
  now?: unknown;
  ac?: unknown;
  aircraft?: unknown;
  msg?: unknown;
}

export interface TrafficAircraft {
  hex: string;
  callsign: string;
  registration?: string;
  typeCode?: string;
  description?: string;
  lat: number;
  lon: number;
  altFt: number | null;
  onGround: boolean;
  gsKt: number | null;
  trackDeg: number | null;
  vertRateFpm: number | null;
  squawk?: string;
  category?: string;
  sourceType?: string;
  seenPosSec: number;
}

export interface TrafficSnapshot {
  aircraft: TrafficAircraft[];
  fetchedMs: number;
  upstreamNowMs: number;
  serverNowMs?: number;
  source: string;
  error?: string;
}

export type TrafficFilterMode = 'low' | 'all';
