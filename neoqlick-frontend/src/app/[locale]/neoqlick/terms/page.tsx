import { neoqlickLegalPage, neoqlickLegalMetadata } from '@/components/neoqlick/NeoqlickLegalPage';

export const generateMetadata = neoqlickLegalMetadata('terms');

/** Neoqlick's terms text, in the seven languages of its portal. */
export default neoqlickLegalPage('terms');
