import { describe, expect, it } from 'vitest';
import { splitSpotTips } from './spot-tips';

const ES =
  'Datos de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL). Comprueba el horario antes de ir.';

describe('splitSpotTips', () => {
  it('shows the imported attribution and reminder as the source, with no tips', () => {
    expect(splitSpotTips(ES)).toEqual({ tips: null, source: ES });
  });

  it('takes the attribution in all six languages with its reminder', () => {
    const texts = [
      'OpenStreetMap data (© OpenStreetMap contributors, ODbL). Check the opening hours before you go.',
      'Données OpenStreetMap (© contributeurs d’OpenStreetMap, ODbL). Vérifiez les horaires avant d’y aller.',
      'OpenStreetMap-Daten (© OpenStreetMap-Mitwirkende, ODbL). Prüfe die Öffnungszeiten, bevor du gehst.',
      'Dati OpenStreetMap (© contributori di OpenStreetMap, ODbL). Controlla gli orari prima di andare.',
      'Dados do OpenStreetMap (© colaboradores do OpenStreetMap, ODbL). Verifica o horário antes de ir.',
    ];
    for (const text of [ES, ...texts]) {
      expect(splitSpotTips(text)).toEqual({ tips: null, source: text });
    }
  });

  it('keeps a member tip whole, before or after the attribution, without losing a character', () => {
    expect(splitSpotTips(`Ve por la izquierda. ${ES}`)).toEqual({
      tips: 'Ve por la izquierda.',
      source: ES,
    });
    expect(splitSpotTips(`${ES}\nLlega temprano,\nhay sitio.`)).toEqual({
      tips: 'Llega temprano,\nhay sitio.',
      source: ES,
    });
    // A tip on the line above, without punctuation.
    expect(splitSpotTips(`Ve por la izquierda\n${ES}\nY al fondo`)).toEqual({
      tips: 'Ve por la izquierda\nY al fondo',
      source: ES,
    });
  });

  it('takes the attribution alone when there is no reminder, and "ODbL 1.0" or a URL in it', () => {
    const a = 'Datos de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL 1.0).';
    const b =
      'OpenStreetMap data (© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright).';
    expect(splitSpotTips(a)).toEqual({ tips: null, source: a });
    expect(splitSpotTips(b)).toEqual({ tips: null, source: b });
  });

  it('leaves anything that is not exactly the importer’s sentence under Tips', () => {
    for (const tip of [
      'Go left at the kiosk.',
      'Mira el mapa de OpenStreetMap antes de ir.',
      'Check OpenStreetMap: the ODbL data is good (© me, I think). Come early.',
      'Tip from a friend Datos de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL).',
      'Datos de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL) y mi consejo.',
    ]) {
      expect(splitSpotTips(tip)).toEqual({ tips: tip, source: null });
    }
  });

  it('keeps a member sentence that follows the attribution, not taking it as the reminder', () => {
    const attribution = 'Datos de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL).';
    expect(splitSpotTips(`${attribution} Comprueba la zona del fondo.`)).toEqual({
      tips: 'Comprueba la zona del fondo.',
      source: attribution,
    });
  });

  it('returns nothing for empty values', () => {
    expect(splitSpotTips(null)).toEqual({ tips: null, source: null });
    expect(splitSpotTips('  ')).toEqual({ tips: null, source: null });
  });
});
