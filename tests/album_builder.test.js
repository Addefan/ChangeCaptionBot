import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSendMediaGroupPayload,
  buildSingleInputMedia,
  getBatchSpoilerSummary,
  getCaptionCarrierIndex,
  resolveEffectiveCaption,
  resolveItemSpoiler,
} from '../tgcloud/lib/album_builder.js';
import { extractMediaFromMessage } from '../tgcloud/lib/media.js';

test('extractMediaFromMessage extracts photo, live_photo, animation, and rejects stickers', () => {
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

  const live = extractMediaFromMessage({
    live_photo: {
      file_id: 'vid_live',
      photo: [{ file_id: 'p1' }, { file_id: 'p_best' }],
    },
  });
  assert.equal(live.supported, true);
  assert.equal(live.item.mediaType, 'live_photo');
  assert.equal(live.item.photoFileId, 'p_best');

  const gif = extractMediaFromMessage({
    animation: { file_id: 'gif1' },
    caption: 'Funny',
  });
  assert.equal(gif.supported, true);
  assert.equal(gif.item.mediaType, 'animation');
  assert.equal(gif.item.mediaFamily, 'animation');

  const sticker = extractMediaFromMessage({ sticker: { file_id: 'st1' } });
  assert.equal(sticker.supported, false);
});

test('spoilerMode on/off/preserve controls InputMedia has_spoiler', () => {
  const items = [
    { mediaType: 'photo', mediaFamily: 'visual', fileId: 'p1', hasSpoiler: true },
    { mediaType: 'video', mediaFamily: 'visual', fileId: 'v1', hasSpoiler: false },
  ];

  assert.equal(resolveItemSpoiler({ spoilerMode: 'preserve' }, items[0]), true);
  assert.equal(resolveItemSpoiler({ spoilerMode: 'preserve' }, items[1]), false);
  assert.equal(resolveItemSpoiler({ spoilerMode: 'on' }, items[1]), true);
  assert.equal(resolveItemSpoiler({ spoilerMode: 'off' }, items[0]), false);

  const summaryPartial = getBatchSpoilerSummary({ spoilerMode: 'preserve' }, items);
  assert.equal(summaryPartial.allOn, false);
  assert.equal(summaryPartial.someOn, true);
  assert.equal(summaryPartial.nextMode, 'on');

  const payloadOn = buildSendMediaGroupPayload(
    { kind: 'spoiler', mediaFamily: 'visual', captionState: 'unset', spoilerMode: 'on' },
    items,
  );
  assert.equal(payloadOn.media[0].has_spoiler, true);
  assert.equal(payloadOn.media[1].has_spoiler, true);

  const payloadOff = buildSendMediaGroupPayload(
    { kind: 'spoiler', mediaFamily: 'visual', captionState: 'unset', spoilerMode: 'off' },
    items,
  );
  assert.equal(payloadOff.media[0].has_spoiler, undefined);
  assert.equal(payloadOff.media[1].has_spoiler, undefined);
});

test('buildSingleInputMedia preserves caption and toggles has_spoiler for editMessageMedia', () => {
  const item = {
    mediaType: 'animation',
    mediaFamily: 'animation',
    fileId: 'gif_123',
    caption: 'Look!',
    captionEntities: [{ type: 'bold', offset: 0, length: 5 }],
    showCaptionAboveMedia: true,
  };

  assert.deepEqual(buildSingleInputMedia(item, true), {
    type: 'animation',
    media: 'gif_123',
    has_spoiler: true,
    caption: 'Look!',
    caption_entities: [{ type: 'bold', offset: 0, length: 5 }],
    show_caption_above_media: true,
  });

  assert.deepEqual(buildSingleInputMedia(item, false), {
    type: 'animation',
    media: 'gif_123',
    caption: 'Look!',
    caption_entities: [{ type: 'bold', offset: 0, length: 5 }],
    show_caption_above_media: true,
  });
});

test('buildSendMediaGroupPayload puts caption on index 0 for visual and last for documents', () => {
  assert.equal(getCaptionCarrierIndex('document', 3), 2);
  assert.equal(getCaptionCarrierIndex('audio', 4), 3);

  const visualPayload = buildSendMediaGroupPayload(
    {
      kind: 'merge',
      mediaFamily: 'visual',
      captionState: 'custom',
      caption: 'Album title',
      captionEntities: [{ type: 'italic', offset: 0, length: 5 }],
      showCaptionAboveMedia: true,
      spoilerMode: 'preserve',
    },
    [
      { mediaType: 'photo', mediaFamily: 'visual', fileId: 'p1', hasSpoiler: true },
      { mediaType: 'video', mediaFamily: 'visual', fileId: 'v1', hasSpoiler: false },
    ],
  );
  assert.equal(visualPayload.captionIndex, 0);
  assert.equal(visualPayload.media[0].has_spoiler, true);
  assert.equal(visualPayload.media[0].show_caption_above_media, true);

  const docsPayload = buildSendMediaGroupPayload(
    {
      kind: 'caption',
      mediaFamily: 'document',
      captionState: 'custom',
      caption: 'Docs pack',
      spoilerMode: 'on',
    },
    [
      { mediaType: 'document', mediaFamily: 'document', fileId: 'd1' },
      { mediaType: 'document', mediaFamily: 'document', fileId: 'd2' },
    ],
  );
  assert.equal(docsPayload.captionIndex, 1);
  assert.equal(docsPayload.media[1].has_spoiler, undefined);
});

test('resolveEffectiveCaption inherits first caption in spoiler and merge modes', () => {
  const items = [
    { mediaType: 'photo', mediaFamily: 'visual', fileId: 'p1', caption: null },
    { mediaType: 'photo', mediaFamily: 'visual', fileId: 'p2', caption: 'Inherited', showCaptionAboveMedia: true },
  ];

  const inherited = resolveEffectiveCaption(
    { kind: 'spoiler', captionState: 'unset', showCaptionAboveMedia: false, captionAboveOverridden: false },
    items,
  );
  assert.equal(inherited.source, 'inherited');
  assert.equal(inherited.caption, 'Inherited');
  assert.equal(inherited.showCaptionAboveMedia, true);
});
