import { jsonLdText, type JsonLdNode } from '@/lib/structured-data';

/**
 * The only place that writes structured data into a page. The block is data, not script, so the
 * CSP's nonce does not apply to it; `jsonLdText` escapes what could close the tag.
 */
export function JsonLd({ data }: { data: JsonLdNode }) {
  return (
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(data) }} />
  );
}
