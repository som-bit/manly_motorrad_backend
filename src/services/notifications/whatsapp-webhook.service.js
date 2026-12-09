import { Notification } from '../../models/notification.model.js';
import { log } from '../../utils/logger.js';
import { optOutWhatsappNumber } from '../accounts/whatsapp-consent.service.js';
import { skipReasonFor } from './providers/whatsapp-errors.js';

// Applies a verified WhatsApp webhook payload: delivery statuses for messages
// we sent, and STOP replies. Both are safe to repeat and to receive out of
// order: every write is conditional and only moves forward.
const limit = 200;
const list = value => (Array.isArray(value) ? value.slice(0, limit) : []);
const sent = { channel: 'whatsapp' };
const settled = ['delivered', 'read'];

async function applyStatus({ id, status, errors }) {
    if (typeof id !== 'string' || !id || id.length > 200) return false;
    const match = { ...sent, providerMessageId: id };
    let result;
    if (status === 'delivered') {
        result = await Notification.updateOne({ ...match, deliveryState: { $nin: settled } }, { $set: { deliveryState: 'delivered' } });
    } else if (status === 'read') {
        result = await Notification.updateOne({ ...match, deliveryState: { $ne: 'read' } }, { $set: { deliveryState: 'read' } });
    } else if (status === 'failed') {
        const code = Number(list(errors)[0]?.code);
        const deliveryErrorCode = Number.isInteger(code) ? code : undefined;
        const reason = skipReasonFor(code);
        // A permanent failure Meta reports late (a number not on WhatsApp) ends the message as skipped.
        result = reason
            ? await Notification.updateOne({ ...match, state: 'sent', deliveryState: { $nin: settled } },
                { $set: { state: 'skipped', skipReason: reason, deliveryState: 'failed', deliveryErrorCode } })
            : await Notification.updateOne({ ...match, deliveryState: { $nin: [...settled, 'failed'] } },
                { $set: { deliveryState: 'failed', deliveryErrorCode } });
    }
    return Boolean(result?.modifiedCount);
}

const isStop = message => message?.type === 'text' && typeof message.text?.body === 'string' &&
    /^\s*stop\s*[.!]?\s*$/i.test(message.text.body) && typeof message.from === 'string';

// Returns counts only: payloads carry phone numbers and message text.
export async function applyWhatsappWebhook(payload) {
    let statuses = 0, optOuts = 0;
    for (const entry of list(payload?.entry)) {
        for (const { value } of list(entry?.changes)) {
            for (const status of list(value?.statuses)) if (await applyStatus(status ?? {})) statuses++;
            for (const message of list(value?.messages)) if (isStop(message)) optOuts += await optOutWhatsappNumber(message.from);
        }
    }
    log('info', 'whatsapp.webhook_applied', { statuses, optOuts });
    return { statuses, optOuts };
}
