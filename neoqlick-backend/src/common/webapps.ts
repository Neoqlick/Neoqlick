/** Neoqlick's 18+ apps, each on its subdomain. */
export const WEBAPPS = ['videochat', 'swipe', 'cruising'] as const;
export type Webapp = (typeof WEBAPPS)[number];

export function isWebapp(app: string | null | undefined): app is Webapp {
  return (WEBAPPS as readonly string[]).includes(app ?? '');
}
