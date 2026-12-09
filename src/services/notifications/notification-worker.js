import { errorKind, log } from '../../utils/logger.js';
import { processNextNotification } from './notification-delivery.service.js';

const batchSize = 20;

// Delivers due notifications every two seconds, up to a batch per tick.
// Returns an async stop function.
export function startNotificationWorker(processNext = processNextNotification) {
    let stopped = false, running;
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
    const timer = setInterval(tick, 2000);
    timer.unref();
    tick();
    return async () => { stopped = true; clearInterval(timer); await running; };
}
