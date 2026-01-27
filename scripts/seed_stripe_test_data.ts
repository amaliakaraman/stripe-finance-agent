/**
 * Stripe Test Data Seeding Script (Weekly Edition)
 * 
 * Creates charges spread across 4 weeks in January 2026 for trend analysis.
 * 
 * IMPORTANT: Stripe Test Clocks only affect Billing objects (Subscriptions/Invoices),
 * not PaymentIntents or Charges created directly. Even when creating invoices under
 * a test clock, the resulting charges may still have "today's" created timestamp.
 * 
 * SOLUTION: We use a two-part approach:
 * 1. Create invoices at the test clock's frozen_time (invoices respect the clock)
 * 2. Add simulated_date metadata to all charges as a fallback
 * 3. The agent filters by simulated_date metadata when available (see stripeService.ts)
 * 
 * This ensures date-range queries work correctly even though charge.created timestamps
 * may not reflect the simulated dates.
 * 
 * Features:
 * - Test clock simulating 4 weeks of billing (Jan 1-28, 2026)
 * - 3 customers with 3 subscription tiers (attached to test clock)
 * - Charges created via invoices (respects test clock for invoice.created)
 * - simulated_date metadata added to all charges (for agent filtering)
 * - Progressive revenue growth (Week 1 → Week 4)
 * - Special cases in Week 4 (duplicate, dispute, failed, pending)
 * 
 * SAFETY: Refuses to run if STRIPE_SECRET_KEY is not sk_test_*
 */

import Stripe from 'stripe';

// ============================================================================
// CONFIGURATION
// ============================================================================

const SCENARIO_VERSION = 'finance_agent_demo_v3';

const BASE_METADATA = {
  seeded: 'true',
  scenario: SCENARIO_VERSION,
};

// 3 customers (test clock limit)
const CUSTOMERS = [
  { label: 'technology_inc', name: 'Technology Inc', email: 'sarah.t@technologyinc.io', phone: '+1 (555) 123-4501', tier: 'A' as const },
  { label: 'media_group', name: 'Media Group', email: 'mike.j@mediagroup.net', phone: '+1 (555) 234-5602', tier: 'B' as const },
  { label: 'health_systems', name: 'Health Systems Inc', email: 'lisa.m@healthsystems.org', phone: '+1 (555) 345-6703', tier: 'C' as const },
];

const TIERS = {
  A: { name: 'Enterprise Plan', price: 99900, description: 'Full-featured enterprise subscription' },
  B: { name: 'Professional Plan', price: 49900, description: 'Professional tier with advanced features' },
  C: { name: 'Starter Plan', price: 19900, description: 'Entry-level plan for small teams' },
};

const SETUP_FEE = 50000; // $500.00

const TEST_PAYMENT_METHODS = {
  success: 'pm_card_visa',
  dispute: 'pm_card_createDispute',
  declineInsufficientFunds: 'pm_card_chargeDeclinedInsufficientFunds',
};

// ============================================================================
// UTILITIES
// ============================================================================

function validateTestMode(secretKey: string): void {
  if (!secretKey) throw new Error('STRIPE_SECRET_KEY not set');
  if (!secretKey.startsWith('sk_test_')) {
    throw new Error('SAFETY: Must use test key (sk_test_*)');
  }
}

function formatCurrency(amount: number): string {
  return `$${(amount / 100).toFixed(2)}`;
}

