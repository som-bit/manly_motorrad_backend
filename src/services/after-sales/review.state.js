import { Review } from '../../models/reviews.models.js';
import { defineLifecycle } from '../lifecycle.js';

// Review moderation: the owner hides or publishes a review, or edits the
// reply without changing its status. A review stored before moderation has no
// status and reads as published. Moderation is a blind write (no read first):
// it matches any status; publishing also requires that the author has not
// deleted the review. ctx.set holds the reply change that travels with it.
export const reviewLifecycle = defineLifecycle({
    name: 'review',
    model: Review,
    current: review => review.status ?? 'published',
    stored: review => review.status ?? null,
    alsoStoredAs: { published: [null] },
    transitions: {
        published: ['published', 'hidden'],
        hidden: ['hidden', 'published']
    },
    match: (review, to) => (to === 'published' ? { deletedByAuthorAt: null } : {}),
    update: (review, status, { set = {} }) => ({ $set: { status, ...set } }),
    writeOptions: { runValidators: true }
});
