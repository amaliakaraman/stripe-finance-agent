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
  PendingPaymentsResult,
  InvoiceListResult,
  InvoiceDetailsResult,
  RevenueTrendsResult,
} from '../types/dto';

import { formatCurrency } from '../utils/money';

// =============================================================================
// STRIPE CLIENT
// =============================================================================

/**
 * Initialize Stripe client with API key from environment
 * 
 * Uses stripe@14.25.0 with API version 2023-10-16
 */
function getStripeClient(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error('STRIPE_SECRET_KEY not configured');
  }
  return new Stripe(key);
}

// =============================================================================
// DATE FILTERING HELPERS
// =============================================================================

/**
 * Scenario version for seed data filtering.
 * Must match SCENARIO_VERSION in seed_stripe_test_data.ts
 */
const CURRENT_SCENARIO = 'finance_agent_demo_v3';

/**
 * Check if a charge is from our seed data (has seeded metadata).
 * This filters out old charges from previous seed runs.
 */
function isSeededCharge(charge: Stripe.Charge): boolean {
  const metadata = charge.metadata || {};
  return metadata.seeded === 'true' && metadata.scenario === CURRENT_SCENARIO;
}

/**
 * Check if a dispute is from our seed data (via its charge's metadata).
 */
function isSeededDispute(dispute: Stripe.Dispute): boolean {
  const charge = typeof dispute.charge === 'object' ? dispute.charge as any : null;
  if (!charge) return false;
  const metadata = charge.metadata || {};
  return metadata.seeded === 'true' && metadata.scenario === CURRENT_SCENARIO;
}

/**
 * Check if a payment intent is from our seed data.
 */
function isSeededPaymentIntent(pi: Stripe.PaymentIntent): boolean {
  const metadata = pi.metadata || {};
  return metadata.seeded === 'true' && metadata.scenario === CURRENT_SCENARIO;
}

/**
 * Check if an invoice is from our seed data.
 */
function isSeededInvoice(invoice: Stripe.Invoice): boolean {
  const metadata = invoice.metadata || {};
  return metadata.seeded === 'true' && metadata.scenario === CURRENT_SCENARIO;
}

/**
 * Check if a charge falls within a date range, using simulated_date metadata if available,
 * otherwise falling back to the created timestamp.
 */
