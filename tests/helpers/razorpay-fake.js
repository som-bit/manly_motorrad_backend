// In-memory stand-in for the Razorpay SDK surface the checkout uses.
export function fakeRazorpay() {
    const orders = new Map();
    const payments = new Map();
    let sequence = 0;
    return {
        orders: {
            async all({ receipt } = {}) {
                const items = [...orders.values()].filter(order => receipt === undefined || order.receipt === receipt);
                return { items, count: items.length };
            },
            async create({ amount, currency, receipt, notes }) {
                const order = { id: `order_fake${++sequence}`, amount, currency, receipt, notes, status: 'created' };
                orders.set(order.id, order);
                return order;
            },
            async fetch(id) { return orders.get(id); },
            async fetchPayments(orderId) {
                const items = [...payments.values()].filter(payment => payment.order_id === orderId);
                return { items, count: items.length };
            }
        },
        payments: { async fetch(id) { return payments.get(id); } },
        pay(orderId, status = 'captured', overrides = {}) {
            const order = orders.get(orderId);
            const payment = { id: `pay_fake${++sequence}`, order_id: orderId, amount: order.amount, currency: order.currency, status, ...overrides };
            payments.set(payment.id, payment);
            return payment;
        }
    };
}
