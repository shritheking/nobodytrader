import type { MembershipTier } from '../../types';

export type PaymentGateway = 'razorpay' | 'stripe';

export interface CheckoutSessionPreview {
  gateway: PaymentGateway;
  tier: MembershipTier;
  amountLabel: string;
  mode: 'SIMULATED_NO_CREDENTIALS';
  message: string;
  orderId: string;
}

const hasRazorpayKey = Boolean(import.meta.env.VITE_RAZORPAY_KEY_ID);
const hasStripeKey = Boolean(import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY);

export const paymentGatewayStatus = {
  razorpayConfigured: hasRazorpayKey,
  stripeConfigured: hasStripeKey,
};

/**
 * Prepares a Razorpay or Stripe checkout session.
 * Real payments are intentionally disabled until live API credentials are configured.
 */
export async function initiateCheckout(
  gateway: PaymentGateway,
  tier: MembershipTier,
  amountUSD: number,
  amountINR: number
): Promise<CheckoutSessionPreview> {
  const orderId = `${gateway === 'razorpay' ? 'order_rzp' : 'cs_stripe'}_demo_${Date.now().toString().slice(-6)}`;

  if (gateway === 'razorpay' && !hasRazorpayKey) {
    return {
      gateway,
      tier,
      amountLabel: `₹${amountINR.toLocaleString('en-IN')}/mo`,
      mode: 'SIMULATED_NO_CREDENTIALS',
      orderId,
      message:
        'Razorpay checkout architecture is ready. Add VITE_RAZORPAY_KEY_ID and backend order-signing endpoint to process real INR payments.',
    };
  }

  if (gateway === 'stripe' && !hasStripeKey) {
    return {
      gateway,
      tier,
      amountLabel: `$${amountUSD}/mo`,
      mode: 'SIMULATED_NO_CREDENTIALS',
      orderId,
      message:
        'Stripe checkout architecture is ready. Add VITE_STRIPE_PUBLISHABLE_KEY and backend webhook handler to process real USD payments.',
    };
  }

  return {
    gateway,
    tier,
    amountLabel: gateway === 'razorpay' ? `₹${amountINR}/mo` : `$${amountUSD}/mo`,
    mode: 'SIMULATED_NO_CREDENTIALS',
    orderId,
    message: 'Demo preview checkout initialized.',
  };
}
