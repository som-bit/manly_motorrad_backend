import { performance } from 'node:perf_hooks';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { optInFlag } from '../../utils/customer-validation.js';
import { body, invalid, requireBodyless } from '../../utils/request-validation.js';
import {
    cancelCheckoutOrder, customerCheckoutOrder, resumeCheckoutOrder, startCheckout, verifyCheckoutOrder
} from '../../services/checkout/checkout.service.js';
import { customerOrderFields, summarizeCustomerOrder, summarizeOrder } from '../../utils/order-projections.js';
import { listOrdersForCustomer } from '../../services/orders/order.service.js';
import { razorpayOrderIdPattern, razorpayPaymentIdPattern } from '../../services/payments/razorpay-checkout.js';
import { log } from '../../utils/logger.js';
import { buyNowInput, couponCodeInput } from './customer-collections.controller.js';

const objectId = /^[0-9a-f]{24}$/i;
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const respond = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));

function paymentInputs(req) {
    const { addressId, expectedTotalPaise, attemptKey, buyNow, couponCode, whatsappOptIn } =
        body(req, ['addressId', 'expectedTotalPaise', 'attemptKey', 'buyNow', 'couponCode', 'whatsappOptIn']);
    if (typeof addressId !== 'string' || !objectId.test(addressId)) invalid('addressId', 'Must be an address ID');
    if (!Number.isSafeInteger(expectedTotalPaise) || expectedTotalPaise < 0) {
        invalid('expectedTotalPaise', 'Must be a nonnegative safe integer');
    }
    if (typeof attemptKey !== 'string' || !uuidV4.test(attemptKey)) invalid('attemptKey', 'Must be a UUIDv4');
    return { addressId: addressId.toLowerCase(), expectedTotalPaise, attemptKey: attemptKey.toLowerCase(), buyNow: buyNowInput(buyNow),
        couponCode: couponCodeInput(couponCode), ...(whatsappOptIn !== undefined && { whatsappOptIn: optInFlag(whatsappOptIn) }) };
}

async function findOwnedOrder(req, projection) {
    if (!objectId.test(req.params.orderId)) invalid('orderId', 'Must be an order ID');
    return customerCheckoutOrder(req.user._id, req.params.orderId, projection);
}

export const startPayment = asyncHandler(async (req, res) => {
    const inputs = paymentInputs(req);
    log('debug', 'checkout.payment_started');
    const result = await startCheckout(req.user._id, inputs);
    return respond(res, { order: summarizeOrder(result.order), razorpay: result.razorpay }, result.created ? 201 : 200);
});

export const resumeOrder = asyncHandler(async (req, res) => {
    requireBodyless(req);
    const order = await findOwnedOrder(req);
    const result = await resumeCheckoutOrder(order);
    return respond(res, { order: summarizeOrder(result.order), razorpay: result.razorpay });
});

export const verifyOrder = asyncHandler(async (req, res) => {
    const started = performance.now();
    const { razorpayOrderId, razorpayPaymentId, razorpaySignature } =
        body(req, ['razorpayOrderId', 'razorpayPaymentId', 'razorpaySignature']);
    if (typeof razorpayOrderId !== 'string' || !razorpayOrderIdPattern.test(razorpayOrderId)) {
        invalid('razorpayOrderId', 'Must be a Razorpay order ID');
    }
    if (typeof razorpayPaymentId !== 'string' || !razorpayPaymentIdPattern.test(razorpayPaymentId)) {
        invalid('razorpayPaymentId', 'Must be a Razorpay payment ID');
    }
    if (typeof razorpaySignature !== 'string' || !/^[0-9a-f]{64}$/i.test(razorpaySignature)) {
        invalid('razorpaySignature', 'Must be a SHA-256 signature');
    }
    const order = await findOwnedOrder(req);
    if (order.payment?.razorpayOrderId !== razorpayOrderId) invalid('razorpayOrderId', 'Does not match the order');
    const saved = await verifyCheckoutOrder(order, razorpayPaymentId, razorpaySignature);
    log('debug', 'order.payment_verified', { status: saved.status, durationMs: Math.round(performance.now() - started) });
    return respond(res, { order: summarizeOrder(saved) });
});

export const cancelOrder = asyncHandler(async (req, res) => {
    requireBodyless(req);
    const order = await findOwnedOrder(req);
    const saved = await cancelCheckoutOrder(order);
    return respond(res, { order: summarizeOrder(saved) });
});

export const getOrder = asyncHandler(async (req, res) =>
    respond(res, { order: summarizeCustomerOrder(await findOwnedOrder(req, customerOrderFields)) }));

export const listOrders = asyncHandler(async (req, res) => {
    const { limit = '20' } = req.query;
    if (typeof limit !== 'string' || !/^[1-9][0-9]*$/.test(limit) || Number(limit) > 50) {
        invalid('limit', 'Must be a whole number from 1 to 50');
    }
    return respond(res, { orders: await listOrdersForCustomer(req.user._id, Number(limit)) });
});
