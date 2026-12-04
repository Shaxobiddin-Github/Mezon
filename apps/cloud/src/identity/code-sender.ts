import type { CodeChannel, PlatformLocale } from '@mezon/contracts';

export interface LoginCodeMessage {
  readonly phone: string;
  readonly code: string;
  readonly locale: PlatformLocale;
  readonly ttlSec: number;
  /** The wording to deliver, already filled in from the editable template. */
  readonly text: string;
}

/**
 * The one seam between sign-in and whoever delivers the code. Connecting an SMS provider means
 * writing one class with this shape; nothing else in the identity code changes.
 */
export interface LoginCodeSender {
  readonly channel: CodeChannel;
  send(message: LoginCodeMessage): Promise<void>;
}

/**
 * Test channel: nothing is sent and the API returns the code in its answer. For staging and for
 * the time before a provider contract exists. Never enabled in production by accident: the
 * configuration demands an explicit acknowledgement there.
 */
export class TestLoginCodeSender implements LoginCodeSender {
  readonly channel = 'test' as const;

  send(): Promise<void> {
    return Promise.resolve();
  }
}
