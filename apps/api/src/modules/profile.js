// Profile photo for every account: shoppers, business buyers, sellers and staff. The browser crops the photo to a
// square; the server checks the bytes, re-encodes it to a 512 × 512 WebP (no metadata) and keeps one per person.
import express from 'express';
import { DomainError } from '../../../../packages/shared/src/index.js';
import { requireAuth } from '../http/middleware.js';
import { audit } from '../lib/audit.js';
import { transaction } from '../lib/db.js';
import { processAvatar, MAX_IMAGE_BYTES } from '../services/media.js';

/** Changes allowed per person per day, so the storage can't be filled by one account. */
export const DAILY_AVATAR_UPLOADS = 20;

/**
 * Deletes a person's photo rows and returns their storage keys. Delete the files only after the transaction commits,
 * so a rolled-back change never leaves a profile pointing at a missing file.
 */
export async function forgetAvatar(db, userId) {
  const old = await db.mediaAsset.findMany({ where: { ownerType: 'AVATAR', uploadedBy: userId }, select: { id: true, storageKey: true } });
  if (old.length) await db.mediaAsset.deleteMany({ where: { id: { in: old.map((a) => a.id) } } });
  return old.map((a) => a.storageKey);
}

export function registerProfile(app, { prisma, storage, limits }) {
  const me = (id) => prisma.user.findUnique({ where: { id }, select: { avatarUrl: true } });

  app.post('/api/auth/avatar', requireAuth, limits.write, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: MAX_IMAGE_BYTES }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new DomainError('Upload a JPEG, PNG or WebP image', 415);
    const today = await prisma.auditLog.count({ where: { actorId: req.user.id, action: 'user.avatar-changed', createdAt: { gte: new Date(Date.now() - 86_400_000) } } });
    if (today >= DAILY_AVATAR_UPLOADS) throw new DomainError('You have changed your photo many times today. Please try again tomorrow.', 429);
    const image = await processAvatar(req.body);
    const stored = await storage.put(image.data, image.mime);
    let previous;
    try {
      previous = await transaction(prisma, async (tx) => {
        // One change at a time per person, so two quick uploads can't both stay stored.
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${req.user.id}::uuid FOR NO KEY UPDATE`;
        const keys = await forgetAvatar(tx, req.user.id);
        await tx.mediaAsset.create({ data: { ownerType: 'AVATAR', uploadedBy: req.user.id, storageKey: stored.key, url: stored.url, mime: image.mime, width: image.width, height: image.height, bytes: image.data.length } });
        await tx.user.update({ where: { id: req.user.id }, data: { avatarUrl: stored.url } });
        return keys;
      });
    } catch (error) {
      await storage.remove(stored.key);
      throw error;
    }
    await Promise.all(previous.map((k) => storage.remove(k)));
    await audit(prisma, { actorId: req.user.id, action: 'user.avatar-changed', entityType: 'user', entityId: req.user.id });
    res.status(201).json({ avatarUrl: (await me(req.user.id)).avatarUrl });
  });

  app.delete('/api/auth/avatar', requireAuth, async (req, res) => {
    const keys = await transaction(prisma, async (tx) => {
      const k = await forgetAvatar(tx, req.user.id);
      await tx.user.update({ where: { id: req.user.id }, data: { avatarUrl: null } });
      return k;
    });
    await Promise.all(keys.map((k) => storage.remove(k)));
    await audit(prisma, { actorId: req.user.id, action: 'user.avatar-removed', entityType: 'user', entityId: req.user.id });
    res.json({ avatarUrl: null });
  });
}
