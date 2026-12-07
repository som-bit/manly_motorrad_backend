// A minimal PDF 1.4 writer for invoices and packing slips: A4 pages, the
// standard Helvetica fonts (WinAnsi), text and lines. Deterministic output,
// no dependencies.
const pageWidth = 595.28;
const pageHeight = 841.89;

// WinAnsi covers Latin-1; anything else becomes '?'. The rupee sign has no
// WinAnsi glyph, so callers write "Rs." instead.
function encodeText(value) {
    let out = '';
    for (const char of String(value)) {
        const code = char.codePointAt(0);
        const byte = code >= 32 && code <= 126 ? char : code >= 160 && code <= 255 ? String.fromCharCode(code) : '?';
        out += byte === '(' || byte === ')' || byte === '\\' ? `\\${byte}` : byte;
    }
    return out;
}

// Approximate Helvetica advance widths (1/1000 em) for layout and truncation.
const narrow = new Set([...'iljtfrI.,;:!|\' ']);
const wide = new Set([...'mwMW@%']);
export function textWidth(text, size) {
    let units = 0;
    for (const char of String(text)) units += narrow.has(char) ? 280 : wide.has(char) ? 830 : /[A-Z0-9]/.test(char) ? 640 : 540;
    return units * size / 1000;
}

export class PdfDocument {
    constructor(title = 'Document') {
        this.title = title;
        this.pages = [];
        this.addPage();
    }

    addPage() {
        this.page = [];
        this.pages.push(this.page);
        return this;
    }

    // y is measured from the top of the page.
    text(x, y, value, { size = 10, bold = false, align = 'left', width = 0 } = {}) {
        let left = x;
        if (align === 'right') left = x + width - textWidth(value, size);
        if (align === 'center') left = x + (width - textWidth(value, size)) / 2;
        this.page.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${left.toFixed(2)} ${(pageHeight - y).toFixed(2)} Td (${encodeText(value)}) Tj ET`);
        return this;
    }

    line(x1, y1, x2, y2, width = 0.5) {
        this.page.push(`${width} w ${x1.toFixed(2)} ${(pageHeight - y1).toFixed(2)} m ${x2.toFixed(2)} ${(pageHeight - y2).toFixed(2)} l S`);
        return this;
    }

    // Wraps value to width, returning the lines.
    static wrap(value, width, size = 10) {
        const lines = [];
        for (const paragraph of String(value ?? '').split('\n')) {
            let current = '';
            for (const word of paragraph.split(/\s+/).filter(Boolean)) {
                const next = current ? `${current} ${word}` : word;
                if (textWidth(next, size) <= width || !current) current = next;
                else {
                    lines.push(current);
                    current = word;
                }
            }
            lines.push(current);
        }
        return lines;
    }

    toBuffer() {
        const objects = [];
        const add = body => objects.push(body) && objects.length;
        const catalog = add(null);
        const pagesRef = add(null);
        const regular = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
        const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
        const kids = this.pages.map(commands => {
            const stream = commands.join('\n');
            const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
            return add(`<< /Type /Page /Parent ${pagesRef} 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
                `/Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`);
        });
        objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesRef} 0 R >>`;
        objects[pagesRef - 1] = `<< /Type /Pages /Kids [${kids.map(id => `${id} 0 R`).join(' ')}] /Count ${kids.length} >>`;
        const info = add(`<< /Title (${encodeText(this.title)}) /Producer (Manly Motorrad API) >>`);

        let output = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
        const offsets = [];
        objects.forEach((body, index) => {
            offsets.push(Buffer.byteLength(output, 'latin1'));
            output += `${index + 1} 0 obj\n${body}\nendobj\n`;
        });
        const xref = Buffer.byteLength(output, 'latin1');
        output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
        for (const offset of offsets) output += `${String(offset).padStart(10, '0')} 00000 n \n`;
        output += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
        return Buffer.from(output, 'latin1');
    }
}

export const pdfPage = { width: pageWidth, height: pageHeight };
