import { errorKind, log } from '../../utils/logger.js';
import { processNextNotification } from './notification-delivery.service.js';
import { sendQuoteReminders } from './quote-reminder.service.js';

const batchSize = 20;
const sweepMs = 15 * 60_000;

// Delivers due notifications every two seconds, up to a batch per tick, and
// queues quote expiry reminders every 15 minutes. Returns an async stop function.
export function startNotificationWorker(processNext = processNextNotification, sweep = sendQuoteReminders) {
    let stopped = false, running, sweeping;
    async function drain() {
        for (let handled = 0; handled < batchSize && !stopped; handled++) {
            if (!await processNext()) return;
        }
    }
    const tick = () => {
        if (stopped || running) return;
        running = drain().catch(error => {
            log('error', 'notification.queue_unavailable', { kind: errorKind(error) });
        }).finally(() => { running = undefined; });
    };
    const reminders = () => {
        if (stopped || sweeping) return;
        sweeping = sweep().catch(error => {
            log('error', 'notification.reminders_unavailable', { kind: errorKind(error) });
        }).finally(() => { sweeping = undefined; });
    };
    const timer = setInterval(tick, 2000);
    const sweepTimer = setInterval(reminders, sweepMs);
    timer.unref();
    sweepTimer.unref();
    tick();
    reminders();
    return async () => { stopped = true; clearInterval(timer); clearInterval(sweepTimer); await running; await sweeping; };
}
