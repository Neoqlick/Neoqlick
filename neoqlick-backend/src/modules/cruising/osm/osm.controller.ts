import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Public } from '../../../common/decorators/public.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { idParamSchema, type IdParam } from '../../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../../common/types/auth-user.js';
import {
  applySchema,
  bulkSchema,
  resolveSchema,
  runsQuerySchema,
  startRunSchema,
  venuesQuerySchema,
  type ApplyInput,
  type BulkInput,
  type ResolveInput,
  type RunsQuery,
  type StartRunInput,
  type VenuesQuery,
} from './osm.schemas.js';
import { OsmDataService } from './osm-data.service.js';
import { OsmImportService } from './osm-import.service.js';
import { OsmQueueService } from './osm-queue.service.js';

const MINUTE = 60_000;

/** The team's OpenStreetMap import: runs, the review queue and its decisions. */
@ApiTags('admin: cruising osm')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin/cruising/osm')
export class OsmAdminController {
  constructor(
    private readonly imports: OsmImportService,
    private readonly queue: OsmQueueService,
  ) {}

  @Post('runs')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 3, ttl: 60 * MINUTE } })
  startRun(@CurrentUser() user: AuthUser, @Body({ schema: startRunSchema }) body: StartRunInput) {
    return this.imports.startRun(user, body);
  }

  @Get('runs')
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  runs(@Query({ schema: runsQuerySchema }) query: RunsQuery) {
    return this.imports.listRuns(query);
  }

  @Get('runs/:id')
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  run(@Param({ schema: idParamSchema }) params: IdParam) {
    return this.imports.getRun(params.id);
  }

  @Get('venues')
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  venues(@Query({ schema: venuesQuerySchema }) query: VenuesQuery) {
    return this.queue.list(query);
  }

  @Post('venues/bulk')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: MINUTE } })
  bulk(@CurrentUser() user: AuthUser, @Body({ schema: bulkSchema }) body: BulkInput) {
    return this.queue.bulk(user, body);
  }

  @Get('venues/:id')
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  venue(@Param({ schema: idParamSchema }) params: IdParam) {
    return this.queue.detail(params.id);
  }

  @Post('venues/:id/resolve')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  resolve(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: resolveSchema }) body: ResolveInput,
  ) {
    return this.queue.resolve(user, params.id, body);
  }

  @Post('venues/:id/apply')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  apply(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: applySchema }) body: ApplyInput,
  ) {
    return this.queue.apply(user, params.id, body);
  }

  @Post('venues/:id/keep')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  keep(@CurrentUser() user: AuthUser, @Param({ schema: idParamSchema }) params: IdParam) {
    return this.queue.keep(user, params.id);
  }
}

/** The ODbL file of the imported venues. */
@ApiTags('cruising')
@Public()
@Controller('cruising/osm')
export class OsmPublicController {
  constructor(private readonly data: OsmDataService) {}

  @Get('data')
  @Throttle({ default: { limit: 10, ttl: MINUTE } })
  @Header('Cache-Control', 'public, max-age=3600')
  @Header('Content-Type', 'application/geo+json; charset=utf-8')
  file(): Promise<string> {
    return this.data.file();
  }
}
