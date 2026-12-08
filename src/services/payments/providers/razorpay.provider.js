import { config } from '../../../config.js';
import { matchesSignature, paymentUnavailable } from '../razorpay-checkout.js';

// Disposable test suites inject an in-memory provider client so they never
// contact Razorpay. Production refuses the override.
let testClient = null;
export function setRazorpayClientForTests(client) {
    if (config().production) throw new Error('Razorpay test client is unavailable in production');
    testClient = client;
}

// The provider calls the shop makes, on one Razorpay client. The key secret
// stays inside: callers verify signatures through the gateway.
function gatewayFor(client, keyId, keySecret) {
    return Object.freeze({
        keyId,
        listOrders: query => client.orders.all(query),
        createOrder: params => client.orders.create(params),
        fetchOrder: orderId => client.orders.fetch(orderId),
        fetchOrderPayments: orderId => client.orders.fetchPayments(orderId),
        fetchPayment: paymentId => client.payments.fetch(paymentId),
        verifySignature: (message, signature) => matchesSignature(message, signature, keySecret)
    });
}

// Test-mode keys only (rzp_test_); anything else answers 503.
async function connect() {
    const { keyId, keySecret } = config().razorpay;
    if (!/^rzp_test_[a-zA-Z0-9_-]+$/.test(keyId ?? '') || !keySecret?.trim()) throw paymentUnavailable();
    if (testClient && !config().production) return gatewayFor(testClient, keyId, keySecret);
    try {
        const { default: Razorpay } = await import('razorpay');
        return gatewayFor(new Razorpay({ key_id: keyId, key_secret: keySecret }), keyId, keySecret);
    } catch {
        throw paymentUnavailable();
    }
}

export const razorpayProvider = Object.freeze({ name: 'razorpay', connect });
