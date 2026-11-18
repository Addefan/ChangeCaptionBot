import {
  table,
  integer,
  text,
  boolean,
  json,
  index,
  uniqueIndex,
  sql,
} from 'sdk/db';

export const chatStates = table(
  'chat_states',
  {
    scopeKey: text('scope_key').primaryKey(),
    chatId: integer('chat_id').notNull(),
    userId: integer('user_id').notNull(),
    mode: text('mode').notNull().default('caption'), // 'caption' | 'merge' | 'spoiler'
    activeBatchId: integer('active_batch_id'),
    awaitingCaptionForBatchId: integer('awaiting_caption_for_batch_id'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    chatIdx: index('idx_chat_states_chat').on(t.chatId),
  }),
);

export const batches = table(
  'batches',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    scopeKey: text('scope_key').notNull(),
    chatId: integer('chat_id').notNull(),
    userId: integer('user_id').notNull(),
    threadId: integer('thread_id'),
    kind: text('kind').notNull(), // 'caption' | 'merge' | 'single' | 'spoiler'
    mediaGroupId: text('media_group_id'),
    mediaFamily: text('media_family'), // 'visual' | 'document' | 'audio' | 'animation'
    status: text('status').notNull().default('collecting'), // 'collecting' | 'sending' | 'sent' | 'cancelled' | 'superseded'
    captionState: text('caption_state').notNull().default('unset'), // 'unset' | 'custom' | 'cleared'
    caption: text('caption'),
    captionEntities: json('caption_entities'),
    showCaptionAboveMedia: boolean('show_caption_above_media').notNull().default(false),
    captionAboveOverridden: boolean('caption_above_overridden').notNull().default(false),
    spoilerMode: text('spoiler_mode').notNull().default('preserve'), // 'preserve' | 'on' | 'off'
    controlMessageId: integer('control_message_id'),
    controlClaimedAt: integer('control_claimed_at'),
    itemRevision: integer('item_revision').notNull().default(0),
    renderedRevision: integer('rendered_revision').notNull().default(0),
    overflowWarningKey: text('overflow_warning_key'),
    sentChatId: integer('sent_chat_id'),
    sentCaptionMessageId: integer('sent_caption_message_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    uidxCaptionGroup: uniqueIndex('uidx_batches_caption_group')
      .on(t.scopeKey, t.kind, t.mediaGroupId)
      .where(sql`kind = 'caption' AND media_group_id IS NOT NULL`),
    uidxSpoilerGroup: uniqueIndex('uidx_batches_spoiler_group')
      .on(t.scopeKey, t.kind, t.mediaGroupId)
      .where(sql`kind = 'spoiler' AND media_group_id IS NOT NULL`),
    uidxActiveMerge: uniqueIndex('uidx_batches_active_merge')
      .on(t.scopeKey)
      .where(sql`kind = 'merge' AND status = 'collecting'`),
    scopeStatusIdx: index('idx_batches_scope_status').on(t.scopeKey, t.kind, t.status),
    updatedIdx: index('idx_batches_updated').on(t.updatedAt),
  }),
);

export const batchItems = table(
  'batch_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    batchId: integer('batch_id').notNull(),
    chatId: integer('chat_id').notNull(),
    sourceMessageId: integer('source_message_id').notNull(),
    sourceMediaGroupId: text('source_media_group_id'),
    mediaType: text('media_type').notNull(), // 'photo' | 'video' | 'live_photo' | 'animation' | 'document' | 'audio'
    mediaFamily: text('media_family').notNull(), // 'visual' | 'animation' | 'document' | 'audio'
    fileId: text('file_id').notNull(),
    photoFileId: text('photo_file_id'),
    hasSpoiler: boolean('has_spoiler').notNull().default(false),
    caption: text('caption'),
    captionEntities: json('caption_entities'),
    showCaptionAboveMedia: boolean('show_caption_above_media').notNull().default(false),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    uidxBatchMsg: uniqueIndex('uidx_batch_items_msg').on(t.batchId, t.sourceMessageId),
    orderIdx: index('idx_batch_items_order').on(t.batchId, t.sourceMessageId, t.id),
  }),
);
