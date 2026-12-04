import { SetMetadata } from '@nestjs/common';

export const COUNT_BY_SUBSCRIBER_KEY = 'countBySubscriber';

/**
 * Rate limits of this route count one subscriber: the full IPv4 address, or the /64 of an IPv6
 * address (what one home or phone gets, so rotating addresses inside it shares one quota), instead of
 * the raw address. `MemberThrottlerGuard` reads it; a route never picks its own tracker. A /24 is too
 * wide for this: it can be a carrier's whole NAT range.
 */
export const CountBySubscriber = () => SetMetadata(COUNT_BY_SUBSCRIBER_KEY, true);
