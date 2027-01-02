import { Global, Module } from '@nestjs/common';
import { VideoQueue } from './video-queue.js';
import { VideoTools } from './video-tools.js';

/** The one video queue of the server, shared by every app that transcodes videos. */
@Global()
@Module({ providers: [VideoQueue, VideoTools], exports: [VideoQueue, VideoTools] })
export class MediaModule {}
