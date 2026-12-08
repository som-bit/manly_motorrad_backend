import { log } from '../../utils/logger.js';

// Delivers queued recovery mail once a second through a durable mailer
// (one with processNext). Returns an async stop function.
export function startRecoveryWorker(adapter) {
    let stopped = false, running;
    const tick = () => {
        if (stopped || running) return;
        running = adapter.processNext().catch(() => {
            log('error', 'auth.recovery_queue_unavailable');
        }).finally(() => { running = undefined; });
    };
    const timer = setInterval(tick, 1000);
    timer.unref();
    tick();
    return async () => { stopped = true; clearInterval(timer); await running; };
}
