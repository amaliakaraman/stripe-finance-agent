/**
 * Cleanup Script: Cancel Ghost Payment Intents
 * 
 * Finds and cancels orphaned payment intents that have no customer attached.
 * These are typically left over from failed/crashed seeding scripts or
 * incomplete checkout sessions that never completed.
 * 
 * SAFETY: Only runs in test mode (sk_test_*)
 * 
 * Usage:
 *   STRIPE_SECRET_KEY=sk_test_xxx npm run cleanup-ghosts
 * 
 * Or add to package.json:
 *   "cleanup-ghosts": "ts-node scripts/cleanup_ghost_intents.ts"
 */

import Stripe from 'stripe';

// ============================================================================
// CONFIGURATION
// ============================================================================

function validateTestMode(secretKey: string): void {
  if (!secretKey) throw new Error('STRIPE_SECRET_KEY not set');
  if (!secretKey.startsWith('sk_test_')) {
    throw new Error('SAFETY: Must use test key (sk_test_*)');
  }
}

function log(message: string): void {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

// ============================================================================
// MAIN
// ============================================================================

async function main(): Promise<void> {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    console.error('❌ ERROR: STRIPE_SECRET_KEY not set');
    console.error('Usage: STRIPE_SECRET_KEY=sk_test_xxx ts-node scripts/cleanup_ghost_intents.ts');
    process.exit(1);
  }

  validateTestMode(secretKey);
  const stripe = new Stripe(secretKey);

  log('🔍 Searching for ghost payment intents...');

  const allIntents: Stripe.PaymentIntent[] = [];
  let hasMore = true;
  let startingAfter: string | undefined;

  while (hasMore) {
    const response = await stripe.paymentIntents.list({
      limit: 100,
      expand: ['data.customer'],
      starting_after: startingAfter,
    });

    allIntents.push(...response.data);
    hasMore = response.has_more;
    if (response.data.length > 0) {
      startingAfter = response.data[response.data.length - 1].id;
    }
  }

  log(`Found ${allIntents.length} total payment intent(s)`);

  const incompleteIntents = allIntents.filter(
    (pi) => pi.status === 'requires_payment_method' || 
            pi.status === 'requires_confirmation' || 
            pi.status === 'requires_action' ||
            pi.status === 'processing'
  );

  log(`Found ${incompleteIntents.length} incomplete payment intent(s)`);

  const ghostIntents = incompleteIntents.filter((pi) => {
    return !pi.customer;
  });

  if (ghostIntents.length === 0) {
    log('✓ No ghost payment intents found. Everything is clean!');
    return;
  }

  log(`\n👻 Found ${ghostIntents.length} ghost payment intent(s):`);
  ghostIntents.forEach((pi) => {
    log(`  - ${pi.id} (status: ${pi.status}, amount: $${(pi.amount / 100).toFixed(2)})`);
  });

  log(`\n🗑️  Canceling ghost payment intents...`);

  let canceledCount = 0;
  let failedCount = 0;

  for (const pi of ghostIntents) {
    try {
      await stripe.paymentIntents.cancel(pi.id);
      log(`  ✓ Canceled ${pi.id}`);
      canceledCount++;
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log(`  ⚠️  Failed to cancel ${pi.id}: ${errorMsg}`);
      failedCount++;
    }
  }

  log(`\n✅ Cleanup complete!`);
  log(`   Canceled: ${canceledCount}`);
  if (failedCount > 0) {
    log(`   Failed: ${failedCount}`);
  }
}

main().catch((error) => {
  console.error('❌ Fatal error:', error);
  process.exit(1);
});
