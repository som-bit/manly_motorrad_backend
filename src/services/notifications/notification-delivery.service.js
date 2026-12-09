import { randomUUID } from 'node:crypto';
import { config } from '../../config.js';
import { notificationChannels } from '../../container.js';
import { Notification, notificationRetentionDays } from '../../models/notification.model.js';
import { User } from '../../models/user.model.js';
import { log } from '../../utils/logger.js';

export const MAX_ATTEMPTS = 6;
const LEASE_MS = 120000; // exceeds the provider timeout; a crashed claim is reclaimable
const RETRY_BASE_MS = 30000;
const RETRY_CAP_MS = 15 * 60000;
const live = ['pending', 'processing'];

export const retryDelayMs = attempts => Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** (attempts - 1));
const purgeAt = now => new Date(now.getTime() + notificationRetentionDays * 86_400_000);

async function finish(job, state, now, extra = {}) {
    const done = await Notification.updateOne({ _id: job._id, lease: job.lease, state: 'processing' }, {
        $set: { state, purgeAt: purgeAt(now), ...extra }, $unset: { lease: 1 }
    });
    if (done.modifiedCount) log('info', 'notification.finished', { notification: job.event, state });
}

// The address and greeting for a recipient reference, or null when there is
// none to send to. Addresses are read here and never stored on the outbox.
async function resolveRecipient({ recipient }) {
    if (recipient.kind === 'owner') {
        const to = config().notify.ownerEmail;
        return to ? { to } : null;
    }
    const user = await User.findById(recipient.user).select('email fullname').lean();
    if (!user?.email) return null;
    return { to: user.email, name: user.fullname?.trim().split(/\s+/)[0] };
}

async function deliver(job, now) {
    const channel = notificationChannels()[job.channel];
    if (!channel) return finish(job, 'skipped', now, { skipReason: 'channel_unavailable' });
    const target = await resolveRecipient(job);
    if (!target) return finish(job, 'skipped', now, { skipReason: 'no_recipient' });
    const result = await channel.send({
        to: target.to, name: target.name, template: job.template, data: job.data, idempotencyKey: String(job._id)
    });
    return finish(job, 'sent', now, { providerMessageId: result?.providerMessageId });
}

// Claims and delivers one due notification; false when none is due. Failures
// back off exponentially and end as failed after MAX_ATTEMPTS. Provider errors
// are never stored or logged: they can carry recipients.
export async function processNextNotification(now = new Date()) {
    await Notification.updateMany({ state: { $in: live }, attempts: { $gte: MAX_ATTEMPTS }, availableAt: { $lte: now } },
        { $set: { state: 'failed', purgeAt: purgeAt(now) }, $unset: { lease: 1 } });
    const job = await Notification.findOneAndUpdate(
        { state: { $in: live }, attempts: { $lt: MAX_ATTEMPTS }, availableAt: { $lte: now } },
        { $set: { state: 'processing', lease: randomUUID(), availableAt: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
        { new: true, sort: { availableAt: 1 } }
    ).lean();
    if (!job) return false;
    try {
        await deliver(job, now);
    } catch {
        if (job.attempts >= MAX_ATTEMPTS) {
            await finish(job, 'failed', now);
        } else {
            await Notification.updateOne({ _id: job._id, lease: job.lease, state: 'processing' }, {
                $set: { state: 'pending', availableAt: new Date(now.getTime() + retryDelayMs(job.attempts)) }, $unset: { lease: 1 }
            });
            log('warn', 'notification.retry_scheduled', { notification: job.event, attempts: job.attempts });
        }
    }
    return true;
}
