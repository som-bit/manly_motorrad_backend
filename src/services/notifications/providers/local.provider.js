// Explicitly local/test only. No HTTP mailbox, console tokens, or real delivery.
export function createLocalMailAdapter() {
    const messages = [];
    return {
        localOnly: true,
        messages,
        async sendPasswordReset(message) {
            if (messages.length >= 100) messages.shift();
            messages.push({ ...message });
        }
    };
}
