import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AtomicJsonStore, redactSecrets } from '../server-platform/atomic-store';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-store-'));
}

test('AtomicJsonStore : valeurs par défaut si absent, puis sauvegarde/lecture', () => {
  const dir = tempDir();
  const store = new AtomicJsonStore<{ version: number; items: string[] }>(path.join(dir, 'state.json'), () => ({ version: 1, items: [] }));
  assert.deepEqual(store.load(), { version: 1, items: [] });
  store.save({ version: 1, items: ['a', 'b'] });
  assert.deepEqual(store.load(), { version: 1, items: ['a', 'b'] });
  const leftovers = fs.readdirSync(dir).filter((name) => name.includes('.tmp-'));
  assert.equal(leftovers.length, 0, 'aucun fichier temporaire ne doit rester');
});

test('AtomicJsonStore : un fichier corrompu est mis de côté, pas écrasé', () => {
  const dir = tempDir();
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, '{ pas du json', 'utf8');
  const store = new AtomicJsonStore<{ version: number }>(file, () => ({ version: 1 }));
  assert.deepEqual(store.load(), { version: 1 });
  const quarantined = fs.readdirSync(dir).filter((name) => name.startsWith('state.json.corrupt-'));
  assert.equal(quarantined.length, 1);
});

test('redactSecrets : masque jetons, clés et valeurs connues', () => {
  const secret = 'AIza' + 'SyExampleFakeKey0123456789abcdef';
  const text = `Authorization: Bearer abcdef1234567890 key=${secret} api_key: sk-abcdefghijklmnop`;
  const out = redactSecrets(text, [secret]);
  assert.ok(!out.includes(secret));
  assert.ok(!out.includes('abcdef1234567890'));
  assert.ok(!out.includes('sk-abcdefghijklmnop'));
  assert.ok(out.includes('***'));
});
