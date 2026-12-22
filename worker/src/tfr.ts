export interface TfrDetailMeta {
  localName?: string;
  issued?: string;
  effective?: string;
  expires?: string;
  lowerAlt?: string;
  upperAlt?: string;
  radiusNm?: number;
}

export interface GeoJsonFeatureLike {
  type: 'Feature';
  id?: string;
  geometry?: unknown;
  properties?: Record<string, unknown>;
}

export interface FeatureCollectionLike {
  type: 'FeatureCollection';
  features: GeoJsonFeatureLike[];
}

const NOTAM_ID_RE = /^\d{1,2}\/\d{3,5}$/;
const ENRICH_STATES = new Set(['TX', 'LA', 'OK', 'NM', 'AR']);
const MAX_DETAIL_FETCHES_PER_RUN = 12;

export function isValidTfrNotamId(id: string | null | undefined): id is string {
  return typeof id === 'string' && NOTAM_ID_RE.test(id.trim());
}

export function extractTfrNotamId(featureId?: unknown, notamKey?: unknown): string | null {
  if (typeof notamKey === 'string' && notamKey.trim()) {
    const id = notamKey.trim().split('-')[0];
    if (isValidTfrNotamId(id)) return id;
  }
  if (typeof featureId === 'string' && featureId.trim()) {
    const id = featureId.trim().replace(/^V_TFR_LOC\./, '');
    if (isValidTfrNotamId(id)) return id;
  }
  return null;
}

export function tfrDetailXmlUrl(notamId: string): string {
  return `https://tfr.faa.gov/download/detail_${notamId.replace('/', '_')}.xml`;
}

export function tfrNotamTextUrl(notamId: string): string {
  return `https://tfr.faa.gov/tfrapi/getNotamText?notamId=${encodeURIComponent(notamId)}`;
}

export function tfrWebDetailUrl(notamId: string): string {
  return `https://tfr.faa.gov/tfr3/?page=detail_${notamId.replace('/', '_')}.html`;
}

function readXmlTag(xml: string, tag: string): string | undefined {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const start = xml.indexOf(open);
  if (start === -1) return undefined;
  const end = xml.indexOf(close, start + open.length);
  if (end === -1) return undefined;
  const raw = xml.slice(start + open.length, end).trim();
  if (!raw) return undefined;
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function normalizeUtcIso(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // FAA XNOTAM timestamps are UTC without trailing 'Z' (e.g. 2026-01-01T05:00:00)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)) {
    return `${trimmed}Z`;
  }
  return trimmed;
}

function formatAltitude(
  valRaw: string | undefined,
  uomRaw: string | undefined,
  codeRaw: string | undefined
): string | undefined {
  if (!valRaw) return undefined;
  const val = Number(valRaw);
  if (!Number.isFinite(val)) return undefined;
  const uom = (uomRaw || 'FT').trim().toUpperCase();
  const code = (codeRaw || '').trim().toUpperCase();

  if (val === 0 && (code === 'HEI' || code === 'AGL' || code === 'SFC')) {
    return 'SFC';
  }
  if (uom === 'FL') {
    return `FL${Math.round(val)}`;
  }
  if (val >= 18_000 && (code === 'STD' || code === 'ALT' || code === 'MSL')) {
    return `FL${Math.round(val / 100)}`;
  }
  const ref = code === 'HEI' ? 'AGL' : code === 'ALT' ? 'MSL' : code === 'STD' ? 'MSL' : '';
  return ref ? `${Math.round(val).toLocaleString()}' ${ref}` : `${Math.round(val).toLocaleString()}'`;
}

