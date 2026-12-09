import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { pageLimit } from '../../utils/cursor-page.js';
import {
    customOrderForCustomer, listCustomOrdersForCustomer, paymentStages
} from '../../services/custom-orders/custom-order.service.js';
import { confirmCustomPayment, startCustomPayment } from '../../services/payments/custom-order-payment.js';
import { customerCustomOrder } from '../../utils/custom-order-projections.js';
import { log } from '../../utils/logger.js';
import { razorpayOrderIdPattern, razorpayPaymentIdPattern } from '../../services/payments/razorpay-checkout.js';
import { body, invalid, requireBodyless } from '../../utils/request-validation.js';

const respond = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));

async function ownedCustomOrder(req) {
    if (!/^[a-f0-9]{24}$/i.test(req.params.customOrderId)) invalid('customOrderId', 'Must be a custom order ID');
    return customOrderForCustomer(req.user._id, req.params.customOrderId);
}

function paymentStage(req) {
    if (!paymentStages.includes(req.params.stage)) invalid('stage', 'Must be advance or balance');
    return req.params.stage;
}

export const listCustomOrders = asyncHandler(async (req, res) => {
    for (const [key, value] of Object.entries(req.query)) {
        if (!['cursor', 'limit'].includes(key)) invalid(key, 'Unsupported parameter');
        if (typeof value !== 'string') invalid(key, 'Must occur once as a string');
    }
    const limit = pageLimit(req.query.limit, 50, 20);
    return respond(res, await listCustomOrdersForCustomer(req.user._id, { cursor: req.query.cursor, limit }));
});

export const getCustomOrder = asyncHandler(async (req, res) =>
    respond(res, { customOrder: customerCustomOrder(await ownedCustomOrder(req)) }));

// Starts or resumes paying a stage; razorpay is null when nothing is payable.
export const resumeCustomOrderPayment = asyncHandler(async (req, res) => {
    requireBodyless(req);
    const stage = paymentStage(req);
    const order = await ownedCustomOrder(req);
    const result = await startCustomPayment(order, stage);
    return respond(res, { customOrder: customerCustomOrder(result.order), razorpay: result.razorpay });
});

export const verifyCustomOrderPayment = asyncHandler(async (req, res) => {
    const stage = paymentStage(req);
    const { razorpayOrderId, razorpayPaymentId, razorpaySignature } =
        body(req, ['razorpayOrderId', 'razorpayPaymentId', 'razorpaySignature'], ['razorpayOrderId', 'razorpayPaymentId', 'razorpaySignature']);
    if (!razorpayOrderIdPattern.test(razorpayOrderId)) invalid('razorpayOrderId', 'Must be a Razorpay order ID');
    if (!razorpayPaymentIdPattern.test(razorpayPaymentId)) invalid('razorpayPaymentId', 'Must be a Razorpay payment ID');
    if (!/^[0-9a-f]{64}$/i.test(razorpaySignature)) invalid('razorpaySignature', 'Must be a SHA-256 signature');
    const order = await ownedCustomOrder(req);
    if (order.payments[stage].razorpayOrderId !== razorpayOrderId) invalid('razorpayOrderId', 'Does not match this payment');
    const saved = await confirmCustomPayment(order, stage, razorpayPaymentId, razorpaySignature);
    log('debug', 'custom_order.payment_verified', { stage, state: saved.payments[stage].state });
    return respond(res, { customOrder: customerCustomOrder(saved) });
});
