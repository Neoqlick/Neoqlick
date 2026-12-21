/**
 * The time sticker's text: the device's local time, hour and minute, in the page's language
 * (24 hours or 12 as that language writes it). Read once, when the sticker is added.
 */
export function formatTime(date: Date, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' }).format(date);
  }
}
