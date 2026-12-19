// Handing a store or business account to a new owner, and a store's co-owners. The rules are in services/ownership.js.
import { z } from 'zod';
import { DomainError } from '../../../../packages/shared/src/index.js';
import { uuid } from '../../../../packages/validation/src/index.js';
import { requireAuth, requireBusiness, requireSeller } from '../http/middleware.js';
import { transaction } from '../lib/db.js';
import { audit, notify } from '../lib/audit.js';
import { assertPassword } from '../lib/security.js';
import { emailHtml } from '../integrations/mailer.js';
import { withdrawInvitationsBy } from '../services/team-members.js';
import * as ownership from '../services/ownership.js';

const MAX_CO_OWNERS = 3;
const password = z.string().min(1, 'Enter your password').max(200);
const startInput = z.object({ userId: uuid, password });
const codeInput = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from your email') });

export function registerOwnership(app, { prisma, mailer, limits }) {
  const storeTeam = (req) => ({ storeId: req.storeId });
  const orgTeam = (req) => ({ organizationId: req.organizationId });

  const start = async (req, res, team) => {
    const input = startInput.parse(req.body);
    await assertPassword(req.user, input.password);
    if (!mailer.configured) throw new DomainError('The code can’t be emailed: email isn’t set up on this server. Please try again later.', 503);
    const out = await transaction(prisma, (tx) => ownership.start(tx, { team, owner: req.user, toUserId: input.userId }));
    const body = `Someone signed in to your account asked to make ${out.toName} the owner of ${out.teamName}. To continue, enter this code: ${out.code}. It works for ${ownership.CODE_MINUTES} minutes. If this wasn’t you, don’t share the code and change your password now.`;
    try {
      await mailer.send({ to: req.user.email, subject: `${out.code} is your code to hand over ${out.teamName}`, text: body, html: emailHtml({ heading: 'Confirm the new owner', body }) });
    } catch (error) {
      req.log?.error({ err: error }, 'Handover code email failed');
      await transaction(prisma, (tx) => ownership.cancel(tx, { team, owner: req.user, id: out.id }));
      throw new DomainError('We couldn’t send the code. Please try again in a minute.', 503);
    }
    res.status(201).json({ transfer: await ownership.current(prisma, team) });
  };
  const confirm = async (req, res, team) => {
    const id = uuid.parse(req.params.id);
    const { code } = codeInput.parse(req.body);
    const out = await transaction(prisma, (tx) => ownership.confirm(tx, { team, owner: req.user, id, code }));
    if (out.wrong) throw new DomainError(out.left > 0 ? `That code isn’t right. ${out.left} ${out.left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Start again.', 400, { code: 'Code not accepted' });
    res.json({ transfer: await ownership.current(prisma, team) });
  };
  const cancel = async (req, res, team) => {
    const id = uuid.parse(req.params.id);
    await transaction(prisma, (tx) => ownership.cancel(tx, { team, owner: req.user, id }));
    res.json({ ok: true });
  };

  app.get('/api/seller/ownership', requireSeller({ owner: true }), async (req, res) => res.json({ transfer: await ownership.current(prisma, storeTeam(req)) }));
  app.post('/api/seller/ownership', requireSeller({ owner: true }), limits.reset, async (req, res) => start(req, res, storeTeam(req)));
  app.post('/api/seller/ownership/:id/confirm', requireSeller({ owner: true }), limits.twoStep, async (req, res) => confirm(req, res, storeTeam(req)));
  app.delete('/api/seller/ownership/:id', requireSeller({ owner: true }), async (req, res) => cancel(req, res, storeTeam(req)));

  app.get('/api/business/ownership', requireBusiness('ownership.transfer'), async (req, res) => res.json({ transfer: await ownership.current(prisma, orgTeam(req)) }));
  app.post('/api/business/ownership', requireBusiness('ownership.transfer'), limits.reset, async (req, res) => start(req, res, orgTeam(req)));
  app.post('/api/business/ownership/:id/confirm', requireBusiness('ownership.transfer'), limits.twoStep, async (req, res) => confirm(req, res, orgTeam(req)));
  app.delete('/api/business/ownership/:id', requireBusiness('ownership.transfer'), async (req, res) => cancel(req, res, orgTeam(req)));

  // The person it is offered to.
  app.get('/api/account/ownership', requireAuth, async (req, res) => res.json({ offers: await ownership.offers(prisma, req.user.id) }));
  app.post('/api/account/ownership/:id/accept', requireAuth, limits.auth, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const input = z.object({ password }).parse(req.body);
    await assertPassword(req.user, input.password);
    const team = await transaction(prisma, (tx) => ownership.accept(tx, { id, user: req.user }));
    await prisma.session.update({ where: { id: req.session.id }, data: team.storeId ? { activeStoreId: team.storeId } : { activeOrganizationId: team.organizationId } });
    res.json({ ok: true, kind: team.storeId ? 'store' : 'business' });
  });
  app.post('/api/account/ownership/:id/decline', requireAuth, async (req, res) => {
    const id = uuid.parse(req.params.id);
    await transaction(prisma, (tx) => ownership.decline(tx, { id, user: req.user }));
    res.json({ ok: true });
  });

  // ───────────── Co-owners ─────────────
  // A co-owner can do everything in the store, including the team, except: change the bank account, hand the store over,
  // and act on the owner or another co-owner. Business accounts have the Admin role for this.
  app.post('/api/seller/staff/:userId/co-owner', requireSeller({ owner: true }), limits.auth, async (req, res) => {
    const userId = uuid.parse(req.params.userId);
    const input = z.object({ password }).parse(req.body);
    await assertPassword(req.user, input.password);
    await transaction(prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM seller_stores WHERE id = ${req.storeId}::uuid FOR UPDATE`;
      const where = { storeId_userId: { storeId: req.storeId, userId } };
      const m = await tx.sellerMember.findUnique({ where, include: { user: { select: { emailVerifiedAt: true } } } });
      if (!m || m.role !== 'STAFF') throw new DomainError('Team member not found', 404);
      if (m.coOwner) return;
      if (m.pausedAt) throw new DomainError('This person is paused. Resume them first.', 409);
      if (!m.user.emailVerifiedAt) throw new DomainError('This person has to confirm their email address first.', 409);
      if (await tx.sellerMember.count({ where: { storeId: req.storeId, coOwner: true } }) >= MAX_CO_OWNERS) throw new DomainError(`A store can have up to ${MAX_CO_OWNERS} co-owners`, 409);
      await tx.sellerMember.update({ where, data: { coOwner: true } });
      await audit(tx, { actorId: req.user.id, action: 'seller.co-owner-added', entityType: 'store', entityId: req.storeId, metadata: { userId } });
      await notify(tx, userId, { title: 'You’re now a co-owner', body: `${req.user.name} made you a co-owner of ${req.store.name}. You can run the whole store and its team.`, link: '/seller' });
    });
    res.json({ ok: true });
  });
  app.delete('/api/seller/staff/:userId/co-owner', requireSeller({ owner: true }), async (req, res) => {
    const userId = uuid.parse(req.params.userId);
    await transaction(prisma, async (tx) => {
      const { count } = await tx.sellerMember.updateMany({ where: { storeId: req.storeId, userId, coOwner: true }, data: { coOwner: false } });
      if (!count) throw new DomainError('This person isn’t a co-owner', 404);
      await withdrawInvitationsBy(tx, { kind: 'store', teamId: req.storeId, userId, actorId: req.user.id });
      await audit(tx, { actorId: req.user.id, action: 'seller.co-owner-removed', entityType: 'store', entityId: req.storeId, metadata: { userId } });
      await notify(tx, userId, { title: 'You’re no longer a co-owner', body: `At ${req.store.name} you work in your earlier role again.`, link: '/seller' });
    });
    res.json({ ok: true });
  });
}
