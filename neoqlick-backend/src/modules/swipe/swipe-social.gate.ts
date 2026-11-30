import {
  applyDecorators,
  Injectable,
  NotFoundException,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AppRequest } from '../../common/types/request.js';
import type { SocialFeature } from './swipe-social.rules.js';
import { SwipeSocialService } from './swipe-social.service.js';

export const SOCIAL_FEATURE_KEY = 'swipeSocialFeature';
export const SOCIAL_NEVER_OFF_KEY = 'swipeSocialNeverOff';

/** The route belongs to a social feature: 404 for anyone the switch does not let in. */
export const SocialFeatureGate = (feature: SocialFeature) =>
  applyDecorators(SetMetadata(SOCIAL_FEATURE_KEY, feature), UseGuards(SocialGateGuard));

/**
 * The route answers whatever the stage (6.2.1.9): it overrides a gate on its controller. Read from
 * the handler only, so a mark on a class never opens its routes.
 */
export const SocialNeverOff = () => SetMetadata(SOCIAL_NEVER_OFF_KEY, true);

/** Answers 404, as if the route did not exist, when the feature is off for the caller. */
@Injectable()
export class SocialGateGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly social: SwipeSocialService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const handler = context.getHandler();
    if (this.reflector.get<boolean | undefined>(SOCIAL_NEVER_OFF_KEY, handler)) {
      return true;
    }
    const feature = this.reflector.getAllAndOverride<SocialFeature | undefined>(
      SOCIAL_FEATURE_KEY,
      targets,
    );
    if (!feature) return true;
    const { user } = context.switchToHttp().getRequest<AppRequest>();
    if (!user || !(await this.social.isOn(feature, user))) throw new NotFoundException();
    return true;
  }
}
