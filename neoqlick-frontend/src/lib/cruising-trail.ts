import type { Crumb } from './structured-data';

/** One step of a Cruising page's trail: its name and its address on the app's host (no language). */
export type TrailStep = { name: string; path: string };

/**
 * The trail of a Cruising place page, from "Places" down to the page itself: the one list the
 * visible breadcrumb and its `BreadcrumbList` are both made from.
 */
export function placesTrail(input: {
  places: string;
  country?: { code: string; name: string };
  city?: { slug: string; name: string };
  spot?: { slug: string; name: string };
}): TrailStep[] {
  const steps: TrailStep[] = [{ name: input.places, path: '/places' }];
  if (input.country) {
    steps.push({ name: input.country.name, path: `/places/${input.country.code.toLowerCase()}` });
    if (input.city) {
      steps.push({
        name: input.city.name,
        path: `/places/${input.country.code.toLowerCase()}/${input.city.slug}`,
      });
    }
  }
  if (input.spot) steps.push({ name: input.spot.name, path: `/spots/${input.spot.slug}` });
  return steps;
}

/** The visible breadcrumb: a link for each step but the last, which is the current page. */
export function trailItems(trail: readonly TrailStep[]): { name: string; href?: string }[] {
  return trail.map((step, index) => ({
    name: step.name,
    ...(index < trail.length - 1 ? { href: `/cruising${step.path}` } : {}),
  }));
}

/** The same steps with absolute addresses, for the structured data. */
export function trailCrumbs(trail: readonly TrailStep[], url: (path: string) => string): Crumb[] {
  return trail.map((step) => ({ name: step.name, url: url(step.path) }));
}
