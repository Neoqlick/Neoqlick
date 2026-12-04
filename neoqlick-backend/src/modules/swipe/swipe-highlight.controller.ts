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
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  archiveQuerySchema,
  createHighlightSchema,
  deleteArchivedSchema,
  deleteWholeArchiveSchema,
  type DeleteArchivedInput,
  type DeleteWholeArchiveInput,
  highlightItemParamSchema,
  highlightParamSchema,
  patchHighlightSchema,
  reportItemSchema,
  type ArchiveQuery,
  type CreateHighlightInput,
  type HighlightItemParam,
  type HighlightParam,
  type PatchHighlightInput,
  type ReportItemInput,
} from './swipe-highlight.schemas.js';
import { SwipeHighlightService } from './swipe-highlight.service.js';

const webp = (bytes: Buffer) =>
  new StreamableFile(bytes, { type: 'image/webp', length: bytes.length });

/**
 * The archive and the Destacados of Flashes (architecture 6.2.1.20). Every answer carries
 * `no-store, private` and no referrer (`flashPrivateHeaders` reads the paths), and no id of these
 * routes reaches a log. The author's own reads work while suspended and on old terms, as My Flashes does.
 */
@ApiTags('swipe: destacados')
@ApiBearerAuth()
@Roles('CLIENT', 'ADMIN')
@Controller('swipe')
export class SwipeHighlightController {
  constructor(private readonly highlights: SwipeHighlightService) {}

  /** The author's ended Flashes with a kept file, 24 a page. */
  @Get('archive')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  archive(
    @CurrentUser() user: AuthUser,
    @Query({ schema: archiveQuerySchema }) query: ArchiveQuery,
  ) {
    return this.highlights.archivePage(user.id, query.page);
  }

  /** The author's own archived file; 404 for anyone else. */
  @Get('archive/:id/file')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async archiveFile(
    @CurrentUser() user: AuthUser,
    @Param({ schema: highlightParamSchema }) params: HighlightParam,
    @Req() req: { method: string },
  ): Promise<StreamableFile> {
    return webp(await this.highlights.archiveFile(user.id, params.id, req.method));
  }

  /** Several at once (1 to 50 ids, in one transaction): the caller's own only, the others are skipped. */
  @Post('archive/delete')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  deleteArchived(
    @CurrentUser() user: AuthUser,
    @Body({ schema: deleteArchivedSchema }) body: DeleteArchivedInput,
  ): Promise<{ deleted: number }> {
    return this.highlights.deleteArchived(user.id, body.ids);
  }

  /** The whole archive, with `{ confirm: "DELETE_ARCHIVE" }`; an emptied Destacado goes with its cover. */
  @Delete('archive')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  deleteWholeArchive(
    @CurrentUser() user: AuthUser,
    @Body({ schema: deleteWholeArchiveSchema }) _body: DeleteWholeArchiveInput,
  ): Promise<{ deleted: number; more: boolean }> {
    return this.highlights.deleteWholeArchive(user.id);
  }

  /** Takes a Flash out of the archive and every Destacado: 204 for anything, idempotent. */
  @Delete('archive/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  deleteFromArchive(
    @CurrentUser() user: AuthUser,
    @Param({ schema: highlightParamSchema }) params: HighlightParam,
  ): Promise<void> {
    return this.highlights.deleteFromArchive(user.id, params.id);
  }

  /** The author's own Destacados. Declared before the routes with an id. */
  @Get('highlights/mine')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  mine(@CurrentUser() user: AuthUser) {
    return this.highlights.mine(user.id);
  }

  @Post('highlights')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createHighlightSchema }) body: CreateHighlightInput,
  ): Promise<{ id: string }> {
    return this.highlights.create(user.id, body);
  }

  @Patch('highlights/:id')
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  update(
    @CurrentUser() user: AuthUser,
    @Param({ schema: highlightParamSchema }) params: HighlightParam,
    @Body({ schema: patchHighlightSchema }) body: PatchHighlightInput,
  ): Promise<{ id: string; deleted: boolean }> {
    return this.highlights.update(user.id, params.id, body);
  }

  /** 204 for anything, idempotent: the Flashes fall back to the archive rules. */
  @Delete('highlights/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  remove(
    @CurrentUser() user: AuthUser,
    @Param({ schema: highlightParamSchema }) params: HighlightParam,
  ): Promise<void> {
    return this.highlights.remove(user.id, params.id);
  }

  /** The viewer's read: only the Flashes this viewer may see; 404 when there is none. */
  @Get('highlights/:id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  view(
    @CurrentUser() user: AuthUser,
    @Param({ schema: highlightParamSchema }) params: HighlightParam,
  ) {
    return this.highlights.view(user.id, params.id);
  }

  /** The cover, with the access of the Destacado. */
  @Get('highlights/:id/cover')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async cover(
    @CurrentUser() user: AuthUser,
    @Param({ schema: highlightParamSchema }) params: HighlightParam,
    @Req() req: { method: string },
  ): Promise<StreamableFile> {
    return webp(await this.highlights.cover(user.id, params.id, req.method));
  }

  /** One Flash's file, through the website's server only: every call checks the access again. */
  @Get('highlights/:id/items/:flashId/file')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async itemFile(
    @CurrentUser() user: AuthUser,
    @Param({ schema: highlightItemParamSchema }) params: HighlightItemParam,
    @Req() req: { method: string },
  ): Promise<StreamableFile> {
    return webp(await this.highlights.itemFile(user.id, params.id, params.flashId, req.method));
  }

  @Post('highlights/:id/items/:flashId/report')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  report(
    @CurrentUser() user: AuthUser,
    @Param({ schema: highlightItemParamSchema }) params: HighlightItemParam,
    @Body({ schema: reportItemSchema }) body: ReportItemInput,
  ): Promise<void> {
    return this.highlights.report(user.id, params.id, params.flashId, body);
  }
}
