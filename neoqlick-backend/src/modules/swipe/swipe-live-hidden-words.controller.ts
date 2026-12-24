import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  addHiddenWordsSchema,
  hiddenWordsQuerySchema,
  type AddHiddenWordsInput,
  type HiddenWordsQuery,
} from './swipe-live-hidden-words.schemas.js';
import {
  SwipeLiveHiddenWordsService,
  type HiddenWordsPage,
} from './swipe-live-hidden-words.service.js';

/**
 * The words a member hides from the comments of their Lives. Not under `/swipe/live`, where an old
 * API would read the path as `live/:id`. Private to the caller; 30 a minute, with the gate of the
 * profile's own routes (terms accepted, not suspended).
 */
@ApiTags('swipe: live')
@ApiBearerAuth()
@Roles('CLIENT', 'ADMIN')
@Controller('swipe/hidden-words')
export class SwipeLiveHiddenWordsController {
  constructor(private readonly words: SwipeLiveHiddenWordsService) {}

  @Get()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  list(
    @CurrentUser() user: AuthUser,
    @Query({ schema: hiddenWordsQuerySchema }) query: HiddenWordsQuery,
  ): Promise<HiddenWordsPage> {
    return this.words.list(user.id, query.after);
  }

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  add(
    @CurrentUser() user: AuthUser,
    @Body({ schema: addHiddenWordsSchema }) body: AddHiddenWordsInput,
  ): Promise<void> {
    return this.words.add(user.id, body.words);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  remove(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.words.remove(user.id, params.id);
  }
}
