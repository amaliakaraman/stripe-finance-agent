# Stripe Finance Agent

AI-powered finance assistant that connects to your Stripe account to explain revenue trends, flag failed payments, and process refunds through natural conversation.

## Quick Start

```bash
npm install
cp .env.example .env
# Edit .env with your DAEMO_AGENT_API_KEY and STRIPE_SECRET_KEY
npm run dev
```

Test in [Daemo Playground](https://app.daemo.ai).

## Setup

1. **Get your keys:**
   - Daemo: Create agent at [app.daemo.ai](https://app.daemo.ai)
   - Stripe: Get test key from [dashboard.stripe.com/apikeys](https://dashboard.stripe.com/apikeys) (must start with `sk_test_`)

2. **Configure `.env`:**
   ```env
   DAEMO_AGENT_API_KEY=your-daemo-key
   STRIPE_SECRET_KEY=sk_test_your-stripe-key
   DAEMO_GATEWAY_URL=https://engine.daemo.ai:50052  # optional
   ```

3. **Run:**
   ```bash
   npm run dev
   ```

## Seeding Test Data

```bash
npm run seed
```

Creates 4 weeks of January 2026 data:
- 3 customers with subscriptions
- ~$10,500 total revenue across 4 weeks
- Special cases: duplicate charge, pending payment, failed payment, 2 dispute-ready charges

**Runtime:** 2-3 minutes

### Create Disputes (Manual)

After seeding, create 2 disputes:
1. Go to [Payments](https://dashboard.stripe.com/test/payments)
2. Filter by metadata: `should_have_dispute = true`
3. For each charge: Click → **⋯ More** → **Simulate** → **Dispute charge** → "Fraudulent"

### Test Queries

```
"What was the total revenue for January 2026?"
"Compare week 3 to week 2"
"Show me all transactions for Technology Inc"
"Show me any failed payments"
"Why did Technology Inc pay twice?"
```

## Functions

| Function | Description |
|----------|-------------|
| `getRevenueOverview` | Revenue summary for a date range |
| `explainRevenueTrends` | Compare two periods with trend insights |
| `listRecentCharges` | List charges with filters (status, customer, date) |
| `searchCharges` | Search by amount, status, customer ID, date |
| `listPendingPayments` | List incomplete payment intents |
| `listFailedPayments` | Find failed charges with decline reasons |
| `getChargeDetails` | Full details on a specific charge |
| `listDisputes` | Open disputes needing response |
| `listCustomerInvoices` | List invoices for a customer |
| `getInvoiceDetails` | Get detailed invoice with line items |
| `getCustomerInfo` | Customer details + recent charges |
| `issueRefund` | Process refunds (with confirmation) |

**Features:**
- Customer name lookup ("Show me all transactions for Technology Inc")
- Date range filtering with `simulated_date` metadata
- Smart filtering (only shows seeded test data)
- Natural, business-friendly responses

## Safety

- Test mode only (validates `sk_test_*` keys)
- Refund confirmation required
- Structured error handling
- No sensitive data exposure

## Scripts

- `npm run dev` - Start agent
- `npm run seed` - Seed test data
- `npm run cleanup-ghosts` - Clean orphaned payment intents
- `npm run build` - Build TypeScript
- `npm run typecheck` - Type check

## Troubleshooting

**"STRIPE_SECRET_KEY not configured"** - Check `.env` file exists and key starts with `sk_test_`

**"No revenue showing"** - Verify test clock exists in Stripe Dashboard → Test Clocks

**"Agent showing old data"** - Re-run `npm run seed` to create fresh data

**"Disputes not showing"** - Create disputes manually (see "Create Disputes" above)

## Technical

- **Stripe**: `stripe@14.25.0` (API version `2023-10-16`)
- **Node.js**: >=18.0.0
- **TypeScript**: ^5.3.0

Uses Daemo Engine for AI conversation, full TypeScript with Zod validation, and `simulated_date` metadata for accurate date filtering.

## Project Structure

```
src/
├── index.ts              # Entry point + system prompt
├── services/
│   └── stripeService.ts  # 12 Daemo functions
├── types/
│   └── dto.ts            # Response types
└── utils/
    └── money.ts          # Currency helpers
scripts/
├── seed_stripe_test_data.ts
└── cleanup_ghost_intents.ts
```

---

Built for [Daemo](https://daemo.ai).
