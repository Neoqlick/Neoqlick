import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  ownEndedFlashWhere,
  ownLiveFlashWhere,
  viewableFlashWhere,
  type CircleViewer,
} from './swipe-flash.viewable.js';
import { SwipeFlashLifeRepository, type TrayPersonRow } from './swipe-flash-life.repository.js';
import { SwipeHighlightRepository } from './swipe-highlight.repository.js';
import { TRAY_FLASHES_MAX, TRAY_PEOPLE_MAX } from './swipe-flash.rules.js';

/** Where the viewer taps the sticker: the Flash and the way they reach it. */
export type PlaceContext =
  | { kind: 'live'; flashId: string }
  | { kind: 'highlight'; flashId: string; highlightId: string }
  | { kind: 'archive'; flashId: string };

/** The place of the header: the Flash's own columns, never the search service's. */
export interface PlaceHeader {
  key: string;
  name: string;
  kind: string | null;
  lat: number;
  lon: number;
}

/** A uuid that no row has: a malformed request reads what a missing one reads. */
export const NO_FLASH = '00000000-0000-0000-0000-000000000000';

const HEADER = {
  placeKey: true,
  placeName: true,
  placeKind: true,
  placeLat: true,
  placeLon: true,
} as const;

/** The reads of the place page. Only here does the page touch the database. */
@Injectable()
export class SwipePlacesRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly highlights: SwipeHighlightRepository,
    private readonly life: SwipeFlashLifeRepository,
  ) {}

  /**
   * The place the named Flash carries, if the viewer may see that Flash in that context and its key
   * is `key`: live (the tray's predicate with an `ONCE` one already served still in, and a file the
   * viewer was served), the author's own live Flash, an item of the named Destacado, or the author's
   * own archive. Null for everything else.
   */
  async header(
    viewer: CircleViewer,
    context: PlaceContext,
    key: string,
    now: Date,
  ): Promise<PlaceHeader | null> {
    const row = await this.prisma.swipeFlash.findFirst({
      where: { id: context.flashId, placeKey: key, ...(await this.visible(viewer, context, now)) },
      select: HEADER,
    });
    if (!row || row.placeKey === null || row.placeName === null) return null;
    if (row.placeLat === null || row.placeLon === null) return null;
    return {
      key: row.placeKey,
      name: row.placeName,
      kind: row.placeKind,
      lat: row.placeLat,
      lon: row.placeLon,
    };
  }

  private async visible(
    viewer: CircleViewer,
    context: PlaceContext,
    now: Date,
  ): Promise<Record<string, unknown>> {
    if (context.kind === 'live') {
      return {
        OR: [
          {
            AND: [
              viewableFlashWhere(viewer, now, 'INCLUDE'),
              { views: { some: { viewerId: viewer.id, servedAt: { not: null } } } },
            ],
          },
          ownLiveFlashWhere(viewer.id, now),
        ],
      };
    }
    if (context.kind === 'archive') {
      return { ...ownEndedFlashWhere(viewer.id), archivedAt: { not: null } };
    }
    const found = await this.highlights.itemWhere(viewer, context.highlightId, now);
    return {
      AND: [found?.where ?? { id: NO_FLASH }],
      highlightItems: { some: { highlightId: context.highlightId } },
    };
  }

  /** The people at the place whose Flashes the viewer may open now: the tray's circles, one place. */
  circles(viewer: CircleViewer, key: string, now: Date): Promise<TrayPersonRow[]> {
    return this.life.trayAt(viewer, now, key, TRAY_PEOPLE_MAX, TRAY_FLASHES_MAX);
  }
}
