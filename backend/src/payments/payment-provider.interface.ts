export interface PaymentInitiationResult {
  provider: 'SANDBOX' | 'PAYME' | 'CLICK' | 'ATMOS';
  checkoutUrl: string;
  externalTxId: string;
}

export interface PaymentProviderAdapter {
  readonly name: 'SANDBOX' | 'PAYME' | 'CLICK' | 'ATMOS';
  initiatePayment(orderId: string, amountUzs: number): PaymentInitiationResult;
}
