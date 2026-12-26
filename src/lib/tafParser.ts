export interface TafConditions {
  /** Ceiling in ft AGL, `-1` for no ceiling (SKC/CLR/FEW/SCT/CAVOK), or `null` if unspecified. */
  ceilingFt: number | null;
  /** Visibility in statute miles, or `null` if unspecified. */
  visSm: number | null;
  /** Display label override (e.g. `>6` for `P6SM`, `<0.25` for `M1/4SM`). */
  visLabel?: string;
}

interface TafSegment {
  kind: 'base' | 'fm' | 'becmg' | 'tempo';
  fromMs: number;
  toMs: number;
  conditions: TafConditions;
}

export interface ParsedTafTimeline {
  validFromMs: number;
  validToMs: number;
  segments: TafSegment[];
}

const VALID_PERIOD_RE = /\b(\d{2})(\d{2})\/(\d{2})(\d{2})\b/;
const GROUP_START_RE = /\b(?:FM(\d{2})(\d{2})(\d{2})|(BECMG|TEMPO|PROB\d{2})\s+(?:TEMPO\s+)?(\d{2})(\d{2})\/(\d{2})(\d{2}))\b/g;
const CEILING_LAYER_RE = /\b(?:BKN|OVC|OVX|VV)(\d{3})(?:CB|TCU)?\b/g;
const CLEAR_OR_SCATTERED_RE = /\b(?:SKC|CLR|NSC|NCD|CAVOK|(?:FEW|SCT)\d{3}(?:CB|TCU)?)\b/;

function resolveUtcDayHourMinute(
  day: number,
  hour: number,
  minute: number,
  refMs: number
): number {
  const ref = new Date(refMs);
  const year = ref.getUTCFullYear();
  const month = ref.getUTCMonth();

  let bestMs = Date.UTC(year, month, day, hour, minute, 0, 0);
  let bestDiff = Math.abs(bestMs - refMs);

  for (const deltaMonth of [-1, 1]) {
    const candidate = Date.UTC(year, month + deltaMonth, day, hour, minute, 0, 0);
    // Skip invalid calendar rollovers (e.g. Feb 31 -> Mar 3)
    const check = new Date(candidate);
    if (check.getUTCDate() !== day) continue;
    const diff = Math.abs(candidate - refMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestMs = candidate;
    }
  }
  return bestMs;
}

function parseTafVisibility(text: string): { visSm: number | null; visLabel?: string } {
  if (/\bCAVOK\b/.test(text)) {
    return { visSm: 10, visLabel: '>6' };
  }
  if (/\bP6SM\b/.test(text)) {
    return { visSm: 6.5, visLabel: '>6' };
  }
  if (/\bM1\/4SM\b/.test(text)) {
    return { visSm: 0.2, visLabel: '<0.25' };
  }
  const mixed = text.match(/\b(\d+)\s+(\d+)\/(\d+)SM\b/);
  if (mixed) {
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    if (den > 0) {
      const value = Number(mixed[1]) + num / den;
      return { visSm: value };
    }
  }
  const frac = text.match(/\b(\d+)\/(\d+)SM\b/);
  if (frac) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    if (den > 0) {
      const value = num / den;
      return { visSm: value };
    }
  }
  const whole = text.match(/\b(\d+)SM\b/);
  if (whole) {
    return { visSm: Number(whole[1]) };
  }
  return { visSm: null };
}

function parseTafCeilingFt(text: string): number | null {
  let lowest = Infinity;
  let match: RegExpExecArray | null;
  CEILING_LAYER_RE.lastIndex = 0;
  while ((match = CEILING_LAYER_RE.exec(text)) !== null) {
    const ft = Number(match[1]) * 100;
    if (ft < lowest) lowest = ft;
  }
  if (lowest < Infinity) return lowest;
  if (CLEAR_OR_SCATTERED_RE.test(text)) return -1;
  return null;
}

function parseGroupConditions(rawBody: string): TafConditions {
  // Drop remarks and wind-shear groups so they never pollute vis/ceiling matches
  const preRmk = rawBody.split(/\bRMK\b/)[0] || '';
  const cleaned = preRmk.replace(/\bWS\d{3}\/\d{5}(?:G\d{2,3})?KT\b/g, ' ');
  const { visSm, visLabel } = parseTafVisibility(cleaned);
  const ceilingFt = parseTafCeilingFt(cleaned);
  return {
    ceilingFt,
    visSm,
    ...(visLabel ? { visLabel } : {}),
  };
}

function worseCeiling(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  if (a < 0) return b;
  if (b < 0) return a;
  return Math.min(a, b);
}

/**
 * Parses a raw US TAF (single-line or multi-line) into a UTC validity timeline for
 * hourly ceiling/visibility lookup. Handles `FM`, `BECMG`, and `TEMPO` groups while
 * skipping low-probability `PROB30`/`PROB40` groups.
 */
