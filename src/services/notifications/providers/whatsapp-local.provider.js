import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { renderWhatsapp } from '../whatsapp-templates.js';

// Development WhatsApp channel: each message becomes a .txt file in the outbox
// directory (tmp/outbox by default, gitignored). Nothing leaves the machine.
export function createWhatsappLocalChannel({ directory = resolve('tmp', 'outbox') } = {}) {
    return {
        name: 'local',
        async send({ to, template, data }) {
            const { text, buttonUrl } = renderWhatsapp(template, data);
            const id = randomUUID();
            await mkdir(directory, { recursive: true });
            await writeFile(join(directory, `${Date.now()}-wa-${template}-${id}.txt`), `to: ${to}\ntemplate: ${template}\n\n${text}\n\n[button] ${buttonUrl}\n`, 'utf8');
            return { providerMessageId: `local-wa-${id}` };
        }
    };
}
