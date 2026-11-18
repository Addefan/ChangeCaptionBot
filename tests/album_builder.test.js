import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSendMediaGroupPayload,
  getCaptionCarrierIndex,
  resolveEffectiveCaption,
} from '../tgcloud/lib/album_builder.js';
import { extractMediaFromMessage } from '../tgcloud/lib/media.js';

test('extractMediaFromMessage extracts highest resolution photo with spoiler and caption', () => {
  const res = extractMediaFromMessage({
    photo: [
      { file_id: 'small', width: 90, height: 90 },
      { file_id: 'large', width: 1280, height: 720 },
    ],
    caption: 'Hello',
    caption_entities: [{ type: 'bold', offset: 0, length: 5 }],
    has_media_spoiler: true,
    show_caption_above_media: true,
  });

  assert.equal(res.supported, true);
  assert.deepEqual(res.item, {
    mediaType: 'photo',
    mediaFamily: 'visual',
    fileId: 'large',
    photoFileId: null,
    hasSpoiler: true,
    caption: 'Hello',
    captionEntities: [{ type: 'bold', offset: 0, length: 5 }],
    showCaptionAboveMedia: true,
  });
});

test('extractMediaFromMessage handles live_photo and unsupported types', () => {
  const live = extractMediaFromMessage({
    live_photo: {
      file_id: 'vid_live',
      photo: [{ file_id: 'p1' }, { file_id: 'p_best' }],
    },
  });
  assert.equal(live.supported, true);
  assert.equal(live.item.mediaType, 'live_photo');
  assert.equal(live.item.mediaFamily, 'visual');
  assert.equal(live.item.fileId, 'vid_live');
  assert.equal(live.item.photoFileId, 'p_best');

  const gif = extractMediaFromMessage({ animation: { file_id: 'gif1' } });
  assert.equal(gif.supported, false);
  assert.match(gif.unsupportedReason, /GIF/);
});

test('buildSendMediaGroupPayload puts caption on index 0 for mixed visual media', () => {
  const batch = {
    kind: 'merge',
    mediaFamily: 'visual',
    captionState: 'custom',
    caption: 'Album title',
    captionEntities: [{ type: 'italic', offset: 0, length: 5 }],
    showCaptionAboveMedia: true,
    captionAboveOverridden: true,
  };
  const items = [
    { mediaType: 'photo', mediaFamily: 'visual', fileId: 'p1', hasSpoiler: true },
    { mediaType: 'video', mediaFamily: 'visual', fileId: 'v1', hasSpoiler: false },
    { mediaType: 'live_photo', mediaFamily: 'visual', fileId: 'lp_v', photoFileId: 'lp_p', hasSpoiler: false },
  ];

  const payload = buildSendMediaGroupPayload(batch, items);
  assert.equal(payload.captionIndex, 0);
  assert.equal(payload.hasCaption, true);
  assert.deepEqual(payload.media[0], {
    type: 'photo',
    media: 'p1',
    has_spoiler: true,
    caption: 'Album title',
    caption_entities: [{ type: 'italic', offset: 0, length: 5 }],
    show_caption_above_media: true,
  });
  assert.deepEqual(payload.media[1], { type: 'video', media: 'v1' });
  assert.deepEqual(payload.media[2], { type: 'live_photo', media: 'lp_v', photo: 'lp_p' });
});

test('buildSendMediaGroupPayload puts caption on last item for documents and audios', () => {
  assert.equal(getCaptionCarrierIndex('document', 3), 2);
  assert.equal(getCaptionCarrierIndex('audio', 4), 3);

  const batch = {
    kind: 'caption',
    mediaFamily: 'document',
    captionState: 'custom',
    caption: 'Docs pack',
    captionEntities: null,
    showCaptionAboveMedia: true, // должно игнорироваться для document
  };
  const items = [
    { mediaType: 'document', mediaFamily: 'document', fileId: 'd1' },
    { mediaType: 'document', mediaFamily: 'document', fileId: 'd2' },
  ];

  const payload = buildSendMediaGroupPayload(batch, items);
  assert.equal(payload.captionIndex, 1);
  assert.deepEqual(payload.media[0], { type: 'document', media: 'd1' });
  assert.deepEqual(payload.media[1], {
    type: 'document',
    media: 'd2',
    caption: 'Docs pack',
  });
});

test('resolveEffectiveCaption inherits first caption in merge mode and respects cleared state', () => {
  const items = [
    { mediaType: 'photo', mediaFamily: 'visual', fileId: 'p1', caption: null },
    {
      mediaType: 'photo',
      mediaFamily: 'visual',
      fileId: 'p2',
      caption: 'Inherited',
      captionEntities: [{ type: 'bold', offset: 0, length: 9 }],
      showCaptionAboveMedia: true,
    },
  ];

  const inherited = resolveEffectiveCaption(
    { kind: 'merge', captionState: 'unset', showCaptionAboveMedia: false, captionAboveOverridden: false },
    items,
  );
  assert.equal(inherited.source, 'inherited');
  assert.equal(inherited.caption, 'Inherited');
  assert.equal(inherited.showCaptionAboveMedia, true);

  const cleared = resolveEffectiveCaption(
    { kind: 'merge', captionState: 'cleared', showCaptionAboveMedia: false, captionAboveOverridden: false },
    items,
  );
  assert.equal(cleared.caption, null);
  assert.equal(cleared.source, 'cleared');
});

test('buildSendMediaGroupPayload rejects < 2, > 10, and mixed families', () => {
  assert.throws(() =>
    buildSendMediaGroupPayload(
      { kind: 'merge', mediaFamily: 'visual', captionState: 'unset' },
      [{ mediaType: 'photo', mediaFamily: 'visual', fileId: 'p1' }],
    ),
  );

  const eleven = Array.from({ length: 11 }, (_, idx) => ({
    mediaType: 'photo',
    mediaFamily: 'visual',
    fileId: `p${idx}`,
  }));
  assert.throws(() =>
    buildSendMediaGroupPayload({ kind: 'merge', mediaFamily: 'visual', captionState: 'unset' }, eleven),
  );

  assert.throws(() =>
    buildSendMediaGroupPayload(
      { kind: 'merge', mediaFamily: 'visual', captionState: 'unset' },
      [
        { mediaType: 'photo', mediaFamily: 'visual', fileId: 'p1' },
        { mediaType: 'document', mediaFamily: 'document', fileId: 'd1' },
      ],
    ),
  );
});
