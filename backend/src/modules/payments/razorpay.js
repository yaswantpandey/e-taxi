'use strict';
const { hmac, safeEqual } = require('../../lib/crypto');
const { AppError } = require('../../lib/response');

// Minimal Razorpay REST client (no SDK): orders, payment fetch/capture, refunds, and both
// signature checks. Base URL is fixed; only server-held keys are used; nothing comes from clients.
function createRazorpay({ keyId, keySecret, webhookSecret, fetchImpl = globalThis.fetch, baseUrl = 'https://api.razorpay.com', timeoutMs = 8000 }) {
  const enabled = Boolean(keyId && keySecret);
  const authHeader = enabled ? `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}` : null;
  const unavailable = () => new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payments are temporarily unavailable');

  async function call(method, path, body) {
    if (!enabled) throw unavailable();
    let res;
    try {
      res = await fetchImpl(new URL(path, baseUrl), {
        method,
        headers: { Authorization: authHeader, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw unavailable();
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Payment provider rejected the request');
    return data;
  }

  return {
    enabled,
    keyId,
    createOrder: ({ amountPaise, receipt, notes }) =>
      call('POST', '/v1/orders', { amount: amountPaise, currency: 'INR', receipt: String(receipt).slice(0, 40), notes, payment_capture: 1 }),
    fetchPayment: (paymentId) => call('GET', `/v1/payments/${encodeURIComponent(paymentId)}`),
    capturePayment: (paymentId, amountPaise) => call('POST', `/v1/payments/${encodeURIComponent(paymentId)}/capture`, { amount: amountPaise, currency: 'INR' }),
    refund: (paymentId, amountPaise, notes) => call('POST', `/v1/payments/${encodeURIComponent(paymentId)}/refund`, { amount: amountPaise, notes }),

    // Checkout callback: HMAC_SHA256(order_id + "|" + payment_id, key_secret)
    verifyPaymentSignature: (orderId, paymentId, signature) =>
      enabled && safeEqual(hmac(keySecret, `${orderId}|${paymentId}`), String(signature || '')),
    // Webhook: HMAC_SHA256(raw request body, webhook_secret). Must use the exact raw bytes.
    verifyWebhookSignature: (rawBody, signature) =>
      Boolean(webhookSecret) && Buffer.isBuffer(rawBody) && safeEqual(hmac(webhookSecret, rawBody), String(signature || '')),
  };
}

module.exports = { createRazorpay };
