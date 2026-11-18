import { db } from 'sdk';
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
} from 'sdk/db';
import { batches, batchItems, chatStates } from '../schema.js';
import {
  BATCH_KINDS,
  BATCH_STATUS,
  CAPTION_STATE,
  CONTROL_CLAIM_TTL_MS,
  MAX_ALBUM_ITEMS,
  MODES,
  PRUNE_RETENTION_MS,
  SPOILER_MODE,
} from './constants.js';

export function makeScopeKey(chatId, userId) {
  return `${chatId}:${userId}`;
}

function extractReturnedId(runResult) {
  const row = runResult?.rows?.[0];
  if (row && typeof row === 'object') return row.id ?? null;
  return row ?? null;
}

export async function getOrCreateChatState(chatId, userId) {
  const scopeKey = makeScopeKey(chatId, userId);
  const existing = await db
    .select()
    .from(chatStates)
    .where(eq(chatStates.scopeKey, scopeKey))
    .get();
  if (existing) return existing;

  const now = Date.now();
  const [row] = await db
    .insert(chatStates)
    .values({
      scopeKey,
      chatId,
      userId,
      mode: MODES.CAPTION,
      activeBatchId: null,
      awaitingCaptionForBatchId: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: chatStates.scopeKey,
      set: { updatedAt: now },
    })
    .returning()
    .run();

  return row;
}

export async function setChatMode(chatId, userId, mode) {
  const scopeKey = makeScopeKey(chatId, userId);
  const now = Date.now();
  const [row] = await db
    .insert(chatStates)
    .values({
      scopeKey,
      chatId,
      userId,
      mode,
      activeBatchId: null,
      awaitingCaptionForBatchId: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: chatStates.scopeKey,
      set: {
        mode,
        awaitingCaptionForBatchId: null,
        updatedAt: now,
      },
    })
    .returning()
    .run();

  return row;
}

export async function setChatFocus(chatId, userId, { activeBatchId, awaitingCaptionForBatchId }) {
  const scopeKey = makeScopeKey(chatId, userId);
  const now = Date.now();
  const patch = { updatedAt: now };
  if (activeBatchId !== undefined) patch.activeBatchId = activeBatchId;
  if (awaitingCaptionForBatchId !== undefined) {
    patch.awaitingCaptionForBatchId = awaitingCaptionForBatchId;
  }

  await db
    .insert(chatStates)
    .values({
      scopeKey,
      chatId,
      userId,
      mode: MODES.CAPTION,
      activeBatchId: activeBatchId ?? null,
      awaitingCaptionForBatchId: awaitingCaptionForBatchId ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: chatStates.scopeKey,
      set: patch,
    })
    .run();
}

export async function getBatchById(batchId) {
  if (!batchId) return null;
  return db.select().from(batches).where(eq(batches.id, batchId)).get();
}

export async function getBatchItems(batchId) {
  return db
    .select()
    .from(batchItems)
    .where(eq(batchItems.batchId, batchId))
    .orderBy(asc(batchItems.sourceMessageId), asc(batchItems.id))
    .all();
}

export async function getBatchWithItems(batchId) {
  const batch = await getBatchById(batchId);
  if (!batch) return null;
  const items = await getBatchItems(batchId);
  return { batch, items };
}

export async function getActiveMergeBatch(scopeKey) {
  const batch = await db
    .select()
    .from(batches)
    .where(
      and(
        eq(batches.scopeKey, scopeKey),
        eq(batches.kind, BATCH_KINDS.MERGE),
        eq(batches.status, BATCH_STATUS.COLLECTING),
      ),
    )
    .get();
  if (!batch) return null;
  const items = await getBatchItems(batch.id);
  return { batch, items };
}

