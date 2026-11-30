import 'reflect-metadata';
import {
  Controller,
  Get,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppRequest } from '../../common/types/request.js';
import { SocialFeatureGate, SocialNeverOff } from './swipe-social.gate.js';
import { SwipeSocialService } from './swipe-social.service.js';

/** Signs in whoever sends `x-user`; the real guard is global and not under test here. */
class HeaderAuth implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const id = req.headers['x-user'];
    if (typeof id === 'string') {
      req.user = { id, email: `${id}@neoqlick.test`, name: id, role: 'CLIENT' };
    }
    return true;
  }
}

/** The only thing a route author writes: the decorator, no `@UseGuards` of their own. */
@Controller('gate-test')
@UseGuards(HeaderAuth)
class GateTestController {
  @Get('flash')
  @SocialFeatureGate('FLASH')
  gated() {
    return { ok: true };
  }

  @Get('flash/mine')
  @SocialFeatureGate('FLASH')
  @SocialNeverOff()
  neverOff() {
    return { ok: true };
  }

  @Get('open')
  open() {
    return { ok: true };
  }
}

describe('the social gate over HTTP', () => {
  let app: INestApplication;
  const on = new Set<string>();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [GateTestController],
      providers: [
        {
          provide: SwipeSocialService,
          useValue: { isOn: async (_feature: string, user: { id: string }) => on.has(user.id) },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  const get = (path: string, user?: string) => {
    const req = request(app.getHttpServer()).get(path);
    return user ? req.set('x-user', user) : req;
  };

  it('answers 404 to a route that only carries the decorator when the feature is off', async () => {
    on.clear();
    expect((await get('/gate-test/flash', 'ana')).status).toBe(404);
    expect((await get('/gate-test/flash')).status).toBe(404);
  });

  it('answers 200 to the people the switch lets in', async () => {
    on.add('ana');
    expect((await get('/gate-test/flash', 'ana')).status).toBe(200);
    expect((await get('/gate-test/flash', 'bea')).status).toBe(404);
  });

  it('answers 200 on a never-off route in any stage', async () => {
    on.clear();
    expect((await get('/gate-test/flash/mine', 'bea')).status).toBe(200);
    expect((await get('/gate-test/flash/mine')).status).toBe(200);
  });

  it('leaves a route with no gate alone', async () => {
    expect((await get('/gate-test/open')).status).toBe(200);
  });
});
