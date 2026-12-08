import test from 'node:test';
import assert from 'node:assert/strict';
import { CustomOrder } from '../src/models/custom-order.model.js';

// Lifecycles that compare-and-set on a revision. New documents start at 0;
// documents stored before the field existed have none, and their lifecycle
// matches the missing field as null (covered in each *-state test).
test('a new custom order starts at revision 0, an integer field', () => {
    assert.equal(new CustomOrder({}).revision, 0);
    assert.equal(CustomOrder.schema.path('revision').instance, 'Number');
});
