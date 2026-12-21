// Meta Cloud API error codes (the numeric `code` only; titles and details can
// echo phone numbers). A code in this table can never succeed on a retry, so
// the message is skipped with the reason. Anything else, including rate limits
// (130429, 131056) and server errors, is retried with backoff.
// Source: developers.facebook.com WhatsApp error codes reference.
export const whatsappSkipReasons = Object.freeze({
    132001: 'template_not_approved', // template missing in this language or not approved
    132015: 'template_not_approved', // paused for low quality
    132016: 'template_not_approved', // permanently disabled
    132000: 'template_mismatch', // wrong number of variables
    132012: 'template_mismatch', // variable format mismatch
    131026: 'not_on_whatsapp', // undeliverable: not a WhatsApp number or terms not accepted
    131047: 'outside_window' // 24-hour window closed; only a template can open it
});

export const skipReasonFor = code => whatsappSkipReasons[code] ?? null;
