const WX_DESC: Record<string, string> = {
  MI: 'shallow',
  PR: 'partial',
  BC: 'patches of',
  DR: 'low drifting',
  BL: 'blowing',
  FZ: 'freezing',
};

const WX_PHENOM: Record<string, string> = {
  DZ: 'drizzle',
  RA: 'rain',
  SN: 'snow',
  SG: 'snow grains',
  IC: 'ice crystals',
  PL: 'ice pellets',
  GR: 'hail',
  GS: 'small hail',
  UP: 'unknown precipitation',
  BR: 'mist',
  FG: 'fog',
  FU: 'smoke',
  VA: 'volcanic ash',
  DU: 'dust',
  SA: 'sand',
  HZ: 'haze',
  PY: 'spray',
  PO: 'dust whirls',
  SQ: 'squalls',
  FC: 'funnel cloud',
  SS: 'sandstorm',
  DS: 'duststorm',
};

export interface ParsedWxToken {
  intensity: '' | 'light' | 'heavy';
  vicinity: boolean;
  hasTS: boolean;
  hasSH: boolean;
  descriptors: string[];
  phenoms: string[];
}

const SERIOUS_WX_PHENOMS = new Set(['FC', 'FU', 'VA', 'GR', 'GS', 'SQ', 'SS', 'DS', 'PO', 'PL']);
const SERIOUS_BLOWING_PHENOMS = new Set(['DU', 'SA', 'SN']);

export function parseWxToken(token: string): ParsedWxToken | null {
  let rest = token.trim().toUpperCase();
  if (!rest || rest === 'NSW') return null;

  let intensity: ParsedWxToken['intensity'] = '';
  let vicinity = false;
  if (rest.startsWith('VC')) {
    vicinity = true;
    rest = rest.slice(2);
  } else if (rest.startsWith('-')) {
    intensity = 'light';
    rest = rest.slice(1);
  } else if (rest.startsWith('+')) {
    intensity = 'heavy';
    rest = rest.slice(1);
  }

  let hasTS = false;
  let hasSH = false;
  const descriptors: string[] = [];
  while (rest.length >= 2) {
    const code = rest.slice(0, 2);
    if (code === 'TS') hasTS = true;
    else if (code === 'SH') hasSH = true;
    else if (WX_DESC[code]) descriptors.push(code);
    else break;
    rest = rest.slice(2);
  }

  const phenoms: string[] = [];
  while (rest.length >= 2) {
    const code = rest.slice(0, 2);
    if (!WX_PHENOM[code]) return null;
    phenoms.push(code);
    rest = rest.slice(2);
  }
  if (rest.length || (!phenoms.length && !hasTS && !(vicinity && hasSH))) {
    return null;
  }

  return { intensity, vicinity, hasTS, hasSH, descriptors, phenoms };
}

export function isSeriousWxToken(token: string): boolean {
  const parsed = parseWxToken(token);
  if (!parsed) return false;
  if (parsed.hasTS || parsed.intensity === 'heavy') return true;
  if (parsed.descriptors.includes('FZ')) return true;
  if (parsed.phenoms.some((p) => SERIOUS_WX_PHENOMS.has(p))) return true;
  if (parsed.descriptors.includes('BL') && parsed.phenoms.some((p) => SERIOUS_BLOWING_PHENOMS.has(p))) {
    return true;
  }
  return false;
}

export function decodeWxToken(token: string): string {
  const upper = token.trim().toUpperCase();
  if (!upper || upper === 'NSW') return '';
  if (upper === '+FC') return 'tornado / waterspout';

  const parsed = parseWxToken(upper);
  if (!parsed) return token;

  const { intensity, vicinity, hasTS, hasSH } = parsed;
  const descriptors = parsed.descriptors.map((c) => WX_DESC[c]);
  const phenoms = parsed.phenoms.map((c) => WX_PHENOM[c]);

  const precip = phenoms.join(' and ');
  const parts: string[] = [];
  if (hasTS) {
    parts.push('thunderstorm');
    if (precip) {
      const noun = [intensity, ...descriptors, precip].filter(Boolean).join(' ');
      parts.push('with ' + noun + (hasSH ? ' showers' : ''));
    } else if (intensity) {
      parts.unshift(intensity);
    }
  } else if (hasSH) {
    parts.push([intensity, ...descriptors, precip, 'showers'].filter(Boolean).join(' '));
  } else {
    if (!phenoms.length && !descriptors.length) return token;
    parts.push([intensity, ...descriptors, precip].filter(Boolean).join(' '));
  }

  let text = parts.join(' ');
  if (vicinity) text += ' in vicinity';
  return text;
}

export function decodeWeather(wx: string | null | undefined): string {
  if (!wx || typeof wx !== 'string') return '';
  const items = wx.trim().split(/\s+/).map(decodeWxToken).filter(Boolean);
  if (!items.length) return '';
  const text = items.join(', ');
  return text[0].toUpperCase() + text.slice(1);
}

export type WeatherIconKind =
  | 'tornado'
  | 'thunderstorm'
  | 'squalls'
  | 'freezing'
  | 'snow'
  | 'rain'
  | 'smoke'
  | 'fog'
  | 'clear-day'
  | 'clear-night'
  | 'mostly-sunny-day'
  | 'mostly-clear-night'
  | 'partly-day'
  | 'partly-night'
  | 'mostly-cloudy-day'
  | 'mostly-cloudy-night'
  | 'overcast'
  | 'generic';

export interface WeatherVisual {
  icon: WeatherIconKind;
  serious: boolean;
}

const WX_ICON_RULES: ReadonlyArray<{
  icon: WeatherIconKind;
  match: (p: ParsedWxToken) => boolean;
}> = [
  { icon: 'tornado', match: (p) => p.phenoms.includes('FC') },
  { icon: 'thunderstorm', match: (p) => p.hasTS },
  { icon: 'squalls', match: (p) => p.phenoms.includes('SQ') },
  {
    icon: 'freezing',
    match: (p) =>
      p.descriptors.includes('FZ') || p.phenoms.some((c) => c === 'GR' || c === 'GS' || c === 'PL'),
  },
  { icon: 'snow', match: (p) => p.phenoms.some((c) => c === 'SN' || c === 'SG' || c === 'IC') },
  {
    icon: 'rain',
    match: (p) => p.hasSH || p.phenoms.some((c) => c === 'RA' || c === 'DZ' || c === 'UP'),
  },
  {
    icon: 'smoke',
    match: (p) =>
      p.phenoms.some(
        (c) =>
          c === 'FU' ||
          c === 'VA' ||
          c === 'SS' ||
          c === 'DS' ||
          c === 'DU' ||
          c === 'SA' ||
          c === 'PO' ||
          c === 'HZ'
      ),
  },
  { icon: 'fog', match: (p) => p.phenoms.some((c) => c === 'FG' || c === 'BR' || c === 'PY') },
];

export function classifyWeatherVisual(wx: string | null | undefined): WeatherVisual {
  const tokens = typeof wx === 'string' ? wx.trim().split(/\s+/).filter(Boolean) : [];
  const parsed = tokens.map(parseWxToken).filter((p): p is ParsedWxToken => p !== null);
  const serious = tokens.some(isSeriousWxToken);
  const rule = WX_ICON_RULES.find((r) => parsed.some(r.match));
  return { icon: rule ? rule.icon : 'generic', serious };
}
