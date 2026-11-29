import { api } from './api';

// Razorpay Checkout needs the native module `react-native-razorpay`, which is available in a
// development/production build (expo prebuild / EAS) but not in Expo Go. The server verifies the
// signature and re-fetches the payment, so the client result is never trusted on its own.
let RazorpayCheckout = null;
try {
  // eslint-disable-next-line global-require
  RazorpayCheckout = require('react-native-razorpay').default;
} catch {
  RazorpayCheckout = null;
}

export const upiAvailable = () => Boolean(RazorpayCheckout);

export async function payWithRazorpay(order, { description, email } = {}) {
  if (!RazorpayCheckout) {
    throw new Error('UPI checkout needs the E-Taxi app build (not Expo Go). Use wallet or cash, or pay from the website.');
  }
  const res = await RazorpayCheckout.open({
    key: order.keyId,
    order_id: order.orderId,
    amount: order.amountPaise,
    currency: 'INR',
    name: 'E-Taxi',
    description,
    prefill: email ? { email } : undefined,
    method: { upi: true, card: false, netbanking: false, wallet: false },
    theme: { color: '#059669' },
  });
  return api('/payments/razorpay/verify', {
    method: 'POST',
    body: { razorpay_order_id: res.razorpay_order_id, razorpay_payment_id: res.razorpay_payment_id, razorpay_signature: res.razorpay_signature },
  });
}
