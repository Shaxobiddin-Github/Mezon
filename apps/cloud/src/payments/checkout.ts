import type { DeliveryOrderRow } from '@mezon/db-cloud';
import type { SettingsService } from '../settings/settings-service.js';
import { clickCheckoutUrl, parseClickCredentials } from './click-shop.js';
import { PAYMENT_SETTINGS, paymentSecretKey } from './payment-settings.js';
import { parsePaymeCredentials, paymeCheckoutUrl } from './payme-merchant.js';

export type CheckoutLink =
  | { readonly status: 'ok'; readonly provider: 'payme' | 'click'; readonly url: string }
  /** `cash`: nothing to pay online. `unavailable`: the merchant has not set the provider up. */
  | { readonly status: 'cash' | 'unavailable' };

/**
 * The provider's own payment page for an order, built from the merchant's stored account. The
 * amount is what the order says, never what a client sends. No credential leaves this function:
 * the address carries only the public merchant and service ids.
 */
export async function checkoutLinkFor(
  settings: SettingsService,
  order: Pick<
    DeliveryOrderRow,
    | 'id'
    | 'organizationId'
    | 'regionId'
    | 'paymentMethod'
    | 'goodsTotalTiyin'
    | 'customerDeliveryFeeTiyin'
  >,
  o: { readonly returnUrl?: string } = {},
): Promise<CheckoutLink> {
  const provider = order.paymentMethod;
  if (provider === 'cash') return { status: 'cash' };
  const context = { regionId: order.regionId, organizationId: order.organizationId };
  const [enabled, environment] = await Promise.all([
    settings.get(PAYMENT_SETTINGS[provider].enabled, context),
    settings.get(PAYMENT_SETTINGS[provider].environment, context),
  ]);
  if (!enabled) return { status: 'unavailable' };
  const secret = await settings.getSecret(paymentSecretKey(provider, environment), {
    organizationId: order.organizationId,
  });
  const amountTiyin = order.goodsTotalTiyin + order.customerDeliveryFeeTiyin;
  if (provider === 'payme') {
    const credentials = parsePaymeCredentials(secret);
    if (!credentials) return { status: 'unavailable' };
    return {
      status: 'ok',
      provider,
      url: paymeCheckoutUrl({
        environment,
        merchantId: credentials.merchantId,
        orderId: order.id,
        amountTiyin,
        returnUrl: o.returnUrl,
      }),
    };
  }
  const credentials = parseClickCredentials(secret);
  if (!credentials) return { status: 'unavailable' };
  return {
    status: 'ok',
    provider,
    url: clickCheckoutUrl({ credentials, orderId: order.id, amountTiyin, returnUrl: o.returnUrl }),
  };
}
