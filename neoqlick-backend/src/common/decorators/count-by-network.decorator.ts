import { SetMetadata } from '@nestjs/common';

export const COUNT_BY_NETWORK_KEY = 'countByNetwork';

/**
 * Rate limits of this route count the visitor's network (the /24 of an IPv4 address, the /48 of an
 * IPv6 one) instead of the address, so a host that rotates addresses inside its range shares one
 * quota. `MemberThrottlerGuard` reads it; a route never picks its own tracker.
 */
export const CountByNetwork = () => SetMetadata(COUNT_BY_NETWORK_KEY, true);
