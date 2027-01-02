import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  createScheduleSchema,
  scheduleQuerySchema,
  updateScheduleSchema,
  type CreateScheduleInput,
  type ScheduleQuery,
  type UpdateScheduleInput,
} from './swipe-live-schedule.schemas.js';
import {
  SwipeLiveScheduleService,
  type ScheduleCard,
  type SchedulePage,
  type ScheduleListPage,
} from './swipe-live-schedule.service.js';

/**
 * The cards of the Lives to come. Not under `/swipe/live`, where an old API would read the path as
 * `live/:id`. The reads are 120 a minute and what writes 30: a brake on scripts, never a limit of
 * use (nobody schedules or reminds that fast, and the page does not poll the cards).
 */
@ApiTags('swipe: live')
@ApiBearerAuth()
@Roles('CLIENT', 'ADMIN')
@Controller('swipe/live-schedules')
export class SwipeLiveScheduleController {
  constructor(private readonly schedules: SwipeLiveScheduleService) {}

  @Post()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createScheduleSchema }) body: CreateScheduleInput,
  ): Promise<ScheduleCard> {
    return this.schedules.create(user, body);
  }

  /** The caller's own upcoming cards. */
  @Get('mine')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  mine(
    @CurrentUser() user: AuthUser,
    @Query({ schema: scheduleQuerySchema }) query: ScheduleQuery,
  ): Promise<SchedulePage> {
    return this.schedules.mine(user, query.after);
  }

  /** The cards the caller may see, one per host. */
  @Get()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  list(
    @CurrentUser() user: AuthUser,
    @Query({ schema: scheduleQuerySchema }) query: ScheduleQuery,
  ): Promise<ScheduleListPage> {
    return this.schedules.list(user, query.after);
  }

  @Patch(':id')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  update(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: updateScheduleSchema }) body: UpdateScheduleInput,
  ): Promise<ScheduleCard> {
    return this.schedules.update(user, params.id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  remove(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.schedules.remove(user, params.id);
  }

  @Put(':id/reminder')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  remind(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.schedules.remind(user, params.id);
  }

  @Delete(':id/reminder')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  unremind(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.schedules.unremind(user, params.id);
  }
}
