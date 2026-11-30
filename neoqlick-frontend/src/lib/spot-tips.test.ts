import { describe, expect, it } from 'vitest';
import { splitSpotTips } from './spot-tips';

const IMPORTED =
  'Datos de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL). Comprueba el horario antes de ir.';

describe('splitSpotTips', () => {
  it('shows the imported attribution as the source, with no tips', () => {
    expect(splitSpotTips(IMPORTED)).toEqual({ tips: null, source: IMPORTED });
  });

  it('keeps a member tip as a tip, before or after the attribution', () => {
    expect(splitSpotTips(`Ve por la izquierda. ${IMPORTED}`)).toEqual({
      tips: 'Ve por la izquierda.',
      source: IMPORTED,
    });
    expect(splitSpotTips(`${IMPORTED}\nLlega temprano, hay sitio.`)).toEqual({
      tips: 'Llega temprano, hay sitio.',
      source: IMPORTED,
    });
  });

  it('leaves a plain tip alone, even one that names OpenStreetMap', () => {
    expect(splitSpotTips('Go left at the kiosk.')).toEqual({
      tips: 'Go left at the kiosk.',
      source: null,
    });
    expect(splitSpotTips('Mira el mapa de OpenStreetMap antes de ir.')).toEqual({
      tips: 'Mira el mapa de OpenStreetMap antes de ir.',
      source: null,
    });
  });

  it('handles the English wording and empty values', () => {
    const en =
      'OpenStreetMap data (© OpenStreetMap contributors, ODbL). Check the opening hours before you go.';
    expect(splitSpotTips(en)).toEqual({ tips: null, source: en });
    expect(splitSpotTips(null)).toEqual({ tips: null, source: null });
    expect(splitSpotTips('  ')).toEqual({ tips: null, source: null });
  });
});
