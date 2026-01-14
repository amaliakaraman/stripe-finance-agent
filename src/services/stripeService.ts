/**
 * Stripe Finance Service
 * 
 * Daemo functions for interacting with Stripe API.
 * Implements safe, deterministic operations for:
 * - Revenue analytics
 * - Failed payment detection
 * - Refund management
 */

import 'reflect-metadata';
import { DaemoFunction } from 'daemo-engine';
import { z } from 'zod';
import Stripe from 'stripe';

import {
  RevenueOverviewResult,
  ChargeListResult,
  ChargeDetailsResult,
  FailedPaymentsResult,
  RefundResult,
  CustomerInfoResult,
  DisputeListResult,
} from '../types/dto';

import { centsToDollars, formatCurrency } from '../utils/money';

// =============================================================================
// STRIPE CLIENT
// =============================================================================

/**
 * Initialize Stripe client with API key from environment
 * 
 * Uses stripe@14.25.0 with API version 2023-10-16
 * The API version is pinned by the stripe package version for type safety
 */
function getStripeClient(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error('STRIPE_SECRET_KEY not configured');
  }
  return new Stripe(key);
}

// =============================================================================
// SERVICE CLASS
// =============================================================================

export class StripeFinanceService {
  // ===========================================================================
  // REVENUE & ANALYTICS
  // ===========================================================================

