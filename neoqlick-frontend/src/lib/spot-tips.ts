/**
 * Spots imported from OpenStreetMap carry its attribution (ODbL) in `tips`, followed by a reminder
 * to check the hours. That text is a source line, not a tip: it stays visible (the licence asks
 * for it) but not under "Tips". A member's own tip, alone or next to it, stays a tip.
 */

const ATTRIBUTION = /OpenStreetMap/i;
const LICENCE = /ODbL/i;
/** The importer's reminder that follows the attribution ("Comprueba el horario antes de ir."). */
const HOURS_REMINDER =
  /^(?:comprueba|check|v[ée]rifie|pr[üu]fe|controlla|verifica)\b[^.!?]*\b(?:horario|hours|horaires|[öo]ffnungszeiten|orari|hor[áa]rio)\b/i;

export type SpotTips = { tips: string | null; source: string | null };

export function splitSpotTips(text: string | null | undefined): SpotTips {
  const value = text?.trim();
  if (!value) return { tips: null, source: null };
  // Sentences, each with its end punctuation; line breaks of a member's tip are kept in `tips`.
  const sentences = value.match(/[^.!?]*(?:\([^)]*\))?[^.!?]*[.!?]+\s*|[^.!?]+$/g) ?? [value];
  const source: string[] = [];
  const rest: string[] = [];
  let afterSource = false;
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    if (ATTRIBUTION.test(sentence) && LICENCE.test(sentence)) {
      source.push(sentence);
      afterSource = true;
    } else if (afterSource && source.length === 1 && HOURS_REMINDER.test(sentence)) {
      source.push(sentence);
    } else {
      rest.push(raw);
      afterSource = false;
    }
  }
  if (source.length === 0) return { tips: value, source: null };
  return { tips: rest.join('').trim() || null, source: source.join(' ') };
}
