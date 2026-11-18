import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  extractCommand,
  pluralizeRu,
  summarizeMediaItems,
} from '../tgcloud/lib/format.js';

test('extractCommand parses plain commands, @bot suffix, and ignores non-commands', () => {
  assert.deepEqual(
    extractCommand({
      text: '/merge@MyAlbumBot extra',
      entities: [{ type: 'bot_command', offset: 0, length: 17 }],
    }),
    { name: 'merge', args: 'extra' },
  );

  assert.deepEqual(extractCommand({ text: '/done' }), { name: 'done', args: '' });
  assert.equal(extractCommand({ text: '/unknown' }), null);
  assert.equal(extractCommand({ text: 'просто текст' }), null);
});

test('escapeHtml and summarizeMediaItems format safely', () => {
  assert.equal(escapeHtml('<b class="x">A & B</b>'), '&lt;b class=&quot;x&quot;&gt;A &amp; B&lt;/b&gt;');
  assert.equal(pluralizeRu(1, ['документ', 'документа', 'документов']), 'документ');
  assert.equal(pluralizeRu(2, ['документ', 'документа', 'документов']), 'документа');
  assert.equal(pluralizeRu(5, ['документ', 'документа', 'документов']), 'документов');

  assert.equal(
    summarizeMediaItems([
      { mediaType: 'photo' },
      { mediaType: 'photo' },
      { mediaType: 'video' },
    ]),
    '2 фото, 1 видео',
  );
});
