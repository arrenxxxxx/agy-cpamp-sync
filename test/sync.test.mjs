import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../sync.mjs';
test('dry-run config needs no credentials', () => assert.equal(config({}, true).interval, 120));
