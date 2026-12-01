import test from 'node:test';
import assert from 'node:assert/strict';
import { GIBS_SOURCES, listedFrameTimes, gibsTileUrl } from '../web/gibs.js';

test('ordena quadros existentes e respeita lacunas e limites do intervalo', () => {
  const domain = [
    '2026-11-19T22:00:00Z/2026-11-20T00:20:00Z/PT10M',
    '2026-11-20T00:40:00Z',
    '2026-11-20T00:40:00Z/2026-11-20T01:10:00Z/PT10M',
  ].join(',');
  const frames = listedFrameTimes(domain, Date.parse('2026-11-20T00:15:00Z'), Date.parse('2026-11-20T00:55:00Z'), false);
  assert.deepEqual(frames, ['2026-11-20T00:50:00Z', '2026-11-20T00:40:00Z', '2026-11-20T00:20:00Z']);
});

test('mantém a data do mosaico diário e a ordem linha/coluna do WMTS', () => {
  const times = listedFrameTimes('2026-11-18/2026-11-21/P1D', Date.parse('2026-11-19'), Date.parse('2026-11-20'), true);
  assert.deepEqual(times, ['2026-11-20', '2026-11-19']);
  const url = gibsTileUrl(GIBS_SOURCES['viirs-noaa21'], times[0], 9, 278, 187);
  assert.match(url, /\/VIIRS_NOAA21_CorrectedReflectance_TrueColor\/default\/2026-11-20\/GoogleMapsCompatible_Level9\/9\/278\/187\.jpeg$/);
});
