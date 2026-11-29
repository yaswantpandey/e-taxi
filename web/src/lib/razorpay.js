import { api } from './api';

// Loads Razorpay Checkout on demand (only on payment screens) and resolves with the checkout
// response. The server then verifies the signature AND re-fetches the payment before crediting.
let loader;
function loadCheckout() {
  if (window.Razorpay) return Promise.resolve();
  loader ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.async = true;
    s.onload = resolve;
    s.onerror = () => { loader = null; reject(new Error('Could not load payment window')); };
    document.head.appendChild(s);
  });
  return loader;
}

export async function payWithRazorpay(order, { description, prefill } = {}) {
  await loadCheckout();
  const response = await new Promise((resolve, reject) => {
    const rz = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amountPaise,
      currency: 'INR',
      name: 'E-Taxi',
      description,
      prefill,
      method: { upi: true, card: false, netbanking: false, wallet: false },
      theme: { color: '#059669' },
      handler: resolve,
      modal: { ondismiss: () => reject(new Error('Payment cancelled')) },
    });
    rz.on('payment.failed', (r) => reject(new Error(r.error?.description || 'Payment failed')));
    rz.open();
  });
  return api('passenger', '/payments/razorpay/verify', { method: 'POST', body: response });
}

// One key per user action: retries of the same click reuse it, so the server never creates two orders.
export const newIdempotencyKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-key`);
