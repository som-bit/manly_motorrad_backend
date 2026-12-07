// Explicit field mapping: owner notes and storage fields never reach the
// customer, and new storage fields stay private until mapped here.
const iso = date => date?.toISOString() ?? null;

function enquiryBase(enquiry, photoBase) {
    return {
        id: String(enquiry._id),
        status: enquiry.status,
        bike: { modelName: enquiry.bike.modelName, year: enquiry.bike.year },
        part: enquiry.part,
        finish: enquiry.finish,
        finishNote: enquiry.finishNote ?? null,
        notes: enquiry.notes ?? null,
        photos: (enquiry.photoIds ?? []).map(id => ({ id: String(id), url: `${photoBase}/${id}` })),
        closedReason: enquiry.closedReason ?? null,
        createdAt: iso(enquiry.createdAt),
        updatedAt: iso(enquiry.updatedAt)
    };
}

export function customerEnquiry(enquiry) {
    return enquiryBase(enquiry, `/api/users/me/enquiries/${enquiry._id}/photos`);
}

function customerContact(user, detail) {
    if (!user?._id) return null;
    return detail
        ? { name: user.fullname ?? null, email: user.email ?? null, phone: user.phone ?? null }
        : { name: user.fullname ?? null };
}

export function ownerEnquirySummary(enquiry) {
    return {
        id: String(enquiry._id), status: enquiry.status,
        bike: { modelName: enquiry.bike.modelName, year: enquiry.bike.year },
        part: enquiry.part, finish: enquiry.finish,
        photoCount: enquiry.photoIds?.length ?? 0, noteCount: enquiry.ownerNotes?.length ?? 0,
        customer: customerContact(enquiry.user, false),
        createdAt: iso(enquiry.createdAt), updatedAt: iso(enquiry.updatedAt)
    };
}

export function ownerEnquiry(enquiry) {
    return {
        ...enquiryBase(enquiry, `/api/owner/enquiries/${enquiry._id}/photos`),
        customer: customerContact(enquiry.user, true),
        ownerNotes: (enquiry.ownerNotes ?? []).map(note => ({ id: String(note._id), text: note.text, createdAt: iso(note.createdAt) }))
    };
}
