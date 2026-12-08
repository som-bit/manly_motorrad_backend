import { ApiError } from '../../utils/api_error.js';
import { errorKind, log } from '../../utils/logger.js';
import { paymentUnavailable } from './razorpay-checkout.js';

// Expected failures (ApiError) pass through; anything else, from the provider
// or the database, is logged at warn as event with the error type, and answers
// 503 so the customer can retry.
export async function paymentOperation(work, event = 'payment.operation_unavailable') {
    try {
        return await work();
    } catch (error) {
        if (error instanceof ApiError) throw error;
        log('warn', event, { kind: errorKind(error) });
        throw paymentUnavailable();
    }
}
