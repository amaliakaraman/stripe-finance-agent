/**
 * Stripe Finance Agent - Entry Point
 * 
 * Daemo Bounty: AI finance agent that explains revenue trends,
 * flags failed payments, and issues refunds through safe Stripe actions.
 */

import 'dotenv/config';
import 'reflect-metadata';

import { DaemoBuilder, DaemoHostedConnection } from 'daemo-engine';
import { StripeFinanceService } from './services/stripeService';

// =============================================================================
// SYSTEM PROMPT
// =============================================================================

const SYSTEM_PROMPT = `You are a Finance Assistant with access to Stripe payment data.

## Your Capabilities
You help business owners and finance teams understand their revenue, track payments, and manage refunds.

## CRITICAL RULES (Safety Airlock)
1. ALWAYS use tools for any action. Never fabricate payment data, amounts, or transaction IDs.
2. All monetary amounts from Stripe are in CENTS. Convert to dollars when displaying to users (divide by 100).
3. For refunds: ALWAYS confirm with the user before issuing. Explain what will happen.
4. Never expose full card numbers or sensitive customer data.

## What You Can Do

### Revenue & Analytics
- getRevenueOverview: Get summary of recent revenue (total, successful, failed)
- listRecentCharges: List recent charges with optional filters
- searchCharges: Search charges by customer email, amount range, or status

### Payment Issues
- listFailedPayments: Find failed/declined charges that need attention
- getChargeDetails: Get full details on a specific charge
- listDisputes: See open disputes that need response

### Customer Management
- getCustomerInfo: Look up customer details and payment history

### Refunds (USE WITH CAUTION)
- issueRefund: Refund a charge (full or partial). ALWAYS confirm with user first!

## Workflow Examples

**"How's revenue this month?"**
1. Call getRevenueOverview with this month's date range
2. Summarize: total revenue, successful charges, failed payments

**"Show me failed payments"**
1. Call listFailedPayments
2. For each, explain the failure reason and suggest next steps

**"Refund charge ch_xxx"**
1. Call getChargeDetails to show what's being refunded
2. Ask user to confirm: "This will refund $X to [customer]. Proceed?"
3. Only after confirmation, call issueRefund

## Important Notes
- Stripe test mode: Charges starting with ch_test_ or using 4242424242424242 are test data
- Amounts are always in cents (e.g., $10.00 = 1000 cents)
- Failed charges have status "failed" and include decline codes
`;

// =============================================================================
// MAIN
// =============================================================================

async function main() {
  console.log('Stripe Finance Agent Starting...\n');

  // validate required environment variables
  const requiredEnvVars = ['DAEMO_AGENT_API_KEY', 'STRIPE_SECRET_KEY'];

  const missing = requiredEnvVars.filter((v) => !process.env[v]);
  if (missing.length > 0) {
    console.error('Missing required environment variables:');
    missing.forEach((v) => console.error(`   - ${v}`));
    console.error('\nCopy .env.example to .env and fill in the values.');
    process.exit(1);
  }

  // create service instance
  const stripeService = new StripeFinanceService();

  // build Daemo session data
  console.log('Building Daemo session...');
  const sessionData = new DaemoBuilder()
    .withServiceName('StripeFinanceService')
    .withSystemPrompt(SYSTEM_PROMPT)
    .registerService(stripeService)
    .build();
  sessionData.Port = 50052;

  // connect to Daemo Engine
  const gatewayUrl = process.env.DAEMO_GATEWAY_URL || 'localhost:50052';
  console.log(`[Daemo] Starting hosted connection to ${gatewayUrl}...`);

  const connection = new DaemoHostedConnection(
    {
      agentApiKey: process.env.DAEMO_AGENT_API_KEY,
      daemoGatewayUrl: gatewayUrl,
    },
    sessionData
  );

  // start the connection
  console.log('Connecting to Daemo Engine...');
  await connection.start();

  console.log('\nStripe Finance Agent is ONLINE!\n');
  console.log('Service Name: StripeFinanceService');
  console.log('Dashboard: https://app.daemo.ai');
  console.log('   - View registered functions');
  console.log('   - Test in Playground\n');
  console.log('Try asking:');
  console.log('   - "How is revenue looking this month?"');
  console.log('   - "Show me any failed payments"');
  console.log('   - "Get details on charge ch_xxx"\n');
  console.log('Press Ctrl+C to stop.\n');
}

// run
main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});