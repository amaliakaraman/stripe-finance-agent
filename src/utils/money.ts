/**
 * Money utilities for Stripe Finance Agent
 * All Stripe amounts are in cents, helpers convert for display
 */

/**
 * Format cents as a currency string (e.g., "$1,234.56")
 */
export function formatCurrency(cents: number, currency: string = 'USD'): string {
  const dollars = cents / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency,
  }).format(dollars);
}