function isChargeInDateRange(
  charge: Stripe.Charge,
  startDate: string, // YYYY-MM-DD
  endDate: string    // YYYY-MM-DD
): boolean {
  const simulatedDate = charge.metadata?.simulated_date;
  if (simulatedDate) {
    return simulatedDate >= startDate && simulatedDate <= endDate;
  }
  
  const chargeDate = new Date(charge.created * 1000);
  const start = new Date(startDate);
  const end = new Date(endDate + 'T23:59:59');
  
  return chargeDate >= start && chargeDate <= end;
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
      pendingTransactions: z.number().optional(),
      disputes: z.number().optional(),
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

      const allCharges: Stripe.Charge[] = [];
      let hasMore = true;
      let startingAfter: string | undefined;

      const wideStartTimestamp = Math.floor(new Date('2024-01-01').getTime() / 1000);
      const wideEndTimestamp = Math.floor(new Date('2027-12-31T23:59:59').getTime() / 1000);

      while (hasMore) {
        const response = await stripe.charges.list({
          created: { gte: wideStartTimestamp, lte: wideEndTimestamp },
          limit: 100,
          starting_after: startingAfter,
        });

        allCharges.push(...response.data);
        hasMore = response.has_more;
        if (response.data.length > 0) {
          startingAfter = response.data[response.data.length - 1].id;
        }
      }

      const charges = allCharges.filter(c => 
        isSeededCharge(c) && isChargeInDateRange(c, args.startDate, args.endDate)
      );

      const successfulCharges = charges.filter((c) => c.status === 'succeeded');
      const pendingCharges = charges.filter((c) => c.status === 'pending');
      const failedCharges = charges.filter((c) => c.status === 'failed');

      const totalRevenueCents = successfulCharges.reduce((sum, c) => sum + c.amount, 0);
      
      const averageChargeCents =
        successfulCharges.length > 0
          ? Math.round(totalRevenueCents / successfulCharges.length)
          : 0;

      const paymentIntentsResponse = await stripe.paymentIntents.list({
        created: { gte: wideStartTimestamp, lte: wideEndTimestamp },
        limit: 100,
        expand: ['data.customer'],
      });

      const startTimestamp = Math.floor(new Date(args.startDate).getTime() / 1000);
      const endTimestamp = Math.floor(new Date(args.endDate + 'T23:59:59').getTime() / 1000);
      const paymentIntentsInRange = paymentIntentsResponse.data.filter(
        (pi) => pi.created >= startTimestamp && pi.created <= endTimestamp
      );

      const incompletePaymentIntents = paymentIntentsInRange.filter(
        (pi) => (pi.status === 'requires_payment_method' || 
                pi.status === 'requires_confirmation' || 
                pi.status === 'requires_action' ||
                pi.status === 'processing') &&
                isSeededPaymentIntent(pi) &&
                pi.customer && 
                typeof pi.customer === 'object' && 
                'name' in pi.customer &&
                !!(pi.customer as any).name
      );

      const pendingTransactionsCount = pendingCharges.length + incompletePaymentIntents.length;

      const disputesResponse = await stripe.disputes.list({
        created: { gte: wideStartTimestamp, lte: wideEndTimestamp },
        limit: 100,
        expand: ['data.charge.customer'],
      });

      const isDisputeInDateRangeForOverview = (d: Stripe.Dispute): boolean => {
        const charge = typeof d.charge === 'object' ? d.charge as any : null;
        if (!charge) {
          return d.created >= startTimestamp && d.created <= endTimestamp;
        }
        
        const simulatedDate = charge.metadata?.simulated_date;
        if (simulatedDate) {
          const startDate = args.startDate || '2020-01-01';
          const endDate = args.endDate || '2099-12-31';
          return simulatedDate >= startDate && simulatedDate <= endDate;
        }
        
        return d.created >= startTimestamp && d.created <= endTimestamp;
      };

      const disputesInRange = disputesResponse.data.filter((d) => {
        if (!isSeededDispute(d)) return false;
        if (!isDisputeInDateRangeForOverview(d)) return false;
        
        const charge = typeof d.charge === 'object' ? d.charge as any : null;
        if (!charge) return false;
        
        if (charge.customer && typeof charge.customer === 'object') {
          return 'id' in charge.customer || 'name' in charge.customer;
        }
        
        return !!charge.billing_details?.name;
      });

      const disputesCount = disputesInRange.length;

      return {
        success: true,
        totalRevenueCents,
        totalRevenueFormatted: formatCurrency(totalRevenueCents),
        successfulCharges: successfulCharges.length,
        pendingTransactions: pendingTransactionsCount,
        disputes: disputesCount,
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
      'Compare revenue between two periods and explain the trends. Returns percentage changes, insights like "revenue up 15%", and actionable observations. Use this to answer questions like "how is revenue trending?" or "compare this month to last month".',
    inputSchema: z.object({
      currentPeriodStart: z.string().describe('Start date of current period (YYYY-MM-DD)'),
      currentPeriodEnd: z.string().describe('End date of current period (YYYY-MM-DD)'),
      previousPeriodStart: z.string().describe('Start date of previous/comparison period (YYYY-MM-DD)'),
      previousPeriodEnd: z.string().describe('End date of previous/comparison period (YYYY-MM-DD)'),
      currentPeriodLabel: z.string().optional().describe('Label for current period (e.g., "January 2026")'),
      previousPeriodLabel: z.string().optional().describe('Label for previous period (e.g., "December 2025")'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      currentPeriod: z.any().optional(),
      previousPeriod: z.any().optional(),
      trends: z.any().optional(),
      insights: z.array(z.string()).optional(),
      error: z.any().optional(),
    }),
  })
  async explainRevenueTrends(args: {
    currentPeriodStart: string;
    currentPeriodEnd: string;
    previousPeriodStart: string;
    previousPeriodEnd: string;
    currentPeriodLabel?: string;
    previousPeriodLabel?: string;
  }): Promise<RevenueTrendsResult> {
    try {
      const stripe = getStripeClient();

      const getPeriodMetrics = async (startDate: string, endDate: string) => {
        const wideStartTimestamp = Math.floor(new Date('2024-01-01').getTime() / 1000);
        const wideEndTimestamp = Math.floor(new Date('2027-12-31T23:59:59').getTime() / 1000);

        const allCharges: Stripe.Charge[] = [];
        let hasMore = true;
        let startingAfter: string | undefined;

        while (hasMore) {
          const response = await stripe.charges.list({
            created: { gte: wideStartTimestamp, lte: wideEndTimestamp },
            limit: 100,
            starting_after: startingAfter,
          });

          allCharges.push(...response.data);
          hasMore = response.has_more;
          if (response.data.length > 0) {
            startingAfter = response.data[response.data.length - 1].id;
          }
        }

        const charges = allCharges.filter(c => 
          isSeededCharge(c) && isChargeInDateRange(c, startDate, endDate)
        );

        const successfulCharges = charges.filter((c) => c.status === 'succeeded');
        const failedCharges = charges.filter((c) => c.status === 'failed');
        const totalRevenueCents = successfulCharges.reduce((sum, c) => sum + c.amount, 0);
        const averageChargeCents = successfulCharges.length > 0
          ? Math.round(totalRevenueCents / successfulCharges.length)
          : 0;

        return {
          totalRevenueCents,
          chargeCount: charges.length,
          successfulCharges: successfulCharges.length,
          failedCharges: failedCharges.length,
          averageChargeCents,
        };
      };

      const currentMetrics = await getPeriodMetrics(args.currentPeriodStart, args.currentPeriodEnd);
      const previousMetrics = await getPeriodMetrics(args.previousPeriodStart, args.previousPeriodEnd);

      const calcPercentChange = (current: number, previous: number): number => {
        if (previous === 0) return current > 0 ? 100 : 0;
        return Math.round(((current - previous) / previous) * 100);
      };

      const revenueChangeCents = currentMetrics.totalRevenueCents - previousMetrics.totalRevenueCents;
      const revenueChangePercent = calcPercentChange(currentMetrics.totalRevenueCents, previousMetrics.totalRevenueCents);
      const chargeCountChange = currentMetrics.chargeCount - previousMetrics.chargeCount;
      const chargeCountChangePercent = calcPercentChange(currentMetrics.chargeCount, previousMetrics.chargeCount);
      const averageChargeChangeCents = currentMetrics.averageChargeCents - previousMetrics.averageChargeCents;
      const averageChargeChangePercent = calcPercentChange(currentMetrics.averageChargeCents, previousMetrics.averageChargeCents);
      const failedChargesChange = currentMetrics.failedCharges - previousMetrics.failedCharges;

      const insights: string[] = [];

      if (revenueChangePercent > 0) {
        insights.push(`Revenue increased ${revenueChangePercent}% (${formatCurrency(Math.abs(revenueChangeCents))} more than the previous period)`);
      } else if (revenueChangePercent < 0) {
        insights.push(`Revenue decreased ${Math.abs(revenueChangePercent)}% (${formatCurrency(Math.abs(revenueChangeCents))} less than the previous period)`);
      } else {
        insights.push('Revenue remained flat compared to the previous period');
      }

      if (chargeCountChange > 0) {
        insights.push(`Transaction volume is up with ${chargeCountChange} more charge${chargeCountChange === 1 ? '' : 's'} (${chargeCountChangePercent}% increase)`);
      } else if (chargeCountChange < 0) {
        insights.push(`Transaction volume is down with ${Math.abs(chargeCountChange)} fewer charge${Math.abs(chargeCountChange) === 1 ? '' : 's'} (${Math.abs(chargeCountChangePercent)}% decrease)`);
      }

      if (averageChargeChangePercent > 5) {
        insights.push(`Average transaction value grew by ${formatCurrency(Math.abs(averageChargeChangeCents))} (${averageChargeChangePercent}% increase)`);
      } else if (averageChargeChangePercent < -5) {
        insights.push(`Average transaction value dropped by ${formatCurrency(Math.abs(averageChargeChangeCents))} (${Math.abs(averageChargeChangePercent)}% decrease)`);
      }

      if (failedChargesChange > 0) {
        insights.push(`⚠️ Failed payments increased from ${previousMetrics.failedCharges} to ${currentMetrics.failedCharges} - may need attention`);
      } else if (failedChargesChange < 0) {
        insights.push(`✅ Failed payments improved - down from ${previousMetrics.failedCharges} to ${currentMetrics.failedCharges}`);
      } else if (currentMetrics.failedCharges > 0) {
        insights.push(`Failed payments steady at ${currentMetrics.failedCharges}`);
      }

      const currentSuccessRate = currentMetrics.chargeCount > 0 
        ? Math.round((currentMetrics.successfulCharges / currentMetrics.chargeCount) * 100) 
        : 0;
      const previousSuccessRate = previousMetrics.chargeCount > 0 
        ? Math.round((previousMetrics.successfulCharges / previousMetrics.chargeCount) * 100) 
        : 0;
      
      if (currentSuccessRate !== previousSuccessRate) {
        insights.push(`Payment success rate: ${currentSuccessRate}% (was ${previousSuccessRate}%)`);
      }

      const currentLabel = args.currentPeriodLabel || `${args.currentPeriodStart} to ${args.currentPeriodEnd}`;
      const previousLabel = args.previousPeriodLabel || `${args.previousPeriodStart} to ${args.previousPeriodEnd}`;

      return {
        success: true,
        currentPeriod: {
          label: currentLabel,
          start: args.currentPeriodStart,
          end: args.currentPeriodEnd,
          totalRevenueCents: currentMetrics.totalRevenueCents,
          totalRevenueFormatted: formatCurrency(currentMetrics.totalRevenueCents),
          chargeCount: currentMetrics.chargeCount,
          successfulCharges: currentMetrics.successfulCharges,
          failedCharges: currentMetrics.failedCharges,
          averageChargeCents: currentMetrics.averageChargeCents,
          averageChargeFormatted: formatCurrency(currentMetrics.averageChargeCents),
        },
        previousPeriod: {
          label: previousLabel,
          start: args.previousPeriodStart,
          end: args.previousPeriodEnd,
          totalRevenueCents: previousMetrics.totalRevenueCents,
          totalRevenueFormatted: formatCurrency(previousMetrics.totalRevenueCents),
          chargeCount: previousMetrics.chargeCount,
          successfulCharges: previousMetrics.successfulCharges,
          failedCharges: previousMetrics.failedCharges,
          averageChargeCents: previousMetrics.averageChargeCents,
          averageChargeFormatted: formatCurrency(previousMetrics.averageChargeCents),
        },
        trends: {
          revenueChangeCents,
          revenueChangeFormatted: formatCurrency(Math.abs(revenueChangeCents)),
          revenueChangePercent,
          chargeCountChange,
          chargeCountChangePercent,
          averageChargeChangeCents,
          averageChargeChangeFormatted: formatCurrency(Math.abs(averageChargeChangeCents)),
          averageChargeChangePercent,
          failedChargesChange,
        },
        insights,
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
      'List recent charges with optional filters. Returns charge ID, amount, status, customer, and creation date. Supports date range filtering and customer name lookup.',
    inputSchema: z.object({
      limit: z.number().min(1).max(100).default(10).describe('Number of charges to return (max 100)'),
      status: z.enum(['succeeded', 'pending', 'failed']).optional().describe('Filter by charge status'),
      customerEmail: z.string().optional().describe('Filter by customer email'),
      customerName: z.string().optional().describe('Filter by customer name (case-insensitive, matches name, billing name, description, or metadata)'),
      startDate: z.string().optional().describe('Start date for filtering (YYYY-MM-DD)'),
      endDate: z.string().optional().describe('End date for filtering (YYYY-MM-DD)'),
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
    customerName?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<ChargeListResult> {
    try {
      const stripe = getStripeClient();
      const limit = args.limit || 10;

      const matchesCustomerName = (charge: Stripe.Charge, searchName: string): boolean => {
        const normalizedSearch = searchName.trim().toLowerCase();
        
        if (charge.customer && typeof charge.customer === 'object' && 'name' in charge.customer) {
          const customerName = (charge.customer as any).name;
          if (customerName && customerName.trim().toLowerCase() === normalizedSearch) {
            if (process.env.NODE_ENV === 'development') {
              console.log(`[DEV] Customer name matched via charge.customer.name: ${customerName}`);
            }
            return true;
          }
        }
        
        if (charge.billing_details?.name) {
          const billingName = charge.billing_details.name.trim().toLowerCase();
          if (billingName === normalizedSearch) {
            if (process.env.NODE_ENV === 'development') {
              console.log(`[DEV] Customer name matched via billing_details.name: ${charge.billing_details.name}`);
            }
            return true;
          }
        }
        
        if (charge.description) {
          const desc = charge.description.toLowerCase();
          if (desc.includes(normalizedSearch)) {
            if (process.env.NODE_ENV === 'development') {
              console.log(`[DEV] Customer name matched via description: ${charge.description}`);
            }
            return true;
          }
        }
        
        if (charge.metadata?.customer_name) {
          const metaName = charge.metadata.customer_name.trim().toLowerCase();
          if (metaName === normalizedSearch) {
            if (process.env.NODE_ENV === 'development') {
              console.log(`[DEV] Customer name matched via metadata.customer_name: ${charge.metadata.customer_name}`);
            }
            return true;
          }
        }
        
        return false;
      };

      let customerId: string | undefined;
      if (args.customerName && !args.customerEmail) {
        const seedStartTimestamp = Math.floor(new Date('2025-01-01').getTime() / 1000);
        const nowTimestamp = Math.floor(Date.now() / 1000);
        
        const allCharges: Stripe.Charge[] = [];
        let hasMore = true;
        let startingAfter: string | undefined;

        while (hasMore && allCharges.length < 500) { // Limit to 500 charges for performance
          const response = await stripe.charges.list({
            created: { gte: seedStartTimestamp, lte: nowTimestamp },
            limit: 100,
            expand: ['data.customer'],
            starting_after: startingAfter,
          });

          allCharges.push(...response.data);
          hasMore = response.has_more;
          if (response.data.length > 0) {
            startingAfter = response.data[response.data.length - 1].id;
          }
        }

        const matchingCharge = allCharges.find(c => matchesCustomerName(c, args.customerName!));
        
        if (matchingCharge) {
          if (matchingCharge.customer) {
            customerId = typeof matchingCharge.customer === 'string' 
              ? matchingCharge.customer 
              : (matchingCharge.customer as any).id;
          }
          
          if (!customerId) {
            const expandedCharge = await stripe.charges.retrieve(matchingCharge.id, {
              expand: ['customer'],
            });
            if (expandedCharge.customer) {
              customerId = typeof expandedCharge.customer === 'string'
                ? expandedCharge.customer
                : (expandedCharge.customer as any).id;
            }
          }
        } else {
          return {
            success: true,
            charges: [],
            count: 0,
          };
        }
      }

      if (args.customerEmail && !customerId) {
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

      const queryParams: any = {
        limit: 100,
        expand: ['data.customer', 'data.invoice'],
      };

      if (customerId) {
        queryParams.customer = customerId;
      }

      let charges: Stripe.Charge[] = [];

      const seedStartTimestamp = Math.floor(new Date('2025-01-01').getTime() / 1000);
      const nowTimestamp = Math.floor(Date.now() / 1000);
      
      queryParams.created = {
        gte: seedStartTimestamp,
        lte: nowTimestamp,
      };

      const allCharges: Stripe.Charge[] = [];
      let hasMore = true;
      let startingAfter: string | undefined;

      while (hasMore) {
        const response = await stripe.charges.list({
          ...queryParams,
          starting_after: startingAfter,
        });

        allCharges.push(...response.data);
        hasMore = response.has_more;
        if (response.data.length > 0) {
          startingAfter = response.data[response.data.length - 1].id;
        }
      }

      let seededCharges = allCharges.filter(c => isSeededCharge(c));

      if (args.startDate || args.endDate) {
        const startDate = args.startDate || '2020-01-01';
        const endDate = args.endDate || '2099-12-31';
        charges = seededCharges.filter(c => isChargeInDateRange(c, startDate, endDate));
      } else {
        charges = seededCharges;
      }

      charges.sort((a, b) => {
        const aDate = a.metadata?.simulated_date || new Date(a.created * 1000).toISOString().split('T')[0];
        const bDate = b.metadata?.simulated_date || new Date(b.created * 1000).toISOString().split('T')[0];
        return aDate.localeCompare(bDate);
      });

      if (charges.length > limit) {
        charges = charges.slice(0, limit);
      }

      if (args.status) {
        charges = charges.filter((c) => c.status === args.status);
      } else {
        charges = charges.filter((c) => c.status !== 'pending');
      }

      const simplifiedCharges = charges.map((c) => {
        let customerName = 'N/A';
        if (c.customer && typeof c.customer === 'object' && 'name' in c.customer) {
          customerName = (c.customer as any).name || c.billing_details?.name || 'N/A';
        } else {
          customerName = c.billing_details?.name || 'N/A';
        }

        let customerEmail = 'N/A';
        if (c.customer && typeof c.customer === 'object' && 'email' in c.customer) {
          customerEmail = (c.customer as any).email || c.billing_details?.email || c.receipt_email || 'N/A';
        } else {
          customerEmail = c.billing_details?.email || c.receipt_email || 'N/A';
        }

        const capitalizeStatus = (status: string) => {
          return status.charAt(0).toUpperCase() + status.slice(1);
        };

        let description = c.description;
        
        if (!description && c.invoice && typeof c.invoice === 'object') {
          description = (c.invoice as any).description || null;
        }
        
        if (!description && c.metadata) {
          if (c.metadata.charge_type) {
            const chargeType = c.metadata.charge_type;
            const typeLabels: Record<string, string> = {
              'setup_fee': 'One-time Setup Fee',
              'subscription': 'Subscription Payment',
              'overage': 'API Overage',
              'upgrade': 'Storage Upgrade',
              'services': 'Implementation Services',
              'support': 'Premium Support Package',
            };
            description = typeLabels[chargeType] || `${chargeType.charAt(0).toUpperCase() + chargeType.slice(1)} Charge`;
          } else if (c.metadata.description) {
            description = c.metadata.description;
          }
        }
        
        if (!description) {
          description = 'No description';
        }

        return {
          id: c.id,
          amountCents: c.amount,
          amountFormatted: formatCurrency(c.amount),
          currency: c.currency.toUpperCase(),
          status: capitalizeStatus(c.status),
          disputed: c.disputed || false,
          customerEmail,
          customerName,
          description,
          created: new Date(c.created * 1000).toISOString(),
          failureMessage: c.failure_message,
        };
      });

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
      'Search charges using Stripe query syntax. ONLY supports: amount (e.g., amount>5000), status (e.g., status:\'failed\'), customer ID, created date. Does NOT support description or customer name searches.',
    inputSchema: z.object({
      query: z.string().describe('Stripe search query. Supported fields: amount, status, customer, created. Example: "amount>5000" or "status:\'failed\'"'),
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
        limit: 100,
        expand: ['data.customer'],
      });

      const seededResults = response.data
        .filter(c => isSeededCharge(c))
        .slice(0, args.limit || 10);

      const simplifiedCharges = seededResults.map((c) => {
        let customerName = 'N/A';
        if (c.customer && typeof c.customer === 'object' && 'name' in c.customer) {
          customerName = (c.customer as any).name || c.billing_details?.name || 'N/A';
        } else {
          customerName = c.billing_details?.name || 'N/A';
        }

        let customerEmail = 'N/A';
        if (c.customer && typeof c.customer === 'object' && 'email' in c.customer) {
          customerEmail = (c.customer as any).email || c.billing_details?.email || c.receipt_email || 'N/A';
        } else {
          customerEmail = c.billing_details?.email || c.receipt_email || 'N/A';
        }

        const capitalizeStatus = (status: string) => {
          return status.charAt(0).toUpperCase() + status.slice(1);
        };

        return {
          id: c.id,
          amountCents: c.amount,
          amountFormatted: formatCurrency(c.amount),
          currency: c.currency.toUpperCase(),
          status: capitalizeStatus(c.status),
          disputed: c.disputed || false,
          customerEmail,
          customerName,
          description: c.description || 'No description',
          created: new Date(c.created * 1000).toISOString(),
          failureMessage: c.failure_message,
        };
      });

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
        limit: 100,
        created: { gte: startTimestamp },
        expand: ['data.customer'],
      });

      const failedCharges = response.data
        .filter((c) => c.status === 'failed' && isSeededCharge(c))
        .slice(0, limit);

      const failedPayments = failedCharges.map((c) => {
        let customerName = 'N/A';
        let customerEmail = 'N/A';
        
        if (c.customer && typeof c.customer === 'object' && 'name' in c.customer) {
          customerName = (c.customer as any).name || c.billing_details?.name || 'N/A';
          customerEmail = (c.customer as any).email || c.billing_details?.email || c.receipt_email || 'N/A';
        } else {
          customerName = c.billing_details?.name || 'N/A';
          customerEmail = c.billing_details?.email || c.receipt_email || 'N/A';
        }

        return {
          id: c.id,
          amountCents: c.amount,
          amountFormatted: formatCurrency(c.amount),
          customerName,
          customerEmail,
          failureCode: c.failure_code,
          failureMessage: c.failure_message || 'No message provided',
          declineCode: c.outcome?.seller_message || c.outcome?.reason || 'Unknown',
          created: new Date(c.created * 1000).toISOString(),
          suggestion: getFailureSuggestion(c.failure_code, c.outcome?.reason),
        };
      });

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

  // ===========================================================================
  // PENDING PAYMENT INTENTS
  // ===========================================================================

  @DaemoFunction({
    description:
      'List pending payment intents (incomplete transactions). Returns payment intent ID, amount, customer, and description for transactions that have been initiated but not yet completed.',
    inputSchema: z.object({
      limit: z.number().min(1).max(100).default(10).describe('Number of pending payments to return'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      pendingPayments: z.array(z.any()).optional(),
      count: z.number().optional(),
      error: z.any().optional(),
    }),
  })
  async listPendingPayments(args: { limit?: number }): Promise<PendingPaymentsResult> {
    try {
      const stripe = getStripeClient();

      const response = await stripe.paymentIntents.list({
        limit: 100,
        expand: ['data.customer'],
      });

      const pendingPaymentIntents = response.data.filter(
        (pi) => (pi.status === 'requires_payment_method' || 
                pi.status === 'requires_confirmation' || 
                pi.status === 'requires_action' ||
                pi.status === 'processing') &&
                isSeededPaymentIntent(pi) &&
                pi.customer && 
                typeof pi.customer === 'object' && 
                'name' in pi.customer &&
                !!(pi.customer as any).name
      );

      const capitalizePaymentIntentStatus = (status: string) => {
        // Convert snake_case to Title Case: requires_payment_method -> Requires Payment Method
        return status.split('_').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
      };

      const pendingPayments = pendingPaymentIntents.map((pi) => {
        let customerName = 'N/A';
        let customerEmail = 'N/A';
        
        if (pi.customer && typeof pi.customer === 'object' && 'name' in pi.customer) {
          customerName = (pi.customer as any).name || 'N/A';
          customerEmail = (pi.customer as any).email || 'N/A';
        }

        return {
          id: pi.id,
          amountCents: pi.amount,
          amountFormatted: formatCurrency(pi.amount),
          currency: pi.currency.toUpperCase(),
          status: capitalizePaymentIntentStatus(pi.status),
          description: pi.description || 'Payment for Invoice',
          customerName,
          customerEmail,
          created: new Date(pi.created * 1000).toISOString(),
        };
      }).filter(payment => payment.customerName !== 'N/A');

      return {
        success: true,
        pendingPayments,
        count: pendingPayments.length,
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
  // CHARGE DETAILS
  // ===========================================================================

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
        expand: ['customer', 'balance_transaction', 'payment_intent'],
      });

      let customerName = 'N/A';
      if (charge.customer && typeof charge.customer === 'object' && 'name' in charge.customer) {
        customerName = (charge.customer as any).name || charge.billing_details?.name || 'N/A';
      } else {
        customerName = charge.billing_details?.name || 'N/A';
      }

      let customerEmail = 'N/A';
      if (charge.customer && typeof charge.customer === 'object' && 'email' in charge.customer) {
        customerEmail = (charge.customer as any).email || charge.billing_details?.email || charge.receipt_email || 'N/A';
      } else {
        customerEmail = charge.billing_details?.email || charge.receipt_email || 'N/A';
      }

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
        customerEmail,
        customerName,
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
      'List open disputes that need response. Disputes occur when customers contest charges with their bank. Supports date range filtering using simulated_date metadata from the associated charge.',
    inputSchema: z.object({
      limit: z.number().min(1).max(100).default(10).describe('Number of disputes to return'),
      startDate: z.string().optional().describe('Start date for filtering (YYYY-MM-DD). Uses simulated_date from charge metadata if available.'),
      endDate: z.string().optional().describe('End date for filtering (YYYY-MM-DD). Uses simulated_date from charge metadata if available.'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      disputes: z.array(z.any()).optional(),
      count: z.number().optional(),
      error: z.any().optional(),
    }),
  })
  async listDisputes(args: { limit?: number; startDate?: string; endDate?: string }): Promise<DisputeListResult> {
    try {
      const stripe = getStripeClient();

      const wideStartTimestamp = Math.floor(new Date('2024-01-01').getTime() / 1000);
      const wideEndTimestamp = Math.floor(new Date('2027-12-31T23:59:59').getTime() / 1000);

      const allDisputes: Stripe.Dispute[] = [];
      let hasMore = true;
      let startingAfter: string | undefined;

      while (hasMore) {
        const response = await stripe.disputes.list({
          created: { gte: wideStartTimestamp, lte: wideEndTimestamp },
          limit: 100,
          expand: ['data.charge.customer'],
          starting_after: startingAfter,
        });

        allDisputes.push(...response.data);
        hasMore = response.has_more;
        if (response.data.length > 0) {
          startingAfter = response.data[response.data.length - 1].id;
        }
      }

      const isDisputeInDateRange = (d: Stripe.Dispute, startDate?: string, endDate?: string): boolean => {
        if (!startDate && !endDate) return true;
        
        const charge = typeof d.charge === 'object' ? d.charge as any : null;
        if (!charge) {
          const disputeDate = new Date(d.created * 1000).toISOString().split('T')[0];
          const start = startDate || '2020-01-01';
          const end = endDate || '2099-12-31';
          return disputeDate >= start && disputeDate <= end;
        }
        
        const simulatedDate = charge.metadata?.simulated_date;
        if (simulatedDate) {
          const start = startDate || '2020-01-01';
          const end = endDate || '2099-12-31';
          return simulatedDate >= start && simulatedDate <= end;
        }
        
        const disputeDate = new Date(d.created * 1000).toISOString().split('T')[0];
        const start = startDate || '2020-01-01';
        const end = endDate || '2099-12-31';
        return disputeDate >= start && disputeDate <= end;
      };

      let filteredDisputes = allDisputes.filter(d => isSeededDispute(d));

      if (args.startDate || args.endDate) {
        filteredDisputes = filteredDisputes.filter(d => isDisputeInDateRange(d, args.startDate, args.endDate));
      }

      filteredDisputes = filteredDisputes.filter((d) => {
        const charge = typeof d.charge === 'object' ? d.charge as any : null;
        if (!charge) return false;
        
        if (charge.customer && typeof charge.customer === 'object') {
          return 'id' in charge.customer || 'name' in charge.customer;
        }
        
        return !!charge.billing_details?.name;
      });

      if (filteredDisputes.length > (args.limit || 10)) {
        filteredDisputes = filteredDisputes.slice(0, args.limit || 10);
      }

      const disputes = filteredDisputes.map((d) => {
        let customerName = 'N/A';
        
        // Disputes expand charge, which can expand customer
        if (d.charge && typeof d.charge === 'object' && 'customer' in d.charge) {
          const charge = d.charge as any;
          if (charge.customer && typeof charge.customer === 'object' && 'name' in charge.customer) {
            customerName = charge.customer.name || charge.billing_details?.name || 'N/A';
          } else {
            customerName = charge.billing_details?.name || 'N/A';
          }
        }

        const chargeId = typeof d.charge === 'string' 
          ? d.charge 
          : (d.charge as any)?.id || 'N/A';

        return {
          id: d.id,
          chargeId,
          amountCents: d.amount,
          amountFormatted: formatCurrency(d.amount),
          currency: d.currency.toUpperCase(),
          status: d.status,
          reason: d.reason,
          customerName,
          created: new Date(d.created * 1000).toISOString(),
          evidenceDueBy: d.evidence_details?.due_by
            ? new Date(d.evidence_details.due_by * 1000).toISOString()
            : null,
        };
      });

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

      const charges = await stripe.charges.list({
        customer: customer.id,
        limit: 20,
      });

      const capitalizeStatus = (status: string) => {
        return status.charAt(0).toUpperCase() + status.slice(1);
      };

      const recentCharges = charges.data
        .filter(c => isSeededCharge(c))
        .slice(0, 3)
        .map((c) => ({
          id: c.id,
          amountFormatted: formatCurrency(c.amount),
          description: c.description || 'No description',
          status: capitalizeStatus(c.status),
        }));

      const paymentIntents = await stripe.paymentIntents.list({
        customer: customer.id,
        limit: 20,
      });

      const pendingFromPI = paymentIntents.data
        .filter((pi) => 
          (pi.status === 'requires_payment_method' || 
          pi.status === 'requires_confirmation' || 
          pi.status === 'requires_action' ||
          pi.status === 'processing') &&
          isSeededPaymentIntent(pi)
        )
        .map((pi) => {
          const amountCents = pi.amount ?? 0;
          return {
            id: pi.id,
            amountCents,
            amountFormatted: formatCurrency(amountCents),
            description: pi.description || 'Payment for Invoice',
            status: 'pending',
          };
        });

      const pendingPayments = pendingFromPI;

      return {
        success: true,
        customer: {
          id: customer.id,
          email: customer.email,
          name: customer.name || null,
          phone: customer.phone || null,
          balance: customer.balance,
          balanceFormatted: formatCurrency(customer.balance),
        },
        recentCharges,
        pendingPayments,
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
  // INVOICES
  // ===========================================================================

  @DaemoFunction({
    description:
      'List invoices for a customer by email or customer ID. Shows invoice amounts, status, and associated charge IDs. Useful for finding duplicate charges or understanding billing history.',
    inputSchema: z.object({
      customerEmail: z.string().optional().describe('Customer email address'),
      customerId: z.string().optional().describe('Customer ID (starts with cus_)'),
      limit: z.number().min(1).max(100).default(10).describe('Number of invoices to return'),
      status: z.enum(['draft', 'open', 'paid', 'uncollectible', 'void']).optional().describe('Filter by invoice status'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      invoices: z.array(z.any()).optional(),
      count: z.number().optional(),
      error: z.any().optional(),
    }),
  })
  async listCustomerInvoices(args: {
    customerEmail?: string;
    customerId?: string;
    limit?: number;
    status?: 'draft' | 'open' | 'paid' | 'uncollectible' | 'void';
  }): Promise<InvoiceListResult> {
    try {
      if (!args.customerEmail && !args.customerId) {
        return {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Provide either customerEmail or customerId',
          },
        };
      }

      const stripe = getStripeClient();
      
      // Find customer ID if email provided
      let customerId = args.customerId;
      if (!customerId && args.customerEmail) {
        const customers = await stripe.customers.list({
          email: args.customerEmail,
          limit: 1,
        });
        if (customers.data.length === 0) {
          return {
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `No customer found with email: ${args.customerEmail}`,
            },
          };
        }
        customerId = customers.data[0].id;
      }

      const queryParams: Stripe.InvoiceListParams = {
        customer: customerId,
        limit: 100,
        expand: ['data.charge'],
      };
      
      if (args.status) {
        queryParams.status = args.status;
      }

      const response = await stripe.invoices.list(queryParams);

      const seededInvoices = response.data
        .filter(inv => isSeededInvoice(inv))
        .slice(0, args.limit || 10);

      const invoices = seededInvoices.map((inv) => {
        let chargeId: string | null = null;
        if (inv.charge) {
          chargeId = typeof inv.charge === 'string' ? inv.charge : inv.charge.id;
        }

        return {
          id: inv.id,
          number: inv.number,
          customerName: inv.customer_name || 'N/A',
          customerEmail: inv.customer_email || 'N/A',
          amountDueCents: inv.amount_due,
          amountDueFormatted: formatCurrency(inv.amount_due),
          amountPaidCents: inv.amount_paid,
          amountPaidFormatted: formatCurrency(inv.amount_paid),
          status: inv.status || 'unknown',
          description: inv.description,
          created: new Date(inv.created * 1000).toISOString(),
          dueDate: inv.due_date ? new Date(inv.due_date * 1000).toISOString() : null,
          paidAt: inv.status_transitions?.paid_at 
            ? new Date(inv.status_transitions.paid_at * 1000).toISOString() 
            : null,
          chargeId,
          metadata: inv.metadata || {},
        };
      });

      return {
        success: true,
        invoices,
        count: invoices.length,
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
      'Get detailed information about a specific invoice including line items. Use this to see exactly what was charged and identify duplicates.',
    inputSchema: z.object({
      invoiceId: z.string().describe('The invoice ID (starts with in_)'),
    }),
    outputSchema: z.object({
      success: z.boolean(),
      invoice: z.any().optional(),
      lineItems: z.array(z.any()).optional(),
      error: z.any().optional(),
    }),
  })
  async getInvoiceDetails(args: { invoiceId: string }): Promise<InvoiceDetailsResult> {
    try {
      const stripe = getStripeClient();

      const invoice = await stripe.invoices.retrieve(args.invoiceId, {
        expand: ['charge', 'lines.data'],
      });

      let chargeId: string | null = null;
      if (invoice.charge) {
        chargeId = typeof invoice.charge === 'string' ? invoice.charge : invoice.charge.id;
      }

      const invoiceDetails = {
        id: invoice.id,
        number: invoice.number,
        customerName: invoice.customer_name || 'N/A',
        customerEmail: invoice.customer_email || 'N/A',
        amountDueCents: invoice.amount_due,
        amountDueFormatted: formatCurrency(invoice.amount_due),
        amountPaidCents: invoice.amount_paid,
        amountPaidFormatted: formatCurrency(invoice.amount_paid),
        status: invoice.status || 'unknown',
        created: new Date(invoice.created * 1000).toISOString(),
        dueDate: invoice.due_date ? new Date(invoice.due_date * 1000).toISOString() : null,
        paidAt: invoice.status_transitions?.paid_at 
          ? new Date(invoice.status_transitions.paid_at * 1000).toISOString() 
          : null,
        chargeId,
        metadata: invoice.metadata || {},
      };

      const lineItems = invoice.lines?.data.map((line) => ({
        id: line.id,
        description: line.description || 'No description',
        amountCents: line.amount,
        amountFormatted: formatCurrency(line.amount),
        quantity: line.quantity || 1,
      })) || [];

      return {
        success: true,
        invoice: invoiceDetails,
        lineItems,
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
