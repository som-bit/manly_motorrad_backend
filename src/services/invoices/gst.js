// GST state codes (first two digits of a GSTIN) by state or union territory.
export const gstStates = {
    '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
    '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
    '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
    '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
    '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
    '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands',
    '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh'
};

const normalize = value => value.toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
const aliases = {
    orissa: '21', pondicherry: '34', newdelhi: '07', nctofdelhi: '07', nationalcapitalterritoryofdelhi: '07', jandk: '01',
    andamanandnicobar: '35', damananddiu: '26', dadraandnagarhaveli: '26', uttaranchal: '05'
};
const byName = new Map([
    ...Object.entries(gstStates).map(([code, name]) => [normalize(name), code]),
    ...Object.entries(aliases)
]);

// The GST state code for a free-text state name, or null when unknown.
export function gstStateCode(name) {
    if (typeof name !== 'string') return null;
    return byName.get(normalize(name)) ?? null;
}

export const gstinPattern = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

// Splits a tax-inclusive amount at ratePercent into taxable value and tax.
// Intra-state supply splits the tax evenly into CGST and SGST; inter-state (or
// an unknown place of supply) is IGST.
export function taxBreakdown(inclusivePaise, ratePercent, intraState) {
    if (!ratePercent) return { taxablePaise: inclusivePaise, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
    const taxablePaise = Math.round(inclusivePaise * 100 / (100 + ratePercent));
    const tax = inclusivePaise - taxablePaise;
    if (!intraState) return { taxablePaise, cgstPaise: 0, sgstPaise: 0, igstPaise: tax };
    const cgstPaise = Math.floor(tax / 2);
    return { taxablePaise, cgstPaise, sgstPaise: tax - cgstPaise, igstPaise: 0 };
}

// Spreads amount across weights in proportion, largest remainders first, so
// the parts always sum to amount exactly.
export function allocate(amount, weights) {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (!amount || !total) return weights.map(() => 0);
    const exact = weights.map(weight => amount * weight / total);
    const parts = exact.map(Math.floor);
    let left = amount - parts.reduce((sum, part) => sum + part, 0);
    const order = exact.map((value, index) => [value - parts[index], index]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (const [, index] of order) {
        if (!left) break;
        parts[index]++;
        left--;
    }
    return parts;
}

// "1234567" paise -> "12,345.67" (Indian digit grouping).
export function formatRupees(paise) {
    const negative = paise < 0;
    const value = Math.abs(paise);
    const rupees = String(Math.floor(value / 100));
    const last3 = rupees.slice(-3);
    const rest = rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    return `${negative ? '-' : ''}${rest ? `${rest},${last3}` : last3}.${String(value % 100).padStart(2, '0')}`;
}

// Indian financial year label for a date in IST: April to March, e.g. "2026-27".
export function financialYear(date) {
    const ist = new Date(date.getTime() + 5.5 * 3_600_000);
    const year = ist.getUTCFullYear();
    const start = ist.getUTCMonth() >= 3 ? year : year - 1;
    return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
