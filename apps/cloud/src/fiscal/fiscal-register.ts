import type { ReceiptLine } from '../payments/receipt-lines.js';

/**
 * Registers the platform can be connected to. Guzar does not build its own cash register: a
 * merchant connects a ready-made registered virtual register of a provider. `none` is the
 * default and means "no register"; the other names are reserved slots, and a slot works only
 * once an adapter for it is registered in `FiscalRegisterRegistry`.
 */
export const FISCAL_PROVIDERS = ['none', 'regos', 'multikassa'] as const;
export type FiscalProvider = (typeof FISCAL_PROVIDERS)[number];

/** `sandbox` talks to the provider's test stand with its own keys; `live` issues real receipts. */
export const FISCAL_ENVIRONMENTS = ['sandbox', 'live'] as const;
export type FiscalEnvironment = (typeof FISCAL_ENVIRONMENTS)[number];

/** Who the adapter is working for in this call. Credentials never leave the server. */
export interface FiscalCallContext {
  readonly organizationId: string;
  readonly environment: FiscalEnvironment;
  /** The merchant's credentials for this provider and environment, as entered in the panel. */
  readonly credentials: string | null;
}

/** How the receipt was paid. The two parts add up to the receipt total. */
export interface FiscalPaymentSplit {
  readonly cashTiyin: number;
  /** Bank card and online payment (Click, Payme). */
  readonly cardTiyin: number;
}

export interface FiscalReceiptRequest {
  /**
   * Stable id of this receipt on our side. The adapter must pass it to the provider as the
   * idempotency key: the same id may arrive again after a timeout and must not make a second
   * receipt.
   */
  readonly receiptId: string;
  readonly orderId: string;
  readonly lines: readonly ReceiptLine[];
  readonly totalTiyin: number;
  readonly payment: FiscalPaymentSplit;
}

export interface FiscalRefundRequest extends FiscalReceiptRequest {
  /** The sale receipt being returned, as the register answered it. */
  readonly original: FiscalReceiptResult & { readonly receiptId: string };
}

/** What a register answers for an issued receipt. Fields a provider does not give stay null. */
export interface FiscalReceiptResult {
  /** The receipt id in the provider's system. */
  readonly providerReceiptId: string | null;
  readonly fiscalSign: string | null;
  readonly receiptNumber: string | null;
  readonly terminalId: string | null;
  /** The link behind the QR code the customer can check the receipt by. */
  readonly qrUrl: string | null;
  readonly issuedAtMs: number | null;
}

export type FiscalOutcome =
  | { readonly ok: true; readonly receipt: FiscalReceiptResult }
  | {
      readonly ok: false;
      /** True when trying again later may succeed (network, provider down, shift closed). */
      readonly retryable: boolean;
      /** Short machine code, upper snake case. */
      readonly code: string;
      readonly message: string;
    };

export type FiscalRegisterState =
  /** No register is connected. */
  | 'not_configured'
  | 'ready'
  /** Connected, but receipts cannot be issued now (shift closed, register blocked, no link). */
  | 'unavailable';

export interface FiscalRegisterStatus {
  readonly state: FiscalRegisterState;
  readonly message: string | null;
}

/**
 * One fiscal register provider. An adapter does not retry and does not store anything: the
 * queue does both. It only translates a receipt into the provider's protocol and the answer
 * back, and says whether a failure is worth another try. Throwing is treated as retryable.
 */
export interface FiscalRegister {
  readonly provider: FiscalProvider;
  issueReceipt(request: FiscalReceiptRequest, context: FiscalCallContext): Promise<FiscalOutcome>;
  refundReceipt(request: FiscalRefundRequest, context: FiscalCallContext): Promise<FiscalOutcome>;
  status(context: FiscalCallContext): Promise<FiscalRegisterStatus>;
}

const NO_PROVIDER: FiscalOutcome = {
  ok: false,
  retryable: false,
  code: 'NO_PROVIDER',
  message: 'No fiscal register is connected',
};

/** The default: no register. Issues nothing and says so, so nothing pretends to be fiscalized. */
export class NullFiscalRegister implements FiscalRegister {
  readonly provider = 'none' as const;

  issueReceipt(): Promise<FiscalOutcome> {
    return Promise.resolve(NO_PROVIDER);
  }

  refundReceipt(): Promise<FiscalOutcome> {
    return Promise.resolve(NO_PROVIDER);
  }

  status(): Promise<FiscalRegisterStatus> {
    return Promise.resolve({ state: 'not_configured', message: null });
  }
}

/** The adapters this server has. `none` is always there; a real provider is added by `register`. */
export class FiscalRegisterRegistry {
  private readonly adapters = new Map<FiscalProvider, FiscalRegister>();

  constructor(adapters: readonly FiscalRegister[] = []) {
    this.register(new NullFiscalRegister());
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter: FiscalRegister): this {
    this.adapters.set(adapter.provider, adapter);
    return this;
  }

  /** Null when the provider is a reserved slot without an adapter yet. */
  get(provider: FiscalProvider): FiscalRegister | null {
    return this.adapters.get(provider) ?? null;
  }

  has(provider: FiscalProvider): boolean {
    return this.adapters.has(provider);
  }
}
