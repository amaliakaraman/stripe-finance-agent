# Stripe Finance Agent

AI-powered finance assistant that connects to your Stripe account to explain revenue, flag failed payments, and process refunds safely.

## What it does

Allows you to access Stripe data conversationally:

- "How's revenue looking this month?"
- "Show me any failed payments from the last week"
- "What happened with charge ch_xxx?"
- "Refund that last charge"

The AI handles the conversation, but actual Stripe operations happen through type-safe functions with proper error handling.

## Setup

### 1. Get your keys

- **Daemo**: Create an agent at [app.daemo.ai](https://app.daemo.ai) and copy your API key
- **Stripe**: Get your test mode secret key from [dashboard.stripe.com/apikeys](https://dashboard.stripe.com/apikeys) (starts with `sk_test_`)

### 2. Configure

Create a `.env` file:

```env
DAEMO_AGENT_API_KEY=your-daemo-key
STRIPE_SECRET_KEY=sk_test_your-stripe-test-key
```

### 3. Run

```bash
npm install
npm run dev
```

You should see your 8 functions register, then "Stripe Finance Agent is ONLINE!". Test on Daemo Playground.

## The 8 functions

| Function | What it does |
|----------|--------------|
| `getRevenueOverview` | Revenue summary for a date range |
| `listRecentCharges` | List recent charges with filters |
| `searchCharges` | Search by customer, amount, status |
| `listFailedPayments` | Find failed charges with decline reasons |
| `getChargeDetails` | Full details on a specific charge |
| `listDisputes` | Open disputes needing response |
| `getCustomerInfo` | Customer details + recent charges |
| `issueRefund` | Process refunds (with safety checks) |

## Technical details

### Stripe Integration
- **Package Version**: `stripe@14.25.0`
- **API Version**: `2023-10-16`
- **Mode**: Test mode (uses `sk_test_*` keys)

This project uses the Stripe Node.js library v14, which pins to Stripe API version `2023-10-16`, ensuring type safety and API compatibility.

### Requirements
- **Node.js**: >=18.0.0
- **TypeScript**: ^5.3.0
- **Dependencies**: Daemo Engine, Stripe, Zod for validation

## Project structure

```
src/
├── index.ts                  # Entry point + system prompt
├── services/
│   └── stripeService.ts      # The 8 Daemo functions
├── types/
│   └── dto.ts                # Response types
└── utils/
    └── money.ts              # Cents ↔ dollars helpers
```

## Troubleshooting

**"STRIPE_SECRET_KEY not configured"** — Make sure your `.env` file exists and has the key

**"Invalid API Key"** — Double-check your Stripe key, test keys start with `sk_test_`


---

Built for Daemo.

