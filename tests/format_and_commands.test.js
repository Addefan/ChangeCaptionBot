import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  extractCommand,
  pluralizeRu,
  summarizeMediaItems,
} from '../tgcloud/lib/format.js';

test('extractCommand parses /spoiler and @bot commands', () => {
  assert.deepEqual(extractCommand({ text: '/spoiler' }), { name: 'spoiler', args: '' });
  assert.deepEqual(
    extractCommand({
      text: '/merge@MyAlbumBot extra',
      entities: [{ type: 'bot_command', offset: 0, length: 17 }],
    }),
    { name: 'merge', args: 'extra' },
  );
  assert.equal(extractCommand({ text: '/unknown' }), null);
});

test('escapeHtml and summarizeMediaItems format safely', () => {
  assert.equal(escapeHtml('<b class="x">A & B</b>'), '&lt;b class=&quot;x&quot;&gt;A &amp; B&lt;/b&gt;');
  assert.equal(pluralizeRu(2, ['документ', 'документа', 'документов']), 'документа');
  assert.equal(
    summarizeMediaItems([
      { mediaType: 'photo' },
      { mediaType: 'animation' },
      { mediaType: 'video' },
    ]),
    '1 фото, 1 видео, 1 GIF',
  );
});