export function parseTfrDetailXml(xml: string): TfrDetailMeta {
  const meta: TfrDetailMeta = {};

  const localName = readXmlTag(xml, 'txtLocalName');
  if (localName) meta.localName = localName;

  const issued = normalizeUtcIso(readXmlTag(xml, 'dateIssued'));
  if (issued) meta.issued = issued;

  const effective = normalizeUtcIso(readXmlTag(xml, 'dateEffective'));
  if (effective) meta.effective = effective;

  const expires = normalizeUtcIso(readXmlTag(xml, 'dateExpire'));
  if (expires) meta.expires = expires;

  const lowerAlt = formatAltitude(
    readXmlTag(xml, 'valDistVerLower'),
    readXmlTag(xml, 'uomDistVerLower'),
    readXmlTag(xml, 'codeDistVerLower')
  );
  if (lowerAlt) meta.lowerAlt = lowerAlt;

  const upperAlt = formatAltitude(
    readXmlTag(xml, 'valDistVerUpper'),
    readXmlTag(xml, 'uomDistVerUpper'),
    readXmlTag(xml, 'codeDistVerUpper')
  );
  if (upperAlt) meta.upperAlt = upperAlt;

  const radiusRaw = readXmlTag(xml, 'valRadiusArc');
  const radiusUom = (readXmlTag(xml, 'uomRadiusArc') || 'NM').trim().toUpperCase();
  if (radiusRaw && radiusUom === 'NM') {
    const r = Number(radiusRaw);
    if (Number.isFinite(r) && r > 0) {
      meta.radiusNm = Math.round(r * 10) / 10;
    }
  }

  return meta;
}

const DETAIL_KEYS = [
  'localName',
  'issued',
  'effective',
  'expires',
  'lowerAlt',
  'upperAlt',
  'radiusNm',
] as const;

function pickDetailMeta(props: Record<string, unknown> | undefined): TfrDetailMeta | null {
  if (!props) return null;
  const meta: TfrDetailMeta = {};
  let hasAny = false;
  for (const key of DETAIL_KEYS) {
    const v = props[key];
    if (v !== undefined && v !== null && v !== '') {
      (meta as Record<string, unknown>)[key] = v;
      hasAny = true;
    }
  }
  return hasAny ? meta : null;
}

function cacheKeyForFeature(notamId: string, props: Record<string, unknown>): string {
  const mod =
    typeof props.LAST_MODIFICATION_DATETIME === 'string'
      ? props.LAST_MODIFICATION_DATETIME.trim()
      : '';
  return `${notamId}|${mod}`;
}

export async function enrichTfrFeatureCollection(
  fc: FeatureCollectionLike,
  prevFc: FeatureCollectionLike | null | undefined,
  fetchXml: (url: string) => Promise<string>
): Promise<FeatureCollectionLike> {
  const prevByKey = new Map<string, TfrDetailMeta>();
  if (prevFc && Array.isArray(prevFc.features)) {
    for (const f of prevFc.features) {
      const props = f.properties || {};
      const notamId = extractTfrNotamId(f.id, props.NOTAM_KEY);
      if (!notamId) continue;
      const meta = pickDetailMeta(props);
      if (meta) {
        prevByKey.set(cacheKeyForFeature(notamId, props), meta);
      }
    }
  }

  // Deduplicate XML fetches per NOTAM ID for regional states
  const needed = new Set<string>();
  for (const f of fc.features) {
    const props = f.properties || {};
    const state = typeof props.STATE === 'string' ? props.STATE.trim().toUpperCase() : '';
    if (!ENRICH_STATES.has(state)) continue;
    const notamId = extractTfrNotamId(f.id, props.NOTAM_KEY);
    if (!notamId) continue;
    const key = cacheKeyForFeature(notamId, props);
    if (!prevByKey.has(key)) {
      needed.add(notamId);
      if (needed.size >= MAX_DETAIL_FETCHES_PER_RUN) break;
    }
  }

  const fetchedByNotam = new Map<string, TfrDetailMeta>();
  if (needed.size > 0) {
    await Promise.allSettled(
      Array.from(needed).map(async (notamId) => {
        const xml = await fetchXml(tfrDetailXmlUrl(notamId));
        const meta = parseTfrDetailXml(xml);
        if (Object.keys(meta).length > 0) {
          fetchedByNotam.set(notamId, meta);
        }
      })
    );
  }

  return {
    type: 'FeatureCollection',
    features: fc.features.map((f) => {
      const props = f.properties || {};
      const notamId = extractTfrNotamId(f.id, props.NOTAM_KEY);
      if (!notamId) return f;
      const cached = prevByKey.get(cacheKeyForFeature(notamId, props));
      const freshMeta = fetchedByNotam.get(notamId);
      const extra = freshMeta ?? cached;
      if (!extra) return f;
      return {
        ...f,
        properties: {
          ...props,
          ...extra,
        },
      };
    }),
  };
}
