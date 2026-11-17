/** Who is responsible for the site (from the server's environment; see lib/env.ts). */
export type LegalOwner = {
  name: string;
  /** DNI/NIF, when they choose to publish it. */
  taxId?: string;
  address?: string;
};

export type LegalDocument = {
  title: string;
  /** The page's meta description. */
  description: string;
  updated: string;
  markdown: string;
};
