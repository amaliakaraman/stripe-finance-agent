/**
 * Data Transfer Objects for Stripe Finance Agent
 */

import { DaemoSchema } from 'daemo-engine';

// =============================================================================
// ERROR TYPE
// =============================================================================

export interface StructuredError {
  code: string;
  message: string;
  hint?: string;
}

// =============================================================================
// RESULT TYPES
// =============================================================================

@DaemoSchema({
  description: 'Revenue overview for a date range',
  properties: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    totalRevenueCents: { type: 'number', description: 'Total revenue in cents' },
    totalRevenueFormatted: { type: 'string', description: 'Total revenue formatted (e.g., $1,234.56)' },
    successfulCharges: { type: 'number', description: 'Number of successful charges' },
    failedCharges: { type: 'number', description: 'Number of failed charges' },
    averageChargeCents: { type: 'number', description: 'Average charge amount in cents' },
    averageChargeFormatted: { type: 'string', description: 'Average charge formatted' },
    period: { type: 'object', description: 'Date range of the report' },
    error: { type: 'object', description: 'Error details if failed' },
  },
})
export class RevenueOverviewResult {
  success: boolean = false;
  totalRevenueCents?: number;
  totalRevenueFormatted?: string;
  successfulCharges?: number;
  failedCharges?: number;
  averageChargeCents?: number;
  averageChargeFormatted?: string;
  period?: { start: string; end: string };
  error?: StructuredError;
}

@DaemoSchema({
  description: 'List of charges',
  properties: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    charges: { type: 'array', description: 'Array of charge objects' },
    count: { type: 'number', description: 'Number of charges returned' },
    error: { type: 'object', description: 'Error details if failed' },
  },
})
export class ChargeListResult {
  success: boolean = false;
  charges?: Array<{
    id: string;
    amountCents: number;
    amountFormatted: string;
    currency: string;
    status: string;
    customerEmail: string;
    description: string;
    created: string;
    failureMessage?: string | null;
  }>;
  count?: number;
  error?: StructuredError;
}

@DaemoSchema({
  description: 'Detailed information about a single charge',
  properties: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    charge: { type: 'object', description: 'Full charge details' },
    error: { type: 'object', description: 'Error details if failed' },
  },
})
export class ChargeDetailsResult {
  success: boolean = false;
  charge?: {
    id: string;
    amountCents: number;
    amountFormatted: string;
    amountRefundedCents: number;
    amountRefundedFormatted: string;
    currency: string;
    status: string;
    refunded: boolean;
    disputed: boolean;
    description: string;
    customerEmail: string;
    customerName: string;
    paymentMethod: string;
    cardLast4: string;
    cardBrand: string;
    created: string;
    failureCode: string | null;
    failureMessage: string | null;
    receiptUrl: string | null;
  };
  error?: StructuredError;
}

@DaemoSchema({
  description: 'List of failed payments',
  properties: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    failedPayments: { type: 'array', description: 'Array of failed payment details' },
    count: { type: 'number', description: 'Number of failed payments' },
    error: { type: 'object', description: 'Error details if failed' },
  },
})
export class FailedPaymentsResult {
  success: boolean = false;
  failedPayments?: Array<{
    id: string;
    amountCents: number;
    amountFormatted: string;
    customerEmail: string;
    failureCode: string | null;
    failureMessage: string;
    declineCode: string;
    created: string;
    suggestion: string;
  }>;
  count?: number;
  error?: StructuredError;
}

@DaemoSchema({
  description: 'Result of issuing a refund',
  properties: {
    success: { type: 'boolean', description: 'Whether the refund succeeded' },
    refund: { type: 'object', description: 'Refund details' },
    error: { type: 'object', description: 'Error details if failed' },
  },
})
export class RefundResult {
  success: boolean = false;
  refund?: {
    id: string;
    chargeId: string;
    amountCents: number;
    amountFormatted: string;
    status: string;
    reason: string | null;
    created: string;
  };
  error?: StructuredError;
}

@DaemoSchema({
  description: 'Customer information',
  properties: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    customer: { type: 'object', description: 'Customer details' },
    recentCharges: { type: 'array', description: 'Recent charges for this customer' },
    error: { type: 'object', description: 'Error details if failed' },
  },
})
export class CustomerInfoResult {
  success: boolean = false;
  customer?: {
    id: string;
    email: string | null;
    name: string | null;
    phone: string | null;
    created: string;
    defaultPaymentMethod: string | null;
    balance: number;
    balanceFormatted: string;
  };
  recentCharges?: Array<{
    id: string;
    amountFormatted: string;
    status: string;
    created: string;
  }>;
  error?: StructuredError;
}

@DaemoSchema({
  description: 'List of disputes',
  properties: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    disputes: { type: 'array', description: 'Array of dispute details' },
    count: { type: 'number', description: 'Number of disputes' },
    error: { type: 'object', description: 'Error details if failed' },
  },
})
export class DisputeListResult {
  success: boolean = false;
  disputes?: Array<{
    id: string;
    chargeId: string;
    amountCents: number;
    amountFormatted: string;
    currency: string;
    status: string;
    reason: string;
    created: string;
    evidenceDueBy: string | null;
  }>;
  count?: number;
  error?: StructuredError;
}

