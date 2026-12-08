import test from 'node:test';
import assert from 'node:assert/strict';
import {
  apcfFolderKey,
  clearSavedApcfFolder,
  isValidApcfDirectoryHandle,
  loadSavedApcfFolder,
  saveApcfFolder,
  type ApcfDirectoryHandle,
} from '../lib/apcfFolderStore';

test('apcfFolderKey scopes saved handles per league', () => {
  assert.equal(apcfFolderKey(1), 'league-1');
  assert.equal(apcfFolderKey(2), 'league-2');
  assert.notEqual(apcfFolderKey(1), apcfFolderKey(2));
});

test('isValidApcfDirectoryHandle accepts valid directory handles and rejects invalid values', () => {
  const valid: ApcfDirectoryHandle = {
    kind: 'directory',
    name: 'GFL2026',
    async *entries() {
      // empty async iterator
    },
  };

  assert.equal(isValidApcfDirectoryHandle(valid), true);
  assert.equal(isValidApcfDirectoryHandle(null), false);
  assert.equal(isValidApcfDirectoryHandle(undefined), false);
  assert.equal(isValidApcfDirectoryHandle('GFL2026'), false);
  assert.equal(
    isValidApcfDirectoryHandle({ kind: 'file', name: 'SKED', entries: async function* () {} }),
    false,
  );
  assert.equal(isValidApcfDirectoryHandle({ kind: 'directory', name: 'GFL2026' }), false);
  assert.equal(
    isValidApcfDirectoryHandle({ kind: 'directory', name: 2026, entries: async function* () {} }),
    false,
  );
});

test('IndexedDB folder store helpers degrade safely when indexedDB is unavailable', async () => {
  const dummyHandle: ApcfDirectoryHandle = {
    kind: 'directory',
    name: 'GFL2026',
    async *entries() {},
  };

  assert.equal(await loadSavedApcfFolder(1), null);
  await assert.doesNotReject(() => saveApcfFolder(1, dummyHandle));
  await assert.doesNotReject(() => clearSavedApcfFolder(1));
});
