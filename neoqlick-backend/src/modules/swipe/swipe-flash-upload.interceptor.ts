import {
  Injectable,
  PayloadTooLargeException,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { overlayInvalid } from './swipe-flash-overlay.js';
import { MAX_UPLOAD_BYTES } from './swipe.schemas.js';

/** What the wrapped middleware leaves on the request when the `overlay` part was the one too large. */
interface Tagged {
  flashOverlayTooLarge?: boolean;
}

/** A multer error carries the field whose part went over its limit. */
interface MulterLikeError {
  code?: string;
  field?: string;
}

type Next = (error?: unknown) => void;
type Middleware = (req: unknown, res: unknown, next: Next) => void;

/** A text field may be this long: the stickers and texts are read by the service, with their own codes. */
const FIELD_BYTES = 64 * 1024;

const Base = FileFieldsInterceptor(
  [
    { name: 'file', maxCount: 1 },
    { name: 'overlay', maxCount: 1 },
  ],
  { limits: { fileSize: MAX_UPLOAD_BYTES, files: 2, fieldSize: FIELD_BYTES, fields: 40 } },
);

/**
 * The upload of a Flash: the `file` and, optionally, an `overlay` (both held in memory until they
 * have been checked). An `overlay` over the size the server reads is `OVERLAY_INVALID`, not the
 * generic "too large" (multer says which part it was); any other part, a third file or a long field
 * is a plain 400 or 413 as before.
 */
@Injectable()
export class FlashUploadInterceptor extends Base {
  private patched = false;

  /** Wraps the upload middleware once, so the part that went over its limit is known. */
  private watchOverlay(): void {
    if (this.patched) return;
    this.patched = true;
    const instance = (this as unknown as { multer?: { fields?: (fields: unknown) => Middleware } })
      .multer;
    // This reaches into a protected field of the mixin in `@nestjs/platform-express` 12.3.3. If a
    // later version moves it, the request is left unpatched and an overlay over its limit answers a
    // plain 413 instead of `OVERLAY_INVALID`; the e2e "refuses an overlay sent as text, and one over
    // 10 MB of upload" in `swipe-flash-composer.e2e-spec.ts` fails then, so the change is noticed.
    if (typeof instance?.fields !== 'function') return;
    const fields = instance.fields.bind(instance);
    instance.fields = (parts: unknown) => {
      const middleware = fields(parts);
      return (req, res, next) =>
        middleware(req, res, (error) => {
          const found = error as MulterLikeError | undefined;
          if (found?.code === 'LIMIT_FILE_SIZE' && found.field === 'overlay') {
            (req as Tagged).flashOverlayTooLarge = true;
          }
          next(error);
        });
    };
  }

  override async intercept(context: ExecutionContext, next: CallHandler) {
    this.watchOverlay();
    try {
      return await super.intercept(context, next);
    } catch (error) {
      const request = context.switchToHttp().getRequest<Tagged>();
      if (error instanceof PayloadTooLargeException && request.flashOverlayTooLarge) {
        throw overlayInvalid();
      }
      throw error;
    }
  }
}
