import type { AppConfigService } from '../../config/app-config.service.js';
import type { AdultApp } from '../../generated/prisma/enums.js';
import { SWIPE_TERMS_VERSION } from '../swipe/swipe.schemas.js';
import { VIDEOCHAT_TERMS_VERSION } from '../videochat/videochat.schemas.js';

/** The version of an app's rules a person must have accepted to be pushed to or to subscribe. */
export function termsVersionOf(config: AppConfigService, app: AdultApp): string {
  return app === 'CRUISING'
    ? config.cruisingTermsVersion
    : app === 'SWIPE'
      ? SWIPE_TERMS_VERSION
      : VIDEOCHAT_TERMS_VERSION;
}