export async function claimOrGetCaptionBatch({ scopeKey, chatId, userId, threadId, mediaGroupId }) {
  const now = Date.now();
  const insertRes = await db.run(sql`
    INSERT INTO batches (
      scope_key, chat_id, user_id, thread_id, kind, media_group_id,
      status, caption_state, show_caption_above_media, caption_above_overridden,
      spoiler_mode, item_revision, rendered_revision, created_at, updated_at
    )
    VALUES (
      ${scopeKey}, ${chatId}, ${userId}, ${threadId}, ${BATCH_KINDS.CAPTION}, ${mediaGroupId},
      ${BATCH_STATUS.COLLECTING}, ${CAPTION_STATE.UNSET}, ${0}, ${0},
      ${SPOILER_MODE.PRESERVE}, ${0}, ${0}, ${now}, ${now}
    )
    ON CONFLICT (scope_key, kind, media_group_id)
      WHERE kind = 'caption' AND media_group_id IS NOT NULL
      DO NOTHING
    RETURNING id
  `);

  const createdId = extractReturnedId(insertRes);
  if (createdId != null) {
    const batch = await getBatchById(createdId);
    return { batch, isCreator: true };
  }

  const existing = await db
    .select()
    .from(batches)
    .where(
      and(
        eq(batches.scopeKey, scopeKey),
        eq(batches.kind, BATCH_KINDS.CAPTION),
        eq(batches.mediaGroupId, mediaGroupId),
      ),
    )
    .get();

  return { batch: existing, isCreator: false };
}

export async function claimOrGetSpoilerBatch({ scopeKey, chatId, userId, threadId, mediaGroupId }) {
  const now = Date.now();
  const insertRes = await db.run(sql`
    INSERT INTO batches (
      scope_key, chat_id, user_id, thread_id, kind, media_group_id,
      status, caption_state, show_caption_above_media, caption_above_overridden,
      spoiler_mode, item_revision, rendered_revision, created_at, updated_at
    )
    VALUES (
      ${scopeKey}, ${chatId}, ${userId}, ${threadId}, ${BATCH_KINDS.SPOILER}, ${mediaGroupId},
      ${BATCH_STATUS.COLLECTING}, ${CAPTION_STATE.UNSET}, ${0}, ${0},
      ${SPOILER_MODE.ON}, ${0}, ${0}, ${now}, ${now}
    )
    ON CONFLICT (scope_key, kind, media_group_id)
      WHERE kind = 'spoiler' AND media_group_id IS NOT NULL
      DO NOTHING
    RETURNING id
  `);

  const createdId = extractReturnedId(insertRes);
  if (createdId != null) {
    const batch = await getBatchById(createdId);
    return { batch, isCreator: true };
  }

  const existing = await db
    .select()
    .from(batches)
    .where(
      and(
        eq(batches.scopeKey, scopeKey),
        eq(batches.kind, BATCH_KINDS.SPOILER),
        eq(batches.mediaGroupId, mediaGroupId),
      ),
    )
    .get();

  return { batch: existing, isCreator: false };
}

export async function claimOrGetMergeBatch({ scopeKey, chatId, userId, threadId }) {
  const now = Date.now();
  const insertRes = await db.run(sql`
    INSERT INTO batches (
      scope_key, chat_id, user_id, thread_id, kind, media_group_id,
      status, caption_state, show_caption_above_media, caption_above_overridden,
      spoiler_mode, item_revision, rendered_revision, created_at, updated_at
    )
    VALUES (
      ${scopeKey}, ${chatId}, ${userId}, ${threadId}, ${BATCH_KINDS.MERGE}, ${null},
      ${BATCH_STATUS.COLLECTING}, ${CAPTION_STATE.UNSET}, ${0}, ${0},
      ${SPOILER_MODE.PRESERVE}, ${0}, ${0}, ${now}, ${now}
    )
    ON CONFLICT (scope_key)
      WHERE kind = 'merge' AND status = 'collecting'
      DO NOTHING
    RETURNING id
  `);

  const createdId = extractReturnedId(insertRes);
  if (createdId != null) {
    const batch = await getBatchById(createdId);
    return { batch, isCreator: true };
  }

  const existing = await db
    .select()
    .from(batches)
    .where(
      and(
        eq(batches.scopeKey, scopeKey),
        eq(batches.kind, BATCH_KINDS.MERGE),
        eq(batches.status, BATCH_STATUS.COLLECTING),
      ),
    )
    .get();

  return { batch: existing, isCreator: false };
}

