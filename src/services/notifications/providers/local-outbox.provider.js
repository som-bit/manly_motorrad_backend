import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { renderEmail } from '../templates.js';

// Development email channel: each message becomes an .html file in the outbox
// directory (tmp/outbox by default, gitignored). Nothing leaves the machine.
export function createLocalOutboxChannel({ directory = resolve('tmp', 'outbox') } = {}) {
    return {
        name: 'local',
        async send({ to, template, data, name }) {
            const { subject, html } = renderEmail(template, data, { name });
            const id = randomUUID();
            await mkdir(directory, { recursive: true });
            const header = `<!-- to: ${to.replace(/--/g, '')} | subject: ${subject.replace(/--/g, '')} -->\n`;
            await writeFile(join(directory, `${Date.now()}-${template}-${id}.html`), header + html, 'utf8');
            return { providerMessageId: `local-${id}` };
        }
    };
}
