import { neoqlickLegalPage, neoqlickLegalMetadata } from '@/components/neoqlick/NeoqlickLegalPage';

export const generateMetadata = neoqlickLegalMetadata('legal');

/** Neoqlick's legal text, in the seven languages of its portal. */
export default neoqlickLegalPage('legal');