export async function createSingleMediaBatch({
  scopeKey,
  chatId,
  userId,
  threadId,
  sourceMessageId,
  item,
  kind = BATCH_KINDS.SINGLE,
  status = BATCH_STATUS.COLLECTING,
  spoilerMode = SPOILER_MODE.PRESERVE,
}) {
  const now = Date.now();
  const [batch] = await db
    .insert(batches)
    .values({
      scopeKey,
      chatId,
      userId,
      threadId,
      kind,
      mediaGroupId: null,
      mediaFamily: item.mediaFamily,
      status,
      captionState: CAPTION_STATE.UNSET,
      showCaptionAboveMedia: item.showCaptionAboveMedia,
      captionAboveOverridden: false,
      spoilerMode,
      itemRevision: 1,
      renderedRevision: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .run();

  const [savedItem] = await db
    .insert(batchItems)
    .values({
      batchId: batch.id,
      chatId,
      sourceMessageId,
      sourceMediaGroupId: null,
      mediaType: item.mediaType,
      mediaFamily: item.mediaFamily,
      fileId: item.fileId,
      photoFileId: item.photoFileId,
      hasSpoiler: item.hasSpoiler,
      caption: item.caption,
      captionEntities: item.captionEntities,
      showCaptionAboveMedia: item.showCaptionAboveMedia,
      createdAt: now,
    })
    .returning()
    .run();

  return { batch, item: savedItem };
}

export async function createSingleHintBatch(params) {
  const { batch } = await createSingleMediaBatch({
    ...params,
    kind: BATCH_KINDS.SINGLE,
    status: BATCH_STATUS.COLLECTING,
    spoilerMode: SPOILER_MODE.PRESERVE,
  });
  return batch;
}

export async function supersedeOtherBatchesByKind(scopeKey, kind, keepBatchId) {
  const now = Date.now();
  return db
    .update(batches)
    .set({
      status: BATCH_STATUS.SUPERSEDED,
      updatedAt: now,
    })
    .where(
      and(
        eq(batches.scopeKey, scopeKey),
        eq(batches.kind, kind),
        eq(batches.status, BATCH_STATUS.COLLECTING),
        lt(batches.id, keepBatchId),
      ),
    )
    .returning()
    .run();
}

export async function addItemToBatch({
  batch,
  sourceMessageId,
  sourceMediaGroupId,
  item,
  enforceMaxItems = MAX_ALBUM_ITEMS,
}) {
  if (!batch || batch.status !== BATCH_STATUS.COLLECTING) {
    return { status: 'closed' };
  }

  const now = Date.now();

  const [familyLocked] = await db
    .update(batches)
    .set({
      mediaFamily: item.mediaFamily,
      updatedAt: now,
    })
    .where(
      and(
        eq(batches.id, batch.id),
        eq(batches.status, BATCH_STATUS.COLLECTING),
        or(isNull(batches.mediaFamily), eq(batches.mediaFamily, item.mediaFamily)),
      ),
    )
    .returning()
    .run();

  if (!familyLocked) {
    const latest = await getBatchById(batch.id);
    if (!latest || latest.status !== BATCH_STATUS.COLLECTING) {
      return { status: 'closed' };
    }
    return {
      status: 'incompatible_family',
      expectedFamily: latest.mediaFamily,
      actualFamily: item.mediaFamily,
    };
  }

  const entitiesJson = item.captionEntities ? JSON.stringify(item.captionEntities) : null;
  const insertItemRes = await db.run(sql`
    INSERT INTO batch_items (
      batch_id, chat_id, source_message_id, source_media_group_id,
      media_type, media_family, file_id, photo_file_id,
      has_spoiler, caption, caption_entities, show_caption_above_media, created_at
    )
    VALUES (
      ${batch.id}, ${batch.chatId}, ${sourceMessageId}, ${sourceMediaGroupId},
      ${item.mediaType}, ${item.mediaFamily}, ${item.fileId}, ${item.photoFileId},
      ${item.hasSpoiler ? 1 : 0}, ${item.caption}, ${entitiesJson},
      ${item.showCaptionAboveMedia ? 1 : 0}, ${now}
    )
    ON CONFLICT (batch_id, source_message_id) DO NOTHING
    RETURNING id
  `);

  const insertedItemId = extractReturnedId(insertItemRes);
  if (insertedItemId == null) {
    return { status: 'duplicate' };
  }

  let overflowTrimmed = false;
  const orderedIds = await db
    .select({ id: batchItems.id })
    .from(batchItems)
    .where(eq(batchItems.batchId, batch.id))
    .orderBy(asc(batchItems.sourceMessageId), asc(batchItems.id))
    .all();

  if (orderedIds.length > enforceMaxItems) {
    const overflowIds = orderedIds.slice(enforceMaxItems).map((r) => r.id);
    await db.delete(batchItems).where(inArray(batchItems.id, overflowIds)).run();
    overflowTrimmed = true;

    if (overflowIds.includes(insertedItemId)) {
      return { status: 'overflow', trimmed: true };
    }
  }

  if (item.showCaptionAboveMedia && item.mediaFamily === 'visual') {
    await db
      .update(batches)
      .set({ showCaptionAboveMedia: true, updatedAt: now })
      .where(and(eq(batches.id, batch.id), eq(batches.captionAboveOverridden, false)))
      .run();
  }

  const [bumped] = await db
    .update(batches)
    .set({
      itemRevision: sql`${batches.itemRevision} + 1`,
      updatedAt: now,
    })
    .where(eq(batches.id, batch.id))
    .returning()
    .run();

  return {
    status: overflowTrimmed ? 'added_with_overflow' : 'added',
    batch: bumped,
  };
}

export async function claimOverflowWarning(batchId, warningKey) {
  const [row] = await db
    .update(batches)
    .set({
      overflowWarningKey: warningKey,
      updatedAt: Date.now(),
    })
    .where(
      and(
        eq(batches.id, batchId),
        or(isNull(batches.overflowWarningKey), ne(batches.overflowWarningKey, warningKey)),
      ),
    )
    .returning()
    .run();
  return Boolean(row);
}

export async function claimControlMessageCreation(batchId) {
  const now = Date.now();
  const staleBefore = now - CONTROL_CLAIM_TTL_MS;
  const [claimed] = await db
    .update(batches)
    .set({
      controlClaimedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(batches.id, batchId),
        isNull(batches.controlMessageId),
        or(isNull(batches.controlClaimedAt), lt(batches.controlClaimedAt, staleBefore)),
      ),
    )
    .returning()
    .run();
  return claimed ?? null;
}

export async function releaseControlClaim(batchId) {
  await db
    .update(batches)
    .set({ controlClaimedAt: null, updatedAt: Date.now() })
    .where(and(eq(batches.id, batchId), isNull(batches.controlMessageId)))
    .run();
}

export async function saveControlMessageId(batchId, messageId, renderedRevision) {
  const now = Date.now();
  await db
    .update(batches)
    .set({
      controlMessageId: messageId,
      renderedRevision,
      updatedAt: now,
    })
    .where(eq(batches.id, batchId))
    .run();
}

export async function advanceRenderedRevision(batchId, targetRevision) {
  await db
    .update(batches)
    .set({
      renderedRevision: targetRevision,
      updatedAt: Date.now(),
    })
    .where(and(eq(batches.id, batchId), lt(batches.renderedRevision, targetRevision)))
    .run();
}

export async function updateBatchCaption(batchId, { captionState, caption, captionEntities }) {
  const now = Date.now();
  const [updated] = await db
    .update(batches)
    .set({
      captionState,
      caption: caption ?? null,
      captionEntities: captionEntities && captionEntities.length > 0 ? captionEntities : null,
      itemRevision: sql`${batches.itemRevision} + 1`,
      updatedAt: now,
    })
    .where(eq(batches.id, batchId))
    .returning()
    .run();
  return updated ?? null;
}

export async function setBatchSpoilerMode(batchId, spoilerMode) {
  const [updated] = await db
    .update(batches)
    .set({
      spoilerMode,
      itemRevision: sql`${batches.itemRevision} + 1`,
      updatedAt: Date.now(),
    })
    .where(eq(batches.id, batchId))
    .returning()
    .run();
  return updated ?? null;
}

export async function toggleShowCaptionAboveMedia(batchId) {
  const batch = await getBatchById(batchId);
  if (!batch) return null;

  const [updated] = await db
    .update(batches)
    .set({
      showCaptionAboveMedia: !batch.showCaptionAboveMedia,
      captionAboveOverridden: true,
      itemRevision: sql`${batches.itemRevision} + 1`,
      updatedAt: Date.now(),
    })
    .where(eq(batches.id, batchId))
    .returning()
    .run();
  return updated ?? null;
}

export async function claimBatchForSending(batchId) {
  const now = Date.now();
  const [claimed] = await db
    .update(batches)
    .set({
      status: BATCH_STATUS.SENDING,
      updatedAt: now,
    })
    .where(and(eq(batches.id, batchId), eq(batches.status, BATCH_STATUS.COLLECTING)))
    .returning()
    .run();
  return claimed ?? null;
}

export async function revertBatchToCollecting(batchId) {
  await db
    .update(batches)
    .set({
      status: BATCH_STATUS.COLLECTING,
      updatedAt: Date.now(),
    })
    .where(and(eq(batches.id, batchId), eq(batches.status, BATCH_STATUS.SENDING)))
    .run();
}

export async function markBatchSent(batchId, { sentChatId, sentCaptionMessageId }) {
  const [updated] = await db
    .update(batches)
    .set({
      status: BATCH_STATUS.SENT,
      sentChatId,
      sentCaptionMessageId,
      updatedAt: Date.now(),
    })
    .where(eq(batches.id, batchId))
    .returning()
    .run();
  return updated ?? null;
}

export async function updateBatchSentCaptionMessage(batchId, sentCaptionMessageId) {
  await db
    .update(batches)
    .set({
      sentCaptionMessageId,
      updatedAt: Date.now(),
    })
    .where(eq(batches.id, batchId))
    .run();
}

export async function markBatchStatus(batchId, status) {
  const [updated] = await db
    .update(batches)
    .set({
      status,
      updatedAt: Date.now(),
    })
    .where(eq(batches.id, batchId))
    .returning()
    .run();
  return updated ?? null;
}

export async function pruneOldBatches(now = Date.now()) {
  const cutoff = now - PRUNE_RETENTION_MS;
  const stale = await db
    .select({ id: batches.id })
    .from(batches)
    .where(
      and(
        lt(batches.updatedAt, cutoff),
        inArray(batches.status, [BATCH_STATUS.CANCELLED, BATCH_STATUS.SUPERSEDED, BATCH_STATUS.SENT]),
      ),
    )
    .limit(20)
    .all();

  if (stale.length === 0) return;

  const ids = stale.map((row) => row.id);
  await db.delete(batchItems).where(inArray(batchItems.batchId, ids)).run();
  await db.delete(batches).where(inArray(batches.id, ids)).run();
}
