/**
 * Spots imported from OpenStreetMap carry its attribution (ODbL) in `tips`, optionally followed by
 * a reminder to check the hours. That text is a source line, not a tip: it stays visible (the
 * licence asks for it) but not under "Tips". Only the importer's own sentence is taken, at the
 * start of the text, of a line or of a sentence; anything else stays whole under "Tips".
 */

/** "Datos de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL)." and its translations. */
const ATTRIBUTION =
  String.raw`(?:\p{L}+ ){0,2}OpenStreetMap(?:-\p{L}+| \p{L}+)?\s*` +
  String.raw`\([^()\n]{0,80}©[^()\n]{0,80}OpenStreetMap[^()\n]{0,80}ODbL[^()\n]{0,80}\)\.`;

/** One short reminder per language ("Comprueba el horario antes de ir."), a whole sentence. */
const REMINDER = [
  String.raw`Comprueba (?:el )?horario[^\n.!?]{0,30}[.!?]`,
  String.raw`Check (?:the )?(?:opening )?hours[^\n.!?]{0,30}[.!?]`,
  String.raw`V[ée]rifiez? les horaires[^\n.!?]{0,30}[.!?]`,
  String.raw`Pr[üu]fe die [ÖO]ffnungszeiten[^\n.!?]{0,30}[.!?]`,
  String.raw`Controlla gli orari[^\n.!?]{0,30}[.!?]`,
  String.raw`Verifica (?:o )?hor[áa]rio[^\n.!?]{0,30}[.!?]`,
].join('|');

const SOURCE = new RegExp(
  String.raw`(?<=^|\n|[.!?]\s+)(${ATTRIBUTION})(?:(\s+)(${REMINDER}))?(?=\s|$)`,
  'u',
);

export type SpotTips = { tips: string | null; source: string | null };

export function splitSpotTips(text: string | null | undefined): SpotTips {
  const value = text?.trim();
  if (!value) return { tips: null, source: null };
  const match = SOURCE.exec(value);
  if (!match) return { tips: value, source: null };
  const before = value.slice(0, match.index);
  const after = value.slice(match.index + match[0].length).trimStart();
  const source = match[3] ? `${match[1]} ${match[3]}` : match[1]!;
  // Nothing of the member's text is lost: what came before keeps its own line break or space.
  const tips = `${before}${after}`.trim();
  return { tips: tips || null, source };
}
