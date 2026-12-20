import { Injectable } from '@nestjs/common';

/** The body IndexNow takes. */
export interface IndexNowRequest {
  host: string;
  key: string;
  keyLocation: string;
  urlList: string[];
}

/** One request to the IndexNow endpoint. Injectable so that no test reaches the network. */
export abstract class IndexNowClient {
  /** The HTTP status of the answer; throws when there is none (network error, timeout). */
  abstract submit(endpoint: string, body: IndexNowRequest): Promise<number>;
}

export const INDEXNOW_TIMEOUT_MS = 10_000;

@Injectable()
export class FetchIndexNowClient extends IndexNowClient {
  async submit(endpoint: string, body: IndexNowRequest): Promise<number> {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(INDEXNOW_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.status;
  }
}
