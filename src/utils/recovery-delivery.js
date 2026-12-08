import { log } from './logger.js';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import { RecoveryJob } from '../models/recovery-job.model.js';
import { User } from '../models/user.model.js';
import { hashSecret } from './auth-session.js';
import { config } from '../config.js';

export const MAX_ATTEMPTS = 5;
const LEASE_MS = 120000; // exceeds transport timeouts; crashed claims are reclaimable
const terminalStates = ['sent', 'dropped', 'failed'];
function encrypt(message, key) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}
function decrypt(payload, key) {
    const value = Buffer.from(payload, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
    cipher.setAuthTag(value.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString('utf8'));
}
function createDurableMailAdapter({ key, transport, from }) {
    if (!/^[a-fA-F0-9]{64}$/.test(key || '')) throw new Error('AUTH_MAIL_ENCRYPTION_KEY must be 32 bytes of hex');
    if (!transport?.sendMail || !from || /[\r\n]/.test(from)) throw new Error('SMTP transport and sender are required');
    const encryptionKey = Buffer.from(key, 'hex');
    async function finish(job, state) {
        await RecoveryJob.updateOne({ _id: job._id, lease: job.lease, state: 'processing' }, {
            $set: { state }, $unset: { payload: 1, lease: 1 }
        });
    }
    return {
        async sendPasswordReset(message) {
            // Both known and synthetic requests take this same durable acceptance path.
            await RecoveryJob.create({ payload: encrypt(message, encryptionKey), expiresAt: new Date(Date.now() + 30 * 60 * 1000) });
        },
        async processNext(now = new Date()) {
            // Terminal failures must not retain recoverable credentials, even after a crash.
            await RecoveryJob.updateMany({ state: { $nin: terminalStates }, $or: [
                { expiresAt: { $lte: now } }, { attempts: { $gte: MAX_ATTEMPTS }, availableAt: { $lte: now } }
            ] }, { $set: { state: 'failed' }, $unset: { payload: 1, lease: 1 } });
            const job = await RecoveryJob.findOneAndUpdate({ state: { $in: ['pending', 'processing'] },
                attempts: { $lt: MAX_ATTEMPTS }, availableAt: { $lte: now }, expiresAt: { $gt: now }
            }, { $set: { state: 'processing', lease: randomUUID(), availableAt: new Date(now.getTime() + LEASE_MS) },
                $inc: { attempts: 1 } }, { new: true, sort: { availableAt: 1 } }).select('+payload');
            if (!job) return false;
            try {
                const message = decrypt(job.payload, encryptionKey);
                if (message.deliver !== true) { await finish(job, 'dropped'); return true; }
                const token = new URLSearchParams(new URL(message.url).hash.slice(1)).get('token');
                // Suppress replaced, consumed, expired and password-change-invalidated links.
                if (!token || !await User.exists({ email: message.to, resetTokenHash: hashSecret(token), resetTokenExpiresAt: { $gt: new Date() } })) {
                    await finish(job, 'dropped'); return true;
                }
                const result = await transport.sendMail({ from, to: message.to,
                    messageId: `<recovery-${job._id}@manly.invalid>`,
                    subject: 'Reset your Manly Motorrad password',
                    text: `Reset your password using this single-use link (expires in 30 minutes):\n${message.url}\nIf you did not request this, ignore this email.` });
                if (result?.rejected?.length) throw new Error('SMTP recipient rejected');
                await finish(job, 'sent');
            } catch {
                // Never store or log provider errors: they may contain recipients or reset URLs.
                if (job.attempts >= MAX_ATTEMPTS) await finish(job, 'failed');
                else await RecoveryJob.updateOne({ _id: job._id, lease: job.lease, state: 'processing' }, {
                    $set: { state: 'pending', availableAt: new Date(now.getTime() + Math.min(60000, 1000 * 2 ** (job.attempts - 1))) },
                    $unset: { lease: 1 }
                });
            }
            return true;
        }
    };
}
export function createEnvironmentMailAdapter(settings = config()) {
    const { smtp, encryptionKey } = settings.mail;
    const port = Number(smtp.port || 587);
    if (!smtp.host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Valid SMTP_HOST and SMTP_PORT are required');
    if (smtp.secure && !['true', 'false'].includes(smtp.secure)) throw new Error('SMTP_SECURE must be true or false');
    if (!!smtp.user !== !!smtp.password) throw new Error('Both SMTP_USER and SMTP_PASSWORD are required for authentication');
    const secure = smtp.secure ? smtp.secure === 'true' : port === 465;
    const transport = nodemailer.createTransport({ host: smtp.host, port, secure,
        requireTLS: settings.production && !secure,
        auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
        connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
        logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true });
    return createDurableMailAdapter({ key: encryptionKey, from: smtp.from, transport });
}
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
