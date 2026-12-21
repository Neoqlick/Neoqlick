import type { Page } from '@playwright/test';

/** The Options sheet of the composer's share step (the page is in Spanish). */
export const shareOptions = (page: Page) => page.getByRole('dialog', { name: 'Opciones' });

/** Does something in the Options sheet, opened with its button and closed after. */
export async function inShareOptions(page: Page, act: () => Promise<void>) {
  await page.getByRole('button', { name: 'Opciones' }).click();
  await act();
  await shareOptions(page).getByRole('button', { name: 'Cerrar' }).click();
  await shareOptions(page).waitFor({ state: 'hidden' });
}

/** Writes the description of the Flash that is about to be shared. */
export const describeFlash = (page: Page, text: string) =>
  inShareOptions(page, () => page.getByLabel(/Describe tu Flash/).fill(text));