  @DaemoFunction({
    description:
      'Get a revenue overview for a date range. Returns total revenue, successful/failed charge counts, and average transaction value. Dates in YYYY-MM-DD format.',
    inputSchema: z.object({
      startDate: z.string().describe('Start date (YYYY-MM-DD)'),
      endDate: z.string().describe('End date (YYYY-MM-DD)'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      totalRevenueCents: z.number().optional(),
      totalRevenueFormatted: z.string().optional(),
      successfulCharges: z.number().optional(),
      failedCharges: z.number().optional(),
      averageChargeCents: z.number().optional(),
      averageChargeFormatted: z.string().optional(),
      period: z.object({ start: z.string(), end: z.string() }).optional(),
      error: z.any().optional(),
    }),
  })
  async getRevenueOverview(args: {
    startDate: string;
    endDate: string;
  }): Promise<RevenueOverviewResult> {
    try {
      const stripe = getStripeClient();

      // Convert dates to Unix timestamps
      const startTimestamp = Math.floor(new Date(args.startDate).getTime() / 1000);
      const endTimestamp = Math.floor(new Date(args.endDate + 'T23:59:59').getTime() / 1000);

      // Fetch all charges in the date range
      const charges: Stripe.Charge[] = [];
      let hasMore = true;
      let startingAfter: string | undefined;

      while (hasMore) {
        const response = await stripe.charges.list({
          created: { gte: startTimestamp, lte: endTimestamp },
          limit: 100,
          starting_after: startingAfter,
        });

        charges.push(...response.data);
        hasMore = response.has_more;
        if (response.data.length > 0) {
          startingAfter = response.data[response.data.length - 1].id;
        }
      }

      // Calculate metrics
      const successfulCharges = charges.filter((c) => c.status === 'succeeded');
      const failedCharges = charges.filter((c) => c.status === 'failed');

      const totalRevenueCents = successfulCharges.reduce((sum, c) => sum + c.amount, 0);
      const averageChargeCents =
        successfulCharges.length > 0
          ? Math.round(totalRevenueCents / successfulCharges.length)
          : 0;

      return {
        success: true,
        totalRevenueCents,
        totalRevenueFormatted: formatCurrency(totalRevenueCents),
        successfulCharges: successfulCharges.length,
        failedCharges: failedCharges.length,
        averageChargeCents,
        averageChargeFormatted: formatCurrency(averageChargeCents),
        period: { start: args.startDate, end: args.endDate },
      };
    } catch (err) {
      return {
        success: false,
        error: {
          code: 'STRIPE_ERROR',
          message: err instanceof Error ? err.message : 'Unknown error',
        },
      };
    }
  }

  @DaemoFunction({
    description:
      'List recent charges with optional filters. Returns charge ID, amount, status, customer, and creation date.',
    inputSchema: z.object({
      limit: z.number().min(1).max(100).default(10).describe('Number of charges to return (max 100)'),
      status: z.enum(['succeeded', 'pending', 'failed']).optional().describe('Filter by charge status'),
      customerEmail: z.string().optional().describe('Filter by customer email'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      charges: z.array(z.any()).optional(),
      count: z.number().optional(),
      error: z.any().optional(),
    }),
  })
  async listRecentCharges(args: {
    limit?: number;
    status?: 'succeeded' | 'pending' | 'failed';
    customerEmail?: string;
  }): Promise<ChargeListResult> {
    try {
      const stripe = getStripeClient();
      const limit = args.limit || 10;

      // If filtering by email, first find the customer
      let customerId: string | undefined;
      if (args.customerEmail) {
        const customers = await stripe.customers.list({
          email: args.customerEmail,
          limit: 1,
        });
        if (customers.data.length > 0) {
          customerId = customers.data[0].id;
        } else {
          return {
            success: true,
            charges: [],
            count: 0,
          };
        }
      }

      // Fetch charges
      const response = await stripe.charges.list({
        limit,
        customer: customerId,
      });

      // Filter by status if specified
      let charges = response.data;
      if (args.status) {
        charges = charges.filter((c) => c.status === args.status);
      }

      // Map to simplified format
      const simplifiedCharges = charges.map((c) => ({
        id: c.id,
        amountCents: c.amount,
        amountFormatted: formatCurrency(c.amount),
        currency: c.currency.toUpperCase(),
        status: c.status,
        customerEmail: c.billing_details?.email || c.receipt_email || 'N/A',
        description: c.description || 'No description',
        created: new Date(c.created * 1000).toISOString(),
        failureMessage: c.failure_message,
      }));

      return {
        success: true,
        charges: simplifiedCharges,
        count: simplifiedCharges.length,
      };
    } catch (err) {
      return {
        success: false,
        error: {
          code: 'STRIPE_ERROR',
          message: err instanceof Error ? err.message : 'Unknown error',
        },
      };
    }
  }

  @DaemoFunction({
    description:
      'Search charges by various criteria. Use this for more complex queries like finding charges above a certain amount.',
    inputSchema: z.object({
      query: z.string().describe('Stripe search query (e.g., "amount>5000" or "status:\'failed\'"'),
      limit: z.number().min(1).max(100).default(10).describe('Number of results'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      charges: z.array(z.any()).optional(),
      count: z.number().optional(),
      error: z.any().optional(),
    }),
  })
  async searchCharges(args: {
    query: string;
    limit?: number;
  }): Promise<ChargeListResult> {
    try {
      const stripe = getStripeClient();

      const response = await stripe.charges.search({
        query: args.query,
        limit: args.limit || 10,
      });

      const simplifiedCharges = response.data.map((c) => ({
        id: c.id,
        amountCents: c.amount,
        amountFormatted: formatCurrency(c.amount),
        currency: c.currency.toUpperCase(),
        status: c.status,
        customerEmail: c.billing_details?.email || c.receipt_email || 'N/A',
        description: c.description || 'No description',
        created: new Date(c.created * 1000).toISOString(),
        failureMessage: c.failure_message,
      }));

      return {
        success: true,
        charges: simplifiedCharges,
        count: simplifiedCharges.length,
      };
    } catch (err) {
      return {
        success: false,
        error: {
          code: 'STRIPE_ERROR',
          message: err instanceof Error ? err.message : 'Unknown error',
        },
      };
    }
  }

  // ===========================================================================
  // PAYMENT ISSUES
  // ===========================================================================

  @DaemoFunction({
    description:
      'List failed/declined payments that may need attention. Returns failure reason and decline codes to help diagnose issues.',
    inputSchema: z.object({
      limit: z.number().min(1).max(100).default(20).describe('Number of failed charges to return'),
      daysBack: z.number().min(1).max(90).default(7).describe('How many days back to look'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      failedPayments: z.array(z.any()).optional(),
      count: z.number().optional(),
      error: z.any().optional(),
    }),
  })
  async listFailedPayments(args: {
    limit?: number;
    daysBack?: number;
  }): Promise<FailedPaymentsResult> {
    try {
      const stripe = getStripeClient();
      const limit = args.limit || 20;
      const daysBack = args.daysBack || 7;

      const startTimestamp = Math.floor(Date.now() / 1000) - daysBack * 24 * 60 * 60;

      const response = await stripe.charges.list({
        limit: 100, // Fetch more to filter
        created: { gte: startTimestamp },
      });

      // Filter to failed charges
      const failedCharges = response.data
        .filter((c) => c.status === 'failed')
        .slice(0, limit);

      const failedPayments = failedCharges.map((c) => ({
        id: c.id,
        amountCents: c.amount,
        amountFormatted: formatCurrency(c.amount),
        customerEmail: c.billing_details?.email || c.receipt_email || 'N/A',
        failureCode: c.failure_code,
        failureMessage: c.failure_message || 'No message provided',
        declineCode: c.outcome?.seller_message || c.outcome?.reason || 'Unknown',
        created: new Date(c.created * 1000).toISOString(),
        suggestion: getFailureSuggestion(c.failure_code, c.outcome?.reason),
      }));

      return {
        success: true,
        failedPayments,
        count: failedPayments.length,
      };
    } catch (err) {
      return {
        success: false,
        error: {
          code: 'STRIPE_ERROR',
          message: err instanceof Error ? err.message : 'Unknown error',
        },
      };
    }
  }

  @DaemoFunction({
    description:
      'Get detailed information about a specific charge by ID. Use this to understand a payment before refunding.',
    inputSchema: z.object({
      chargeId: z.string().describe('The charge ID (starts with ch_)'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      charge: z.any().optional(),
      error: z.any().optional(),
    }),
  })
  async getChargeDetails(args: { chargeId: string }): Promise<ChargeDetailsResult> {
    try {
      const stripe = getStripeClient();

      const charge = await stripe.charges.retrieve(args.chargeId, {
        expand: ['customer', 'balance_transaction'],
      });

      const details = {
        id: charge.id,
        amountCents: charge.amount,
        amountFormatted: formatCurrency(charge.amount),
        amountRefundedCents: charge.amount_refunded,
        amountRefundedFormatted: formatCurrency(charge.amount_refunded),
        currency: charge.currency.toUpperCase(),
        status: charge.status,
        refunded: charge.refunded,
        disputed: charge.disputed,
        description: charge.description || 'No description',
        customerEmail: charge.billing_details?.email || charge.receipt_email || 'N/A',
        customerName: charge.billing_details?.name || 'N/A',
        paymentMethod: charge.payment_method_details?.type || 'N/A',
        cardLast4: charge.payment_method_details?.card?.last4 || 'N/A',
        cardBrand: charge.payment_method_details?.card?.brand || 'N/A',
        created: new Date(charge.created * 1000).toISOString(),
        failureCode: charge.failure_code,
        failureMessage: charge.failure_message,
        receiptUrl: charge.receipt_url,
      };

      return {
        success: true,
        charge: details,
      };
    } catch (err) {
      return {
        success: false,
        error: {
          code: 'STRIPE_ERROR',
          message: err instanceof Error ? err.message : 'Unknown error',
        },
      };
    }
  }

  @DaemoFunction({
    description:
      'List open disputes that need response. Disputes occur when customers contest charges with their bank.',
    inputSchema: z.object({
      limit: z.number().min(1).max(100).default(10).describe('Number of disputes to return'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      disputes: z.array(z.any()).optional(),
      count: z.number().optional(),
      error: z.any().optional(),
    }),
  })
  async listDisputes(args: { limit?: number }): Promise<DisputeListResult> {
    try {
      const stripe = getStripeClient();

      const response = await stripe.disputes.list({
        limit: args.limit || 10,
      });

      const disputes = response.data.map((d) => ({
        id: d.id,
        chargeId: d.charge as string,
        amountCents: d.amount,
        amountFormatted: formatCurrency(d.amount),
        currency: d.currency.toUpperCase(),
        status: d.status,
        reason: d.reason,
        created: new Date(d.created * 1000).toISOString(),
        evidenceDueBy: d.evidence_details?.due_by
          ? new Date(d.evidence_details.due_by * 1000).toISOString()
          : null,
      }));

      return {
        success: true,
        disputes,
        count: disputes.length,
      };
    } catch (err) {
      return {
        success: false,
        error: {
          code: 'STRIPE_ERROR',
          message: err instanceof Error ? err.message : 'Unknown error',
        },
      };
    }
  }

  // ===========================================================================
  // CUSTOMER MANAGEMENT
  // ===========================================================================

  @DaemoFunction({
    description:
      'Get customer information by email or customer ID. Shows payment methods and recent charges.',
    inputSchema: z.object({
      email: z.string().optional().describe('Customer email address'),
      customerId: z.string().optional().describe('Customer ID (starts with cus_)'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      customer: z.any().optional(),
      recentCharges: z.array(z.any()).optional(),
      error: z.any().optional(),
    }),
  })
  async getCustomerInfo(args: {
    email?: string;
    customerId?: string;
  }): Promise<CustomerInfoResult> {
    try {
      if (!args.email && !args.customerId) {
        return {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Provide either email or customerId',
          },
        };
      }

      const stripe = getStripeClient();
      let customer: Stripe.Customer | null = null;

      if (args.customerId) {
        const response = await stripe.customers.retrieve(args.customerId);
        if (response.deleted) {
          return {
            success: false,
            error: { code: 'NOT_FOUND', message: 'Customer has been deleted' },
          };
        }
        customer = response as Stripe.Customer;
      } else if (args.email) {
        const customers = await stripe.customers.list({
          email: args.email,
          limit: 1,
        });
        if (customers.data.length === 0) {
          return {
            success: false,
            error: { code: 'NOT_FOUND', message: `No customer found with email: ${args.email}` },
          };
        }
        customer = customers.data[0];
      }

      if (!customer) {
        return {
          success: false,
          error: { code: 'NOT_FOUND', message: 'Customer not found' },
        };
      }

      // Get recent charges for this customer
      const charges = await stripe.charges.list({
        customer: customer.id,
        limit: 5,
      });

      const recentCharges = charges.data.map((c) => ({
        id: c.id,
        amountFormatted: formatCurrency(c.amount),
        status: c.status,
        created: new Date(c.created * 1000).toISOString(),
      }));

      // Extract default payment method ID (can be string or PaymentMethod object)
      const defaultPm = customer.invoice_settings?.default_payment_method;
      const defaultPmId = typeof defaultPm === 'string' ? defaultPm : defaultPm?.id || null;

      return {
        success: true,
        customer: {
          id: customer.id,
          email: customer.email,
          name: customer.name || null,
          phone: customer.phone || null,
          created: new Date(customer.created * 1000).toISOString(),
          defaultPaymentMethod: defaultPmId || 'None',
          balance: customer.balance,
          balanceFormatted: formatCurrency(customer.balance),
        },
        recentCharges,
      };
    } catch (err) {
      return {
        success: false,
        error: {
          code: 'STRIPE_ERROR',
          message: err instanceof Error ? err.message : 'Unknown error',
        },
      };
    }
  }

  // ===========================================================================
  // REFUNDS (SAFETY-CRITICAL)
  // ===========================================================================

  @DaemoFunction({
    description:
      'Issue a refund for a charge. SAFETY: Always show charge details and confirm with user before calling this. Can do full or partial refunds.',
    inputSchema: z.object({
      chargeId: z.string().describe('The charge ID to refund (starts with ch_)'),
      amountCents: z.number().optional().describe('Amount to refund in cents. Omit for full refund.'),
      reason: z.enum(['duplicate', 'fraudulent', 'requested_by_customer']).optional().describe('Reason for refund'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      refund: z.any().optional(),
      error: z.any().optional(),
    }),
  })
  async issueRefund(args: {
    chargeId: string;
    amountCents?: number;
    reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer';
  }): Promise<RefundResult> {
    try {
      const stripe = getStripeClient();

      // First, get the charge to validate and provide context
      const charge = await stripe.charges.retrieve(args.chargeId);

      if (charge.refunded) {
        return {
          success: false,
          error: {
            code: 'ALREADY_REFUNDED',
            message: 'This charge has already been fully refunded',
          },
        };
      }

      if (charge.status !== 'succeeded') {
        return {
          success: false,
          error: {
            code: 'INVALID_STATE',
            message: `Cannot refund charge with status: ${charge.status}`,
          },
        };
      }

      // Calculate refund amount
      const refundAmount = args.amountCents || (charge.amount - charge.amount_refunded);

      if (refundAmount > charge.amount - charge.amount_refunded) {
        return {
          success: false,
          error: {
            code: 'INVALID_AMOUNT',
            message: `Refund amount exceeds available: ${formatCurrency(charge.amount - charge.amount_refunded)}`,
          },
        };
      }

      // Issue the refund
      const refund = await stripe.refunds.create({
        charge: args.chargeId,
        amount: refundAmount,
        reason: args.reason,
      });

      return {
        success: true,
        refund: {
          id: refund.id,
          chargeId: args.chargeId,
          amountCents: refund.amount,
          amountFormatted: formatCurrency(refund.amount),
          status: refund.status || 'pending',
          reason: refund.reason,
          created: new Date(refund.created * 1000).toISOString(),
        },
      };
    } catch (err) {
      return {
        success: false,
        error: {
          code: 'STRIPE_ERROR',
          message: err instanceof Error ? err.message : 'Unknown error',
        },
      };
    }
  }
}

// =============================================================================
// HELPER FUNCTIONS
// =============================================================================

function getFailureSuggestion(
  failureCode: string | null,
  outcomeReason: string | null | undefined
): string {
  const code = failureCode || outcomeReason || '';

  switch (code) {
    case 'card_declined':
    case 'generic_decline':
      return 'Ask customer to use a different payment method or contact their bank.';
    case 'insufficient_funds':
      return 'Customer has insufficient funds. Ask them to use a different card.';
    case 'expired_card':
      return 'Card has expired. Ask customer to update their payment method.';
    case 'incorrect_cvc':
      return 'CVC was incorrect. Have customer re-enter card details.';
    case 'processing_error':
      return 'Temporary issue. Safe to retry the charge.';
    case 'fraudulent':
      return 'Flagged as potentially fraudulent. Review before retrying.';
    default:
      return 'Contact customer to resolve payment issue.';
  }
}