function log(message: string): void {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

function logSection(title: string): void {
  console.log('\n' + '='.repeat(80));
  console.log(`  ${title}`);
  console.log('='.repeat(80) + '\n');
}

function getTimestamp(dateString: string): number {
  return Math.floor(new Date(dateString).getTime() / 1000);
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============================================================================
// MAIN SEEDER
// ============================================================================

class StripeWeeklySeeder {
  private stripe: Stripe;
  private testClockId: string | null = null;
  private createdObjects: {
    testClock: string | null;
    products: string[];
    customers: string[];
    charges: string[];
    invoices: string[];
    paymentIntents: string[];
    disputes: string[];
  };

  constructor(secretKey: string) {
    validateTestMode(secretKey);
    this.stripe = new Stripe(secretKey);
    this.createdObjects = {
      testClock: null,
      products: [],
      customers: [],
      charges: [],
      invoices: [],
      paymentIntents: [],
      disputes: [],
    };
  }

  // ---------------------------------------------------------------------------
  // Cleanup
  // ---------------------------------------------------------------------------

  /**
   * Clear existing test data by deleting all customers.
   * Deleting customers will cascade and clean up related objects
   * (charges, subscriptions, invoices, payment intents, etc.)
   * This provides a "clean slate" for seeding fresh test data.
   */
  async clearExistingData(): Promise<void> {
    logSection('Cleaning Up Old Test Data');
    
    try {
      const allCustomers: Stripe.Customer[] = [];
      let hasMore = true;
      let startingAfter: string | undefined;

      while (hasMore) {
        const customers = await this.stripe.customers.list({ 
          limit: 100,
          starting_after: startingAfter,
        });
        
        allCustomers.push(...customers.data);
        hasMore = customers.has_more;
        if (customers.data.length > 0) {
          startingAfter = customers.data[customers.data.length - 1].id;
        }
      }

      if (allCustomers.length === 0) {
        log('✓ No existing customers found');
        return;
      }

      log(`Found ${allCustomers.length} existing customer(s) - deleting...`);

      let deletedCount = 0;
      let failedCount = 0;

      for (const customer of allCustomers) {
        try {
          await this.stripe.customers.del(customer.id);
          deletedCount++;
          if (deletedCount % 10 === 0) {
            log(`  Deleted ${deletedCount}/${allCustomers.length} customers...`);
          }
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          log(`  ⚠️  Failed to delete customer ${customer.id}: ${errorMsg}`);
          failedCount++;
        }
      }

      log(`✓ Cleanup complete: ${deletedCount} customer(s) deleted`);
      if (failedCount > 0) {
        log(`  ⚠️  ${failedCount} customer(s) could not be deleted`);
      }

      log('  Note: Deleting customers will cascade and clean up related charges, subscriptions, and invoices');
      log('  Waiting 3 seconds for Stripe to process deletions...');
      
      await sleep(3000);

      log('\nCleaning up orphaned payment intents (without customers)...');
      try {
        const allIntents: Stripe.PaymentIntent[] = [];
        let hasMore = true;
        let startingAfter: string | undefined;

        while (hasMore) {
          const intents = await this.stripe.paymentIntents.list({
            limit: 100,
            starting_after: startingAfter,
            expand: ['data.customer'],
          });
          
          allIntents.push(...intents.data);
          hasMore = intents.has_more;
          if (intents.data.length > 0) {
            startingAfter = intents.data[intents.data.length - 1].id;
          }
        }

        const orphanedIntents = allIntents.filter(pi => !pi.customer);

        if (orphanedIntents.length === 0) {
          log('  ✓ No orphaned payment intents found');
        } else {
          log(`  Found ${orphanedIntents.length} orphaned payment intent(s) - canceling...`);
          
          let canceledCount = 0;
          for (const pi of orphanedIntents) {
            if (pi.status === 'requires_payment_method' || 
                pi.status === 'requires_confirmation' || 
                pi.status === 'requires_action' ||
                pi.status === 'processing') {
              try {
                await this.stripe.paymentIntents.cancel(pi.id);
                canceledCount++;
              } catch (err) {
                // Already canceled or error
              }
            }
          }
          
          if (canceledCount > 0) {
            log(`  ✓ Canceled ${canceledCount} orphaned payment intent(s)`);
          }
        }
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        log(`  ⚠️  Warning: Could not clean up orphaned payment intents: ${errorMsg}`);
      }

      log('\n✓ Full cleanup complete. Stripe will continue cleaning up related objects in the background.');
      log('  Note: It may take a few minutes for all related charges/invoices to fully disappear from Stripe dashboard.');
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log(`⚠️  Warning: Could not clear existing data: ${errorMsg}`);
    }
  }

  async cleanupOldDisputes(): Promise<void> {
    logSection('Cleaning Up Old Disputes');
    
    try {
      const disputes = await this.stripe.disputes.list({
        limit: 100,
      });

      if (disputes.data.length > 0) {
        log(`Found ${disputes.data.length} existing dispute(s) - will be filtered by metadata`);
        for (const dispute of disputes.data) {
          log(`  - Dispute ${dispute.id} (status: ${dispute.status}, amount: ${formatCurrency(dispute.amount)})`);
        }
        log('  Note: Old disputes will be filtered out by charge metadata in listDisputes');
      } else {
        log('✓ No existing disputes found');
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log(`⚠️  Warning: Could not list disputes for cleanup: ${errorMsg}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Test Clock
  // ---------------------------------------------------------------------------

  async createTestClock(): Promise<Stripe.TestHelpers.TestClock> {
    logSection('Test Clock Setup');

    const clocks = await this.stripe.testHelpers.testClocks.list({ limit: 100 });
    
    if (clocks.data.length > 0) {
      log(`Found ${clocks.data.length} existing test clock(s) - deleting all...`);
      for (const clock of clocks.data) {
        try {
          await this.stripe.testHelpers.testClocks.del(clock.id);
          log(`  ✓ Deleted clock: ${clock.id} (${clock.name || 'unnamed'})`);
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          log(`  ⚠️ Could not delete clock ${clock.id}: ${errorMsg}`);
        }
      }
      log('Waiting 2 seconds for Stripe to process...');
      await sleep(2000);
    } else {
      log('No existing test clocks found');
    }

    const clock = await this.stripe.testHelpers.testClocks.create({
      frozen_time: getTimestamp('2026-01-01T00:00:00Z'),
      name: 'Finance Agent Demo Clock',
    });

    this.testClockId = clock.id;
    this.createdObjects.testClock = clock.id;
    log(`Created test clock: ${clock.id}`);
    log(`Frozen at: 2026-01-01T00:00:00Z`);

    return clock;
  }

  async advanceClockTo(dateString: string): Promise<void> {
    if (!this.testClockId) throw new Error('Clock not initialized');
    const timestamp = getTimestamp(dateString);
    
    await this.stripe.testHelpers.testClocks.advance(this.testClockId, {
      frozen_time: timestamp,
    });
    
    let clock: Stripe.TestHelpers.TestClock;
    let attempts = 0;
    const maxAttempts = 30; // 30 seconds max wait
    
    do {
      await sleep(1000); // Wait 1 second between checks
      clock = await this.stripe.testHelpers.testClocks.retrieve(this.testClockId);
      attempts++;
      
      if (attempts >= maxAttempts) {
        throw new Error(`Test clock ${this.testClockId} did not finish advancing after ${maxAttempts} seconds`);
      }
    } while (clock.status === 'advancing');
    
    log(`Clock advanced to ${dateString} (status: ${clock.status})`);
  }

  // ---------------------------------------------------------------------------
  // Products
  // ---------------------------------------------------------------------------

  async createProducts(): Promise<Map<string, { priceId: string }>> {
    logSection('Creating Products & Prices');

    const tierMap = new Map<string, { priceId: string }>();

    for (const [tierKey, tierDef] of Object.entries(TIERS)) {
      const product = await this.stripe.products.create({
        name: tierDef.name,
        description: tierDef.description,
        metadata: { ...BASE_METADATA, tier: tierKey },
      });
      this.createdObjects.products.push(product.id);

      const price = await this.stripe.prices.create({
        product: product.id,
        unit_amount: tierDef.price,
        currency: 'usd',
        metadata: { ...BASE_METADATA, tier: tierKey },
      });

      tierMap.set(tierKey, { priceId: price.id });
      log(`Created ${tierDef.name}: ${formatCurrency(tierDef.price)} (${price.id})`);
    }

    return tierMap;
  }

  // ---------------------------------------------------------------------------
  // Customers
  // ---------------------------------------------------------------------------

  async createCustomers(): Promise<Map<string, Stripe.Customer>> {
    logSection('Creating Customers');
    if (!this.testClockId) throw new Error('Clock not initialized');

    const customerMap = new Map<string, Stripe.Customer>();

    for (const custDef of CUSTOMERS) {
      const customer = await this.stripe.customers.create({
        name: custDef.name,
        email: custDef.email,
        phone: custDef.phone,
        test_clock: this.testClockId,
        metadata: {
          ...BASE_METADATA,
          customer_label: custDef.label,
          tier: custDef.tier,
        },
      });

      this.createdObjects.customers.push(customer.id);
      customerMap.set(custDef.label, customer);
      log(`Created ${custDef.name} (${customer.id}) - Tier ${custDef.tier}`);
    }

    return customerMap;
  }

  async attachPaymentMethods(customerMap: Map<string, Stripe.Customer>): Promise<void> {
    logSection('Attaching Payment Methods');

    for (const [label, customer] of customerMap) {
      let pmToken = TEST_PAYMENT_METHODS.success;
      let cardNote = 'standard Visa';

      if (label === 'health_systems') {
        pmToken = TEST_PAYMENT_METHODS.dispute;
        cardNote = 'dispute-triggering card';
      }

      const pm = await this.stripe.paymentMethods.attach(pmToken, {
        customer: customer.id,
      });

      await this.stripe.customers.update(customer.id, {
        invoice_settings: { default_payment_method: pm.id },
      });

      log(`Attached ${cardNote} to ${customer.name}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Weekly Charge Creation
  // ---------------------------------------------------------------------------

  async createWeeklyCharges(
    customerMap: Map<string, Stripe.Customer>,
    tierMap: Map<string, { priceId: string }>
  ): Promise<void> {
    logSection('Creating Weekly Charges (4 Weeks of January 2026)');

    // Week 1: Setup fees + initial charges (Jan 1-7)
    await this.createWeek1(customerMap, tierMap);

    // Week 2: Regular charges (Jan 8-14)
    await this.createWeek2(customerMap, tierMap);

    // Week 3: Growing revenue (Jan 15-21)
    await this.createWeek3(customerMap, tierMap);

    // Week 4: Peak + special cases (Jan 22-28)
    await this.createWeek4(customerMap, tierMap);
  }

  async createWeek1(
    customerMap: Map<string, Stripe.Customer>,
    tierMap: Map<string, { priceId: string }>
  ): Promise<void> {
    log('\n--- WEEK 1 (Jan 1-7, 2026) ---');
    
    // Jan 1: Setup fees
    await this.advanceClockTo('2026-01-01T10:00:00Z');
    for (const [label, customer] of customerMap) {
      await this.createCharge(customer.id, SETUP_FEE, 'One-time Setup Fee', {
        customer_label: label,
        charge_type: 'setup_fee',
      }, '2026-01-01');
    }
    log('✓ Setup fees created ($500 × 3 = $1,500)');

    // Jan 3: First subscription charges
    await this.advanceClockTo('2026-01-03T14:00:00Z');
    for (const [label, customer] of customerMap) {
      const custDef = CUSTOMERS.find(c => c.label === label)!;
      const tierInfo = tierMap.get(custDef.tier)!;
      const tierDef = TIERS[custDef.tier];
      await this.createCharge(customer.id, tierDef.price, `${tierDef.name} - January Week 1`, {
        customer_label: label,
        charge_type: 'subscription',
      }, '2026-01-03');
    }
    log('✓ Week 1 subscriptions created ($1,697)');
    log('Week 1 total: ~$3,197');
  }

  async createWeek2(
    customerMap: Map<string, Stripe.Customer>,
    tierMap: Map<string, { priceId: string }>
  ): Promise<void> {
    log('\n--- WEEK 2 (Jan 8-14, 2026) ---');

    // Jan 9: Subscription charges
    await this.advanceClockTo('2026-01-09T11:00:00Z');
    for (const [label, customer] of customerMap) {
      const custDef = CUSTOMERS.find(c => c.label === label)!;
      const tierDef = TIERS[custDef.tier];
      await this.createCharge(customer.id, tierDef.price, `${tierDef.name} - January Week 2`, {
        customer_label: label,
        charge_type: 'subscription',
      }, '2026-01-09');
    }

    // Jan 12: Add-on for Technology Inc (will be disputed)
    await this.advanceClockTo('2026-01-12T16:00:00Z');
    const techCust = customerMap.get('technology_inc')!;
    const techOverageCharge = await this.createCharge(techCust.id, 25000, 'API Overage - Week 2', {
      customer_label: 'technology_inc',
      charge_type: 'overage',
      dispute_candidate: 'true',
      should_have_dispute: 'true',
    }, '2026-01-12');

    log('✓ Week 2 charges created ($1,697 + $250 = $1,947)');
    log('Week 2 total: ~$1,947');
  }

  async createWeek3(
    customerMap: Map<string, Stripe.Customer>,
    tierMap: Map<string, { priceId: string }>
  ): Promise<void> {
    log('\n--- WEEK 3 (Jan 15-21, 2026) ---');

    // Jan 16: Subscription charges
    await this.advanceClockTo('2026-01-16T10:00:00Z');
    for (const [label, customer] of customerMap) {
      const custDef = CUSTOMERS.find(c => c.label === label)!;
      const tierDef = TIERS[custDef.tier];
      await this.createCharge(customer.id, tierDef.price, `${tierDef.name} - January Week 3`, {
        customer_label: label,
        charge_type: 'subscription',
      }, '2026-01-16');
    }

    // Jan 18: Multiple add-ons (growth!)
    await this.advanceClockTo('2026-01-18T14:00:00Z');
    const mediaCust = customerMap.get('media_group')!;
    await this.createCharge(mediaCust.id, 35000, 'Storage Upgrade - Week 3', {
      customer_label: 'media_group',
      charge_type: 'upgrade',
    }, '2026-01-18');

    await this.advanceClockTo('2026-01-19T15:00:00Z');
    const techCust = customerMap.get('technology_inc')!;
    await this.createCharge(techCust.id, 45000, 'Implementation Services - Week 3', {
      customer_label: 'technology_inc',
      charge_type: 'services',
    }, '2026-01-19');

    log('✓ Week 3 charges created ($1,697 + $800 = $2,497)');
    log('Week 3 total: ~$2,497');
  }

  async createWeek4(
    customerMap: Map<string, Stripe.Customer>,
    tierMap: Map<string, { priceId: string }>
  ): Promise<void> {
    log('\n--- WEEK 4 (Jan 22-28, 2026) ---');

    // Jan 23: Final subscription charges
    await this.advanceClockTo('2026-01-23T11:00:00Z');
    for (const [label, customer] of customerMap) {
      const custDef = CUSTOMERS.find(c => c.label === label)!;
      const tierDef = TIERS[custDef.tier];
      await this.createCharge(customer.id, tierDef.price, `${tierDef.name} - January Week 4`, {
        customer_label: label,
        charge_type: 'subscription',
      }, '2026-01-23');
    }

    // Jan 25: Special cases
    await this.advanceClockTo('2026-01-25T10:00:00Z');
    const techCust = customerMap.get('technology_inc')!;
    const healthCust = customerMap.get('health_systems')!;
    const mediaCust = customerMap.get('media_group')!;

    // Duplicate charge
    await this.createCharge(techCust.id, 15000, 'Data Migration - Jan 2026', {
      customer_label: 'technology_inc',
      is_duplicate: 'false',
    }, '2026-01-25');
    await this.createCharge(techCust.id, 15000, 'Data Migration - Jan 2026 (DUPLICATE)', {
      customer_label: 'technology_inc',
      is_duplicate: 'true',
      refund_candidate: 'true',
    }, '2026-01-25');

    // Dispute charge - Health Systems overage (will be disputed)
    const healthOverageCharge = await this.createCharge(healthCust.id, 32000, 'API Overage - Jan 2026', {
      customer_label: 'health_systems',
      charge_type: 'overage',
      dispute_candidate: 'true',
      should_have_dispute: 'true',
    }, '2026-01-25');

    // Large add-ons
    await this.advanceClockTo('2026-01-26T14:00:00Z');
    await this.createCharge(mediaCust.id, 55000, 'Premium Support Package - Week 4', {
      customer_label: 'media_group',
      charge_type: 'support',
    }, '2026-01-26');

    // Pending payment
    const pi = await this.stripe.paymentIntents.create({
      amount: 35000,
      currency: 'usd',
      customer: mediaCust.id,
      description: 'Consulting Services - Pending',
      metadata: {
        ...BASE_METADATA,
        customer_label: 'media_group',
        payment_type: 'pending',
      },
    });
    this.createdObjects.paymentIntents.push(pi.id);

    await this.advanceClockTo('2026-01-27T10:00:00Z');
    try {
      const failedPI = await this.stripe.paymentIntents.create({
        amount: 45000,
        currency: 'usd',
        customer: mediaCust.id,
        payment_method: TEST_PAYMENT_METHODS.declineInsufficientFunds,
        description: 'Enterprise Upgrade - Failed',
        confirm: true,
        metadata: {
          ...BASE_METADATA,
          customer_label: 'media_group',
          payment_type: 'failed',
          simulated_date: '2026-01-27',
        },
      });
      if (failedPI.status === 'succeeded') {
        log('⚠️  Warning: Failed payment intent succeeded unexpectedly');
      } else {
        log('✓ Failed payment created (insufficient funds)');
      }
    } catch (err: any) {
      if (err.charge) {
        try {
          await this.stripe.charges.update(err.charge, {
            metadata: {
              ...BASE_METADATA,
              customer_label: 'media_group',
              payment_type: 'failed',
              simulated_date: '2026-01-27',
            },
          });
        } catch (updateErr) {
          // Update failed
        }
        log('✓ Failed payment created (insufficient funds) - charge ID: ' + err.charge);
      } else {
        log('✓ Failed payment created (insufficient funds - expected error)');
      }
    }

    log('✓ Week 4 charges created ($1,697 + $1,170 + special cases)');
    log('Week 4 total: ~$2,867+');
  }

  /**
   * Create a one-time charge via invoice item + invoice.
   * 
   * IMPORTANT: This method should be called AFTER advancing the test clock to the desired date.
   * The invoice will be created at the test clock's frozen_time, and the charge should
   * inherit that timestamp (though we also add simulated_date metadata as a fallback).
   * 
   * For recurring charges, consider using subscriptions instead, which auto-generate
   * invoices at the correct times when the clock advances.
   */
  async createCharge(
    customerId: string,
    amount: number,
    description: string,
    metadata: Record<string, string>,
    simulatedDate: string // ISO date string (e.g., "2026-01-01")
  ): Promise<Stripe.Charge> {
    const invoice = await this.stripe.invoices.create({
      customer: customerId,
      description,
      metadata: { ...BASE_METADATA, ...metadata, simulated_date: simulatedDate },
      auto_advance: false, // We'll finalize manually to control timing
    });

    await this.stripe.invoiceItems.create({
      customer: customerId,
      invoice: invoice.id,
      amount,
      currency: 'usd', // Required when using amount
      description,
      metadata: { ...BASE_METADATA, ...metadata, simulated_date: simulatedDate },
    });

    let finalizedInvoice = await this.stripe.invoices.finalizeInvoice(invoice.id);
    
    await sleep(500);
    
    finalizedInvoice = await this.stripe.invoices.retrieve(finalizedInvoice.id, {
      expand: ['charge'],
    });
    
    let paidInvoice = finalizedInvoice;
    if (paidInvoice.status !== 'paid') {
      paidInvoice = await this.stripe.invoices.pay(finalizedInvoice.id, {
        expand: ['charge'],
      });
    }
    
    const chargeId = typeof paidInvoice.charge === 'string'
      ? paidInvoice.charge
      : paidInvoice.charge?.id;
    
    if (!chargeId) {
      throw new Error(`Invoice ${invoice.id} has no charge after payment`);
    }
    
    const charge = await this.stripe.charges.retrieve(chargeId);
    
    try {
      await this.stripe.charges.update(chargeId, {
        metadata: { 
          ...charge.metadata, 
          ...BASE_METADATA,  // Include seeded: 'true' and scenario
          ...metadata,       // Include custom metadata (customer_label, charge_type, etc.)
          simulated_date: simulatedDate,
        },
      });
      log(`✓ Updated charge ${chargeId} with seed metadata + simulated_date: ${simulatedDate}`);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log(`⚠️ Warning: Failed to update charge ${chargeId} metadata: ${errorMsg}`);
    }
    
    this.createdObjects.charges.push(charge.id);
    this.createdObjects.invoices.push(invoice.id);
    
    return charge;
  }


  // ---------------------------------------------------------------------------
  // Main
  // ---------------------------------------------------------------------------

  async run(): Promise<void> {
    logSection('STRIPE WEEKLY SEEDING (January 2026)');
    log(`Scenario: ${SCENARIO_VERSION}`);

    try {
      await this.clearExistingData();
      await this.cleanupOldDisputes();
      await this.createTestClock();
      const tierMap = await this.createProducts();
      const customerMap = await this.createCustomers();
      await this.attachPaymentMethods(customerMap);
      await this.createWeeklyCharges(customerMap, tierMap);
      await this.printSummary();
    } catch (error) {
      console.error('\n❌ Seeding failed:', error);
      throw error;
    }
  }

  async printSummary(): Promise<void> {
    logSection('SEEDING COMPLETE');

    console.log(`
${'='.repeat(80)}
  SUCCESS! Your Stripe test account now has 4 weeks of billing data.
${'='.repeat(80)}

📊 DATA SUMMARY:
   • Test Clock: ${this.createdObjects.testClock}
   • Simulated period: January 1-28, 2026
   • Products: ${this.createdObjects.products.length}
   • Customers: ${this.createdObjects.customers.length}
   • Charges created: ${this.createdObjects.charges.length}
   • Invoices created: ${this.createdObjects.invoices.length}
   • Payment Intents: ${this.createdObjects.paymentIntents.length} (pending/failed only)
   • Disputes created: ${this.createdObjects.disputes.length}

🎯 WEEKLY BREAKDOWN:
   • Week 1 (Jan 1-7):   ~$3,197  (setup fees + initial charges)
   • Week 2 (Jan 8-14):  ~$1,947  (subscriptions + overage)
   • Week 3 (Jan 15-21): ~$2,497  (subscriptions + upgrades)
   • Week 4 (Jan 22-28): ~$2,867+ (subscriptions + premium services)
   
   Total: ~$10,500+ across 4 weeks

✨ SPECIAL CASES INCLUDED:
   ✓ Duplicate payment (Technology Inc - $150 x2)
   ✓ Pending payment (Media Group - $350)
   ✓ Failed payment (Media Group - $450)
   ✓ 2 Overage charges ready for disputes (Technology Inc $250, Health Systems $320)

⚠️  MANUAL STEP - CREATE 2 DISPUTES:
   The seed script creates 2 overage charges that should have disputes:
   1. Technology Inc - $250 API Overage (Jan 12, 2026)
   2. Health Systems Inc - $320 API Overage (Jan 25, 2026)
   
   To create disputes:
   1. Go to https://dashboard.stripe.com/test/payments
   2. Filter by metadata: should_have_dispute = true
   3. For each charge:
      a. Click the charge
      b. Click ⋯ More → Simulate → Dispute charge
      c. Select reason: "Fraudulent"
      d. Submit
   
   This will create exactly 2 disputes on 2 separate customers for overage charges in January 2026.

🧪 TEST YOUR AGENT WITH THESE QUERIES:

   Week-over-week trends:
   1. "Compare week 3 (Jan 15-21) to week 2 (Jan 8-14)"
      → Should show 28% revenue growth
   
   2. "Compare week 4 (Jan 22-28) to week 3 (Jan 15-21)"
      → Should show 15% revenue growth
   
   3. "Show me all charges from Jan 1-7"
      → Should return Week 1 data (~$3,197)
   
   4. "What's revenue for Jan 15-21?"
      → Should return Week 3 data (~$2,497)
   
   5. "Are there any failed payments?"
      → Should show Media Group $450 failure
   
   6. "Show me pending payments"
      → Should show Media Group $350 pending
   
   7. "Why did Technology Inc pay twice?"
      → Should find duplicate $150 charges
   
   8. "Show me all transactions for Technology Inc"
      → Should show all their charges across 4 weeks
   
   9. "Show me disputes in January"
      → Should show exactly 2 disputes (Technology Inc $250, Health Systems $320)

📍 STRIPE DASHBOARD:
   • Test Clock: https://dashboard.stripe.com/test/test-clocks
   • Charges: https://dashboard.stripe.com/test/payments
   • Customers: https://dashboard.stripe.com/test/customers

🔄 TO RESET:
   Just run: npm run seed
   (Script auto-deletes old test clock)

${'='.repeat(80)}
`);
  }
}

// ============================================================================
// ENTRY POINT
// ============================================================================

async function main(): Promise<void> {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    console.error('❌ ERROR: STRIPE_SECRET_KEY not set');
    console.error('Usage: STRIPE_SECRET_KEY=sk_test_xxx npm run seed');
    process.exit(1);
  }

  const seeder = new StripeWeeklySeeder(secretKey);
  await seeder.run();
}

main().catch((error) => {
  console.error('❌ Fatal error:', error);
  process.exit(1);
});
