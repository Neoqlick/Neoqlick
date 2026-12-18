import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { InboxService, type InboxView } from './inbox.service.js';
import { inboxQuerySchema, type InboxQuery } from './inbox.schemas.js';

/** A person's own conversations across the apps they have entered: read only, no text. */
@ApiTags('inbox')
@ApiBearerAuth()
@Roles('CLIENT', 'ADMIN')
@Controller('inbox')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  list(
    @CurrentUser() user: AuthUser,
    @Query({ schema: inboxQuerySchema }) query: InboxQuery,
  ): Promise<InboxView> {
    return this.inbox.list(user.id, query);
  }
}
