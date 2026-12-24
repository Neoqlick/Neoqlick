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
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  NotificationCentreService,
  type NotificationView,
  type PreferencesView,
} from './notification-centre.service.js';
import {
  appParamSchema,
  checkDeviceSchema,
  deviceIdParamSchema,
  devicesQuerySchema,
  listQuerySchema,
  preferencesPatchSchema,
  readAllSchema,
  readSchema,
  releaseDeviceSchema,
  subscribeSchema,
  unsubscribeSchema,
  type AppParam,
  type CheckDeviceInput,
  type DeviceIdParam,
  type DevicesQuery,
  type ListQuery,
  type PreferencesPatch,
  type ReadAllInput,
  type ReadInput,
  type ReleaseDeviceInput,
  type SubscribeInput,
  type UnsubscribeInput,
} from './notifications.schemas.js';

/**
 * The notification centre and push devices of the three apps. Any signed-in account, with no entry
 * gate (like `/adult/blocks`): the list holds only what the apps wrote for the person.
 */
@ApiTags('notifications')
@ApiBearerAuth()
@Roles('CLIENT', 'ADMIN')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly centre: NotificationCentreService) {}

  @Get()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  list(
    @CurrentUser() user: AuthUser,
    @Query({ schema: listQuerySchema }) query: ListQuery,
  ): Promise<{ items: NotificationView[]; nextCursor: string | null }> {
    return this.centre.list(user.id, query);
  }

  @Get('unread')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  unread(@CurrentUser() user: AuthUser) {
    return this.centre.unread(user.id);
  }

  @Post('read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  read(
    @CurrentUser() user: AuthUser,
    @Body({ schema: readSchema }) body: ReadInput,
  ): Promise<void> {
    return this.centre.markRead(user.id, body.ids);
  }

  @Post('read-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  readAll(
    @CurrentUser() user: AuthUser,
    @Body({ schema: readAllSchema }) body: ReadAllInput,
  ): Promise<void> {
    return this.centre.markAllRead(user.id, body.app);
  }

  @Get('preferences')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  preferences(@CurrentUser() user: AuthUser): Promise<PreferencesView> {
    return this.centre.preferencesOf(user.id);
  }

  @Patch('preferences')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  patchPreferences(
    @CurrentUser() user: AuthUser,
    @Body({ schema: preferencesPatchSchema }) body: PreferencesPatch,
  ): Promise<PreferencesView> {
    return this.centre.patchPreferences(user.id, body);
  }

  /** The VAPID public key and the caller's devices (never their endpoints). */
  @Get('push')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  devices(
    @CurrentUser() user: AuthUser,
    @Query({ schema: devicesQuerySchema }) query: DevicesQuery,
  ) {
    return this.centre.devicesOf(user.id, query.appHost);
  }

  /**
   * This browser's device for `:app`, which the website's Server Action fills from its own route
   * folder (and `appHost` from the host it runs on). `409` while push is off on the server or the app's rules are old.
   */
  @Put('push/:app')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  subscribe(
    @CurrentUser() user: AuthUser,
    @Param({ schema: appParamSchema }) params: AppParam,
    @Body({ schema: subscribeSchema }) body: SubscribeInput,
  ): Promise<void> {
    return this.centre.subscribe(user.id, params.app, body);
  }

  /**
   * Whether this browser's subscription is stored for the caller and `:app`. A POST so the endpoint
   * (a capability URL) stays out of the query string and the request line.
   */
  @Post('push/:app/check')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  checkDevice(
    @CurrentUser() user: AuthUser,
    @Param({ schema: appParamSchema }) params: AppParam,
    @Body({ schema: checkDeviceSchema }) body: CheckDeviceInput,
  ): Promise<{ stored: boolean }> {
    return this.centre.deviceStored(user.id, params.app, body.endpoint, body.appHost);
  }

  /**
   * This browser's subscription was another account's (someone who did not sign out): their device
   * goes, and the browser drops it. Whoever holds the endpoint is that browser: it is a capability
   * URL, and subscribing moves a device in the same way.
   */
  @Post('push/release')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  releaseDevice(
    @CurrentUser() user: AuthUser,
    @Body({ schema: releaseDeviceSchema }) body: ReleaseDeviceInput,
  ): Promise<{ released: boolean }> {
    return this.centre.releaseDevice(user.id, body.endpoint);
  }

  @Delete('push')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  unsubscribe(
    @CurrentUser() user: AuthUser,
    @Body({ schema: unsubscribeSchema }) body: UnsubscribeInput,
  ): Promise<void> {
    return this.centre.unsubscribe(user.id, body.endpoint);
  }

  @Delete('push/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  removeDevice(
    @CurrentUser() user: AuthUser,
    @Param({ schema: deviceIdParamSchema }) params: DeviceIdParam,
  ): Promise<void> {
    return this.centre.removeDevice(user.id, params.id);
  }
}
