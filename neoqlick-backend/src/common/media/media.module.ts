import { Global, Module } from '@nestjs/common';
import { VideoQueue } from './video-queue.js';

/** The one video queue of the server, shared by every app that transcodes videos. */
@Global()
@Module({ providers: [VideoQueue], exports: [VideoQueue] })
export class MediaModule {}