export function parseTafTimeline(
  rawTaf: string | null | undefined,
  refMs = Date.now()
): ParsedTafTimeline | null {
  if (!rawTaf || typeof rawTaf !== 'string') return null;
  const flat = rawTaf.replace(/\s+/g, ' ').trim().toUpperCase();
  if (!flat) return null;

  const validMatch = flat.match(VALID_PERIOD_RE);
  if (!validMatch) return null;

  const validFromMs = resolveUtcDayHourMinute(Number(validMatch[1]), Number(validMatch[2]), 0, refMs);
  let validToMs = resolveUtcDayHourMinute(
    Number(validMatch[3]),
    Number(validMatch[4]),
    0,
    validFromMs + 12 * 3600_000
  );
  if (validToMs <= validFromMs) {
    validToMs += 24 * 3600_000;
  }

  const afterHeaderIdx = (validMatch.index ?? 0) + validMatch[0].length;
  const body = flat.slice(afterHeaderIdx);

  const tokens: Array<{
    index: number;
    end: number;
    kind: 'fm' | 'becmg' | 'tempo' | 'prob';
    fromMs: number;
    toMs: number;
  }> = [];

  GROUP_START_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = GROUP_START_RE.exec(body)) !== null) {
    if (m[1] !== undefined) {
      const fromMs = resolveUtcDayHourMinute(Number(m[1]), Number(m[2]), Number(m[3]), validFromMs);
      tokens.push({
        index: m.index,
        end: m.index + m[0].length,
        kind: 'fm',
        fromMs,
        toMs: validToMs,
      });
    } else {
      const kw = m[4];
      const fromMs = resolveUtcDayHourMinute(Number(m[5]), Number(m[6]), 0, validFromMs);
      let toMs = resolveUtcDayHourMinute(Number(m[7]), Number(m[8]), 0, fromMs);
      if (toMs <= fromMs) toMs += 24 * 3600_000;
      tokens.push({
        index: m.index,
        end: m.index + m[0].length,
        kind: kw.startsWith('PROB') ? 'prob' : kw === 'BECMG' ? 'becmg' : 'tempo',
        fromMs,
        toMs,
      });
    }
  }

  const segments: TafSegment[] = [];
  const baseBody = tokens.length > 0 ? body.slice(0, tokens[0].index) : body;
  segments.push({
    kind: 'base',
    fromMs: validFromMs,
    toMs: validToMs,
    conditions: parseGroupConditions(baseBody),
  });

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.kind === 'prob') continue;
    const segEnd = i + 1 < tokens.length ? tokens[i + 1].index : body.length;
    const segBody = body.slice(tok.end, segEnd);
    segments.push({
      kind: tok.kind,
      fromMs: tok.fromMs,
      toMs: tok.toMs,
      conditions: parseGroupConditions(segBody),
    });
  }

  return { validFromMs, validToMs, segments };
}

/**
 * Resolves the prevailing (+ active `TEMPO` worst-case) ceiling and visibility for UTC timestamp `tMs`.
 * Returns `null` if `tMs` falls outside the TAF's validity window.
 */
export function getTafConditionsAt(
  timeline: ParsedTafTimeline | null | undefined,
  tMs: number
): TafConditions | null {
  if (!timeline) return null;
  if (tMs < timeline.validFromMs || tMs >= timeline.validToMs) return null;

  let ceilingFt: number | null = null;
  let visSm: number | null = null;
  let visLabel: string | undefined;

  // 1. Apply prevailing base / FM / BECMG groups up to tMs in order
  for (const seg of timeline.segments) {
    if (seg.kind === 'tempo') continue;
    if (tMs < seg.fromMs) continue;
    if (seg.kind === 'base' || seg.kind === 'fm') {
      ceilingFt = seg.conditions.ceilingFt;
      visSm = seg.conditions.visSm;
      visLabel = seg.conditions.visLabel;
    } else if (seg.kind === 'becmg') {
      if (seg.conditions.ceilingFt !== null) ceilingFt = seg.conditions.ceilingFt;
      if (seg.conditions.visSm !== null) {
        visSm = seg.conditions.visSm;
        visLabel = seg.conditions.visLabel;
      }
    }
  }

  // 2. Overlay any active TEMPO group conservatively (use lower ceiling / visibility)
  for (const seg of timeline.segments) {
    if (seg.kind !== 'tempo') continue;
    if (tMs < seg.fromMs || tMs >= seg.toMs) continue;
    ceilingFt = worseCeiling(ceilingFt, seg.conditions.ceilingFt);
    if (seg.conditions.visSm !== null && (visSm === null || seg.conditions.visSm < visSm)) {
      visSm = seg.conditions.visSm;
      visLabel = seg.conditions.visLabel;
    }
  }

  return {
    ceilingFt,
    visSm,
    ...(visLabel ? { visLabel } : {}),
  };
}
