const GIBS_WMTS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const GOES_REFRESH_MINUTES = 5;

export const GIBS_SOURCES = {
  'goes-geocolor': {
    layer: 'GOES-East_ABI_GeoColor',
    name: 'GOES-Leste / ABI GeoColor',
    short: 'GOES GeoColor',
    zoom: 7,
    viewZoom: 6,
    extension: 'png',
    resolution: '≈ 1 km',
    detail: 'Quadros de 10 min',
    hint: 'Cores durante o dia e infravermelho à noite. O processamento atrasa a publicação dos quadros.',
    attribution: 'NOAA / CIRA · <a href="https://nasa-gibs.github.io/gibs-api-docs/">NASA EOSDIS GIBS</a>',
  },
  'goes-infrared': {
    layer: 'GOES-East_ABI_Band13_Clean_Infrared',
    name: 'GOES-Leste / ABI infravermelho',
    short: 'GOES infravermelho',
    zoom: 6,
    viewZoom: 5,
    extension: 'png',
    resolution: '≈ 2 km',
    detail: 'Quadros de 10 min',
    hint: 'Registra a temperatura do topo das nuvens de dia e de noite. Há atraso entre captura e publicação.',
    attribution: 'NOAA / NASA SPoRT · <a href="https://nasa-gibs.github.io/gibs-api-docs/">NASA EOSDIS GIBS</a>',
  },
  'viirs-noaa21': {
    layer: 'VIIRS_NOAA21_CorrectedReflectance_TrueColor',
    name: 'NOAA-21 / VIIRS',
    short: 'VIIRS NOAA-21',
    zoom: 9,
    viewZoom: 8,
    extension: 'jpeg',
    resolution: '375 m',
    detail: 'Mosaico diário',
    hint: 'Cor natural para observação regional. O mosaico é preenchido ao longo do dia, conforme o satélite passa e as imagens são publicadas.',
    attribution: 'NOAA-21 / VIIRS · <a href="https://nasa-gibs.github.io/gibs-api-docs/">NASA EOSDIS GIBS</a>',
    daily: true,
  },
};

function frameTime(ms, daily) {
  const iso = new Date(ms).toISOString();
  return daily ? iso.slice(0, 10) : iso.replace('.000Z', 'Z');
}

// DescribeDomains supplies intervals and individual timestamps. Walk only the requested window.
export function listedFrameTimes(domain, from, to, daily) {
  const step = daily ? DAY : 10 * MINUTE;
  const interval = daily ? 'P1D' : 'PT10M';
  const times = new Set();
  for (const entry of domain.split(',')) {
    const [first, last, period] = entry.trim().split('/');
    const start = Date.parse(first);
    const end = last ? Date.parse(last) : start;
    if (!Number.isFinite(start) || !Number.isFinite(end) || (last && period !== interval)) continue;
    const firstInWindow = start + Math.max(0, Math.ceil((from - start) / step)) * step;
    for (let time = firstInWindow; time <= Math.min(to, end); time += step) {
      times.add(time);
    }
  }
  return [...times].sort((a, b) => b - a).map(time => frameTime(time, daily));
}

export function gibsTileUrl(source, time, z = '{z}', y = '{y}', x = '{x}') {
  return `${GIBS_WMTS}/${source.layer}/default/${time}/GoogleMapsCompatible_Level${source.zoom}/${z}/${y}/${x}.${source.extension}`;
}

async function hasImageAtPoint(source, time, point, signal) {
  const tiles = 2 ** source.zoom;
  const column = (point.lng + 180) / 360 * tiles;
  const row = (1 - Math.asinh(Math.tan(point.lat * Math.PI / 180)) / Math.PI) / 2 * tiles;
  const x = Math.floor(column);
  const y = Math.floor(row);
  const response = await fetch(gibsTileUrl(source, time, source.zoom, y, x), { signal });
  if (response.status === 404) return false;
  if (!response.ok) throw Error('Bloco indisponível no NASA GIBS.');

  const image = await createImageBitmap(await response.blob());
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    const px = Math.floor((column - x) * image.width);
    const py = Math.floor((row - y) * image.height);
    context.drawImage(image, px, py, 1, 1, 0, 0, 1, 1);
    const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
    // A tile can exist while the point is outside the published swath.
    return alpha > 0 && Math.max(red, green, blue) >= 8;
  } finally {
    image.close();
  }
}

export async function latestGibsFrame(source, point, after, cancelSignal) {
  const step = source.daily ? DAY : 10 * MINUTE;
  const to = Math.floor(Date.now() / step) * step;
  const from = to - (source.daily ? 7 * DAY : 6 * 60 * MINUTE);
  const window = `${frameTime(from, source.daily)}--${frameTime(to, source.daily)}`;
  const url = `${GIBS_WMTS}/1.0.0/${source.layer}/default/GoogleMapsCompatible_Level${source.zoom}/all/${window}.xml`;
  const signal = AbortSignal.any([cancelSignal, AbortSignal.timeout(12_000)]);
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error('Catálogo NASA GIBS indisponível.');
  const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
  const domain = xml.getElementsByTagNameNS('*', 'Domain')[0];
  if (!domain) throw Error('Resposta inesperada do catálogo NASA GIBS.');

  const candidates = listedFrameTimes(domain.textContent, from, to, source.daily)
    .filter(time => !after || time > after)
    .slice(0, 8);
  for (const time of candidates) {
    if (await hasImageAtPoint(source, time, point, signal)) return time;
  }
  return null;
}
