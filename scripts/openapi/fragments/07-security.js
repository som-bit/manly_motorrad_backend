// Rate limits added in the security pass. patch(spec) is idempotent.
const paymentCallbacks = [
    '/api/users/me/orders/{orderId}/verify',
    '/api/users/me/orders/{orderId}/resume',
    '/api/users/me/orders/{orderId}/cancel',
    '/api/users/me/custom-orders/{customOrderId}/payments/{stage}/resume',
    '/api/users/me/custom-orders/{customOrderId}/payments/{stage}/verify'
];

export default {
    patch(spec) {
        const template = spec.paths['/api/users/me/checkout/payment'].post.responses['429'];
        for (const path of paymentCallbacks) {
            spec.paths[path].post.responses['429'] = {
                ...template,
                description: 'Too many payment requests from this client (30 a minute, shared across the group). Retry-After gives the wait in seconds.',
                content: { 'application/json': { ...template.content['application/json'], example: { success: false, message: 'Too many requests', errors: [] } } }
            };
        }
    }
};
