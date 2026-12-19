import express from 'express';
import { z } from 'zod';
import { DomainError, orgCan, orgPermissions, orgRoles } from '../../../../packages/shared/src/index.js';
import { rfqSchema, messageSchema, poCheckoutSchema, uuid } from '../../../../packages/validation/src/index.js';
import { requireBusiness } from '../http/middleware.js';
import { transaction, toPaise } from '../lib/db.js';
import { audit, changed, notify } from '../lib/audit.js';
import { sendTeamActivity } from '../services/activity.js';
import { pageParams } from '../lib/http.js';
import * as b2b from '../services/b2b.js';
import * as invitations from '../services/invitations.js';
import { assertMayManage, committedThisMonth, limitsOf, mayApprove } from '../services/org-limits.js';
import { handles } from '../services/org-access.js';
import * as teamMembers from '../services/team-members.js';
import { creditSummary } from '../services/b2b-finance.js';
import { processDocument, sendPrivateFile, MAX_DOCUMENT_BYTES } from '../services/media.js';
import { customerOrder, orderDetailInclude } from './orders.js';

const m = toPaise;

const revisionView = (r) => r && ({
  revision: r.revision, terms: r.terms, validUntil: r.validUntil, deliveryDays: r.deliveryDays, paymentTerms: r.paymentTerms,
  shippingPaise: m(r.shippingPaise), subtotalPaise: m(r.subtotalPaise), taxPaise: m(r.taxPaise), totalPaise: m(r.totalPaise), createdAt: r.createdAt,
  items: r.items?.map((i) => ({ rfqItemId: i.rfqItemId, listingId: i.listingId, quantity: i.quantity, unitPaise: m(i.unitPaise), taxRateBps: i.taxRateBps })) ?? [],
});

export const poView = (p) => ({
  id: p.id, number: p.number, status: p.status, paymentTerms: p.paymentTerms, storeId: p.storeId, sellerName: p.store?.name,
  requestedBy: p.requestedBy, approvedBy: p.approvedBy, revision: p.revision, items: p.items, buyer: p.buyerSnapshot,
  subtotalPaise: m(p.subtotalPaise), taxPaise: m(p.taxPaise), shippingPaise: m(p.shippingPaise), totalPaise: m(p.totalPaise),
  createdAt: p.createdAt, history: p.history?.map((h) => ({ status: h.status, note: h.note, at: h.createdAt, actorId: h.actorId })) ?? [],
  order: p.order ? { id: p.order.id, number: p.order.number, status: p.order.status, paymentStatus: p.order.paymentStatus, mine: undefined } : null,
});

/** A spending limit in paise; null removes it. */
const limit = z.number().int().min(0).max(100_000_000_000).nullable();
const memberRole = z.enum(['BUYER', 'APPROVER', 'FINANCE', 'ADMIN']);

/** The name a business account goes by. */
async function teamName(db, organizationId) {
  const o = await db.organization.findUnique({ where: { id: organizationId }, select: { legalName: true, tradeName: true } });
  return o.tradeName || o.legalName;
}

export function registerBusiness(app, { prisma, storage, config, payments, limits }) {
  const member = (req) => b2b.requireMembership(prisma, req.user.id, req.organizationId);
  const storesOf = async (ids) => new Map((await prisma.sellerStore.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, slug: true } })).map((s) => [s.id, s]));

  app.get('/api/business/overview', requireBusiness(), async (req, res) => {
    const orgId = req.organizationId;
    const [organization, policy, members, rfqs, pos, orders, pendingApprovals] = await Promise.all([
      prisma.organization.findUnique({ where: { id: orgId } }),
      prisma.businessApprovalPolicy.findUnique({ where: { organizationId: orgId } }),
      prisma.organizationMember.findMany({ where: { organizationId: orgId }, include: { user: { select: { id: true, name: true, email: true } } }, orderBy: { createdAt: 'asc' } }),
      prisma.rfq.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' }, take: 5, include: { _count: { select: { items: true, requests: true } }, requests: { include: { quotation: { select: { status: true } } } } } }),
      prisma.purchaseOrder.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' }, take: 5 }),
      prisma.order.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' }, take: 5, include: { items: true } }),
      prisma.purchaseOrder.count({ where: { organizationId: orgId, status: 'PENDING_APPROVAL' } }),
    ]);
    const stores = await storesOf(pos.map((p) => p.storeId));
    const [activeRfqs, quotesWaiting, spend] = await Promise.all([
      prisma.rfq.count({ where: { organizationId: orgId, status: { in: ['OPEN', 'QUOTED'] } } }),
      prisma.quotation.count({ where: { status: 'OPEN', request: { rfq: { organizationId: orgId } } } }),
      prisma.order.aggregate({ where: { organizationId: orgId, status: { not: 'CANCELLED' }, paymentStatus: { in: ['PAID', 'ON_TERMS'] } }, _sum: { totalPaise: true } }),
    ]);
    const credit = await creditSummary(prisma, orgId);
    const canOpen = await handles(prisma, orgId, { userId: req.user.id, role: req.orgRole });
    // Limits are between a member and the people who manage the team.
    const manages = orgCan(req.orgRole, 'team.manage');
    const used = await committedThisMonth(prisma, orgId, manages ? members.map((x) => x.userId) : [req.user.id]);
    const limits = (x) => (manages || x.userId === req.user.id ? { ...limitsOf(x), usedThisMonthPaise: used.get(x.userId) } : {});
    res.json({
      credit: { creditApproved: credit.creditApproved, terms: credit.terms, limitPaise: credit.limitPaise, outstandingPaise: credit.outstandingPaise, availablePaise: credit.availablePaise, usedPercent: credit.usedPercent, overduePaise: credit.overduePaise, overdueCount: credit.overdueCount, dueSoonPaise: credit.dueSoonPaise, dueSoonCount: credit.dueSoonCount, nextDue: credit.nextDue },
      organization: { ...organization, creditLimitPaise: m(organization.creditLimitPaise), approvalThresholdPaise: m(policy?.thresholdPaise ?? 0) },
      role: req.orgRole, roleName: orgRoles[req.orgRole].name, permissions: orgPermissions[req.orgRole],
      myLimits: limits(members.find((x) => x.userId === req.user.id)),
      metrics: { activeRfqs, quotesWaiting, pendingApprovals, spendPaise: m(spend._sum.totalPaise ?? 0) },
      members: members.map((x) => ({ id: x.user.id, name: x.user.name, email: x.user.email, role: x.role, since: x.createdAt, departmentId: x.departmentId, lastActiveAt: x.lastActiveAt, pausedAt: x.pausedAt, ...limits(x) })),
      rfqs: rfqs.map((r) => ({ id: r.id, number: r.number, title: r.title, status: r.status, createdAt: r.createdAt, items: r._count.items, sellers: r._count.requests, quotes: r.requests.filter((q) => q.quotation && q.quotation.status !== 'REQUESTED').length })),
      purchaseOrders: pos.map((p) => poView({ ...p, store: stores.get(p.storeId) })),
      // As on the orders page: the delivery address only on orders you may open (services/org-access.js).
      orders: orders.map((x) => ({ ...customerOrder(x), address: canOpen(x.userId) ? x.shippingAddress : null, mine: x.userId === req.user.id, canOpen: canOpen(x.userId) })),
    });
  });

  // ───────────── RFQs ─────────────
  app.post('/api/business/rfqs', requireBusiness('rfq.create', { approved: true }), async (req, res) => {
    const input = rfqSchema.parse(req.body);
    const mem = await member(req);
    const rfq = await transaction(prisma, (tx) => b2b.createRfq(tx, { member: mem, user: req.user, input }));
    res.status(201).json({ rfq: { id: rfq.id, number: rfq.number, sellers: rfq.requests.length } });
  });

  app.post('/api/business/attachments', requireBusiness('rfq.create', { approved: true }), express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'], limit: MAX_DOCUMENT_BYTES }), async (req, res) => {
    const name = z.string().trim().min(1).max(120).catch('Attachment').parse(req.get('x-file-name'));
    const file = await processDocument(req.body);
    // Business documents are private: no public link; the buying team and the invited sellers download them through
    // the checked routes below.
    const stored = await storage.put(file.data, file.mime, { private: true });
    const asset = await prisma.mediaAsset.create({ data: { ownerType: 'RFQ', uploadedBy: req.user.id, storageKey: stored.key, url: stored.url, mime: file.mime, width: file.width, height: file.height, bytes: file.data.length, originalName: name } });
    res.status(201).json({ attachment: { id: asset.id, name, mime: asset.mime } });
  });

  /** An attachment of one of this business's requests, for its team. */
  app.get('/api/business/rfqs/:id/attachments/:assetId', requireBusiness(), async (req, res) => {
    const rfqId = uuid.parse(req.params.id);
    const assetId = uuid.parse(req.params.assetId);
    const rfq = await prisma.rfq.findUnique({ where: { id: rfqId }, select: { organizationId: true } });
    if (!rfq || rfq.organizationId !== req.organizationId) throw new DomainError('File not found', 404);
    if (!await prisma.rfqAttachment.findFirst({ where: { rfqId, mediaAssetId: assetId } })) throw new DomainError('File not found', 404);
    await sendPrivateFile(res, storage, await prisma.mediaAsset.findUnique({ where: { id: assetId } }));
  });

  app.get('/api/business/rfqs', requireBusiness(), async (req, res) => {
    const paging = pageParams(req.query, { size: 20 });
    const where = { organizationId: req.organizationId, ...(req.query.status ? { status: String(req.query.status) } : {}) };
    const [rows, total] = await Promise.all([
      prisma.rfq.findMany({ where, orderBy: { createdAt: 'desc' }, skip: paging.skip, take: paging.take, include: { _count: { select: { items: true, requests: true } }, requests: { include: { quotation: { select: { status: true } } } } } }),
      prisma.rfq.count({ where }),
    ]);
    res.json({ rfqs: rows.map((r) => ({ id: r.id, number: r.number, title: r.title, status: r.status, createdAt: r.createdAt, neededBy: r.neededBy, items: r._count.items, sellers: r._count.requests, quotes: r.requests.filter((q) => q.quotation).length })), total, page: paging.page, pages: Math.max(1, Math.ceil(total / paging.take)) });
  });

  app.get('/api/business/rfqs/:id', requireBusiness(), async (req, res) => {
    const rfq = await prisma.rfq.findUnique({
      where: { id: uuid.parse(req.params.id) },
      include: {
        items: true, attachments: true, user: { select: { name: true } },
        requests: { include: { quotation: { include: { revisions: { orderBy: { revision: 'desc' }, include: { items: true } }, acceptance: true } } } },
        messages: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!rfq || rfq.organizationId !== req.organizationId) throw new DomainError('Request not found', 404);
    const stores = await storesOf(rfq.requests.map((r) => r.storeId));
    const attachments = await prisma.mediaAsset.findMany({ where: { id: { in: rfq.attachments.map((a) => a.mediaAssetId) } } });
    const po = await prisma.purchaseOrder.findFirst({ where: { quotationId: { in: rfq.requests.map((r) => r.quotation?.id).filter(Boolean) } } });
    res.json({
      rfq: { id: rfq.id, number: rfq.number, title: rfq.title, status: rfq.status, notes: rfq.notes, deliveryPincode: rfq.deliveryPincode, neededBy: rfq.neededBy, createdAt: rfq.createdAt, requestedBy: rfq.user.name, items: rfq.items },
      attachments: attachments.map((a) => ({ id: a.id, name: a.originalName, url: `/api/business/rfqs/${rfq.id}/attachments/${a.id}`, mime: a.mime })),
      quotations: rfq.requests.map((r) => ({
        storeId: r.storeId, seller: stores.get(r.storeId),
        quotationId: r.quotation?.id ?? null, status: r.quotation?.status ?? 'REQUESTED',
        current: revisionView(r.quotation?.revisions[0]), revisions: r.quotation?.revisions.map(revisionView) ?? [],
        messages: rfq.messages.filter((msg) => msg.storeId === r.storeId).map((msg) => ({ id: msg.id, side: msg.authorSide, body: msg.body, at: msg.createdAt })),
      })),
      purchaseOrderId: po?.id ?? null,
    });
  });

  app.post('/api/business/rfqs/:id/messages/:storeId', requireBusiness('rfq.create'), async (req, res) => {
    const rfqId = uuid.parse(req.params.id);
    const rfq = await prisma.rfq.findUnique({ where: { id: rfqId }, select: { organizationId: true } });
    if (!rfq || rfq.organizationId !== req.organizationId) throw new DomainError('Request not found', 404);
    const { body } = messageSchema.parse(req.body);
    const message = await transaction(prisma, (tx) => b2b.postMessage(tx, { rfqId, storeId: uuid.parse(req.params.storeId), author: req.user, side: 'BUYER', body }));
    res.status(201).json({ message: { id: message.id, side: message.authorSide, body: message.body, at: message.createdAt } });
  });

  app.post('/api/business/rfqs/:id/cancel', requireBusiness('rfq.create'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    await transaction(prisma, async (tx) => {
      const rfq = await tx.rfq.findUnique({ where: { id } });
      if (!rfq || rfq.organizationId !== req.organizationId) throw new DomainError('Request not found', 404);
      if (!['OPEN', 'QUOTED'].includes(rfq.status)) throw new DomainError('This request can no longer be cancelled', 409);
      await tx.rfq.update({ where: { id }, data: { status: 'CANCELLED' } });
      await tx.quotation.updateMany({ where: { request: { rfqId: id }, status: 'OPEN' }, data: { status: 'WITHDRAWN' } });
      await audit(tx, { actorId: req.user.id, action: 'rfq.cancelled', entityType: 'rfq', entityId: id });
    });
    res.json({ ok: true });
  });

  app.post('/api/business/quotes/:id/accept', requireBusiness('quote.decide', { approved: true }), async (req, res) => {
    const mem = await member(req);
    const po = await transaction(prisma, (tx) => b2b.acceptQuote(tx, { member: mem, user: req.user, quotationId: uuid.parse(req.params.id) }));
    res.json({ purchaseOrder: poView(po) });
  });
  app.post('/api/business/quotes/:id/reject', requireBusiness('quote.decide'), async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
    const mem = await member(req);
    await transaction(prisma, (tx) => b2b.rejectQuote(tx, { member: mem, user: req.user, quotationId: uuid.parse(req.params.id), reason }));
    res.json({ ok: true });
  });

  // ───────────── Purchase orders ─────────────
  app.get('/api/business/purchase-orders', requireBusiness(), async (req, res) => {
    const paging = pageParams(req.query, { size: 20 });
    const where = { organizationId: req.organizationId, ...(req.query.status ? { status: String(req.query.status) } : {}) };
    const [rows, total] = await Promise.all([
      prisma.purchaseOrder.findMany({ where, orderBy: { createdAt: 'desc' }, skip: paging.skip, take: paging.take, include: { history: { orderBy: { createdAt: 'asc' } }, order: true } }),
      prisma.purchaseOrder.count({ where }),
    ]);
    const stores = await storesOf(rows.map((p) => p.storeId));
    const me = await member(req);
    const canOpen = await handles(prisma, req.organizationId, { userId: req.user.id, role: req.orgRole });
    const people = new Map((await prisma.user.findMany({ where: { id: { in: rows.flatMap((p) => [p.requestedBy, p.approvedBy].filter(Boolean)) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    res.json({
      purchaseOrders: rows.map((p) => ({
        ...poView({ ...p, store: stores.get(p.storeId) }),
        requestedByName: people.get(p.requestedBy), approvedByName: p.approvedBy ? people.get(p.approvedBy) : null,
        // Teammates see that an order exists; only its owner sees the order link (address and payment are personal).
        order: p.order ? { id: canOpen(p.order.userId) ? p.order.id : null, number: p.order.number, status: p.order.status, paymentStatus: p.order.paymentStatus } : null,
        canApprove: p.status === 'PENDING_APPROVAL' && orgCan(req.orgRole, 'po.approve') && (p.requestedBy !== req.user.id || req.orgRole === 'OWNER'),
        // Too large for this person to approve (they may still reject it).
        aboveMyLimit: p.status === 'PENDING_APPROVAL' && orgCan(req.orgRole, 'po.approve') && !mayApprove(me, m(p.totalPaise)),
        canCheckout: p.status === 'CONFIRMED_BY_SELLER' && orgCan(req.orgRole, 'po.checkout') && (p.requestedBy === req.user.id || req.orgRole === 'OWNER'),
      })),
      total, page: paging.page, pages: Math.max(1, Math.ceil(total / paging.take)),
    });
  });

  // Written out one by one (not in a loop), so the role matrix test can read and check each route.
  const decidePo = async (req, res, decision) => {
    const { reason } = z.object({ reason: z.string().trim().min(3).max(500).optional() }).parse(req.body ?? {});
    const mem = await member(req);
    const po = await transaction(prisma, (tx) => b2b.decidePurchaseOrder(tx, { member: mem, user: req.user, poId: uuid.parse(req.params.id), decision, note: reason }));
    res.json({ purchaseOrder: poView(po) });
  };
  app.post('/api/business/purchase-orders/:id/approve', requireBusiness('po.approve'), async (req, res) => decidePo(req, res, 'APPROVED'));
  app.post('/api/business/purchase-orders/:id/reject', requireBusiness('po.approve'), async (req, res) => decidePo(req, res, 'REJECTED'));

  app.post('/api/business/purchase-orders/:id/checkout', requireBusiness('po.checkout', { approved: true }), async (req, res) => {
    const input = poCheckoutSchema.parse(req.body);
    if (input.paymentMethod === 'ONLINE' && !payments.configured && !config.demoPayments) throw new DomainError('Online payment isn’t available right now. Choose bank transfer.', 503);
    const mem = await member(req);
    // A saved business address can be used instead of typing one; a branch address may carry its own GSTIN.
    let address = input.address;
    let billingGstin = null;
    if (input.addressId) {
      const saved = await prisma.address.findUnique({ where: { id: input.addressId } });
      if (!saved || saved.organizationId !== req.organizationId) throw new DomainError('Choose one of your business addresses', 404);
      address = { name: saved.name, phone: saved.phone, line1: saved.line1, ...(saved.line2 ? { line2: saved.line2 } : {}), city: saved.city, state: saved.state, pincode: saved.pincode };
      billingGstin = saved.gstin ?? null;
    }
    // The order is booked to the buyer's department unless they pick another one.
    let departmentId = input.departmentId === undefined ? mem.departmentId ?? null : input.departmentId;
    if (departmentId) {
      const dept = await prisma.orgDepartment.findUnique({ where: { id: departmentId } });
      if (!dept || dept.organizationId !== req.organizationId) throw new DomainError('Department not found', 404);
    }
    const order = await transaction(prisma, (tx) => b2b.checkoutPurchaseOrder(tx, { member: mem, user: req.user, poId: uuid.parse(req.params.id), address, billingGstin, departmentId, paymentMethod: input.paymentMethod, demo: !payments.configured && config.demoPayments && input.paymentMethod === 'ONLINE' }));
    res.status(201).json({ order: customerOrder(await prisma.order.findUnique({ where: { id: order.id }, include: orderDetailInclude })) });
  });

  // ───────────── Team and settings ─────────────
  // People join by accepting an invitation (services/invitations.js). Only verified businesses can invite, so a brand-new
  // unchecked account can't use the form to email strangers. The reply is the same whether or not the address has an
  // account.
  app.post('/api/business/members', requireBusiness('team.manage', { approved: true }), limits.write, async (req, res) => {
    const { email, role, ...limits } = z.object({ email: z.email().toLowerCase(), role: memberRole, orderLimitPaise: limit.optional(), monthlyLimitPaise: limit.optional() }).parse(req.body);
    assertMayManage(req.orgRole, role);
    const invitation = await transaction(prisma, (tx) => invitations.invite(tx, { organizationId: req.organizationId, email, role, limits, inviter: req.user, inviterRole: req.orgRole }));
    res.status(201).json({ invitation: invitations.invitationView(invitation) });
  });
  app.get('/api/business/invitations', requireBusiness('team.manage'), async (req, res) => {
    res.json({ invitations: (await invitations.pendingForTeam(prisma, { organizationId: req.organizationId })).map(invitations.invitationView) });
  });
  /** Sends the invitation's join link again (a new link; the old one stops working). */
  app.post('/api/business/invitations/:id/resend', requireBusiness('team.manage'), limits.write, async (req, res) => {
    const inv = await transaction(prisma, (tx) => invitations.resend(tx, { id: uuid.parse(req.params.id), organizationId: req.organizationId, actor: req.user, actorRole: req.orgRole }));
    res.json({ invitation: invitations.invitationView(inv) });
  });
  app.delete('/api/business/invitations/:id', requireBusiness('team.manage'), async (req, res) => {
    await transaction(prisma, (tx) => invitations.revoke(tx, { id: uuid.parse(req.params.id), organizationId: req.organizationId, actorId: req.user.id, actorRole: req.orgRole }));
    res.json({ ok: true });
  });
  /** A buyer or approver leaves the business account they're working in. The owner can't leave their own company. */
  app.post('/api/business/leave', requireBusiness(), async (req, res) => {
    if (req.orgRole === 'OWNER') throw new DomainError('The owner can’t leave the business account. Hand it over to someone first.', 409);
    await transaction(prisma, async (tx) => {
      await teamMembers.withdrawInvitationsBy(tx, { kind: 'business', teamId: req.organizationId, userId: req.user.id, actorId: req.user.id });
      await tx.organizationMember.delete({ where: { organizationId_userId: { organizationId: req.organizationId, userId: req.user.id } } });
      await tx.session.updateMany({ where: { userId: req.user.id, activeOrganizationId: req.organizationId }, data: { activeOrganizationId: null } });
      await audit(tx, { actorId: req.user.id, action: 'organization.member-left', entityType: 'organization', entityId: req.organizationId });
    });
    res.json({ ok: true });
  });
  app.patch('/api/business/members/:userId', requireBusiness('team.manage'), async (req, res) => {
    const input = z.object({ role: memberRole, orderLimitPaise: limit, monthlyLimitPaise: limit }).partial().refine((x) => Object.keys(x).length, 'Nothing to change').parse(req.body);
    const userId = uuid.parse(req.params.userId);
    if (userId === req.user.id) throw new DomainError('You can’t change your own role or limits', 409);
    await transaction(prisma, async (tx) => {
      const where = { organizationId_userId: { organizationId: req.organizationId, userId } };
      await tx.$queryRaw`SELECT 1 AS ok FROM organization_members WHERE "organizationId" = ${req.organizationId}::uuid AND "userId" = ${userId}::uuid FOR UPDATE`;
      const row = await tx.organizationMember.findUnique({ where });
      if (!row || row.role === 'OWNER') throw new DomainError('Member not found', 404);
      const { role = row.role, ...limits } = input;
      assertMayManage(req.orgRole, row.role, role);
      await tx.organizationMember.update({ where, data: { role, ...limits } });
      const team = await teamName(tx, req.organizationId);
      const entry = { actorId: req.user.id, entityType: 'organization', entityId: req.organizationId };
      if (role !== row.role) {
        if (!orgCan(role, 'team.manage')) await teamMembers.withdrawInvitationsBy(tx, { kind: 'business', teamId: req.organizationId, userId, actorId: req.user.id });
        await audit(tx, { ...entry, action: 'organization.member-role', metadata: { userId, from: row.role, role } });
        await notify(tx, userId, { title: 'Your role changed', body: `You are now ${/^[AEIOU]/.test(orgRoles[role].name) ? 'an' : 'a'} ${orgRoles[role].name} at ${team}: ${orgRoles[role].description.toLowerCase()}.`, link: '/business' });
      }
      const changes = changed(limitsOf(row), limits);
      if (changes.length) {
        await audit(tx, { ...entry, action: 'organization.member-limits', metadata: { userId, changes } });
        await notify(tx, userId, { title: 'Your spending limit changed', body: `${req.user.name} changed how much you can spend for ${team}.`, link: '/business' });
      }
    });
    res.json({ ok: true });
  });
  /** What the team did, newest first (or as a CSV file): services/activity.js. */
  app.get('/api/business/activity', requireBusiness('activity.view'), async (req, res) => sendTeamActivity(req, res, prisma, { kind: 'business', teamId: req.organizationId }));
  /** Pauses a buyer or approver (they keep their role but can't open the business account until resumed), or resumes them. */
  const setPaused = async (req, res, paused) => {
    const userId = uuid.parse(req.params.userId);
    const m = await transaction(prisma, async (tx) => teamMembers.setPaused(tx, { kind: 'business', teamId: req.organizationId, teamName: await teamName(tx, req.organizationId), userId, actor: req.user, actorRole: req.orgRole, paused }));
    res.json({ ok: true, pausedAt: m.pausedAt });
  };
  app.post('/api/business/members/:userId/pause', requireBusiness('team.manage'), async (req, res) => setPaused(req, res, true));
  app.post('/api/business/members/:userId/resume', requireBusiness('team.manage'), async (req, res) => setPaused(req, res, false));
  app.delete('/api/business/members/:userId', requireBusiness('team.manage'), async (req, res) => {
    const userId = uuid.parse(req.params.userId);
    await transaction(prisma, async (tx) => teamMembers.remove(tx, { kind: 'business', teamId: req.organizationId, teamName: await teamName(tx, req.organizationId), userId, actor: req.user, actorRole: req.orgRole }));
    res.json({ ok: true });
  });
  app.patch('/api/business/settings', requireBusiness('policy.manage'), async (req, res) => {
    const { approvalThresholdPaise } = z.object({ approvalThresholdPaise: z.number().int().min(0).max(1_000_000_000) }).parse(req.body);
    const before = await prisma.businessApprovalPolicy.findUnique({ where: { organizationId: req.organizationId } });
    await prisma.businessApprovalPolicy.upsert({ where: { organizationId: req.organizationId }, create: { organizationId: req.organizationId, thresholdPaise: approvalThresholdPaise, updatedBy: req.user.id }, update: { thresholdPaise: approvalThresholdPaise, updatedBy: req.user.id } });
    await audit(prisma, { actorId: req.user.id, action: 'organization.threshold-updated', entityType: 'organization', entityId: req.organizationId, metadata: { approvalThresholdPaise, changes: changed({ approvalThresholdPaise: m(before?.thresholdPaise ?? 0) }, { approvalThresholdPaise }) } });
    res.json({ ok: true, approvalThresholdPaise });
  });

  app.get('/api/business/orders', requireBusiness('orders.view'), async (req, res) => {
    const paging = pageParams(req.query, { size: 20 });
    const where = { organizationId: req.organizationId };
    const [rows, total] = await Promise.all([
      prisma.order.findMany({ where, orderBy: { createdAt: 'desc' }, skip: paging.skip, take: paging.take, include: { items: true, user: { select: { id: true, name: true } } } }),
      prisma.order.count({ where }),
    ]);
    // Organisation history: amounts and status for everyone, but addresses only on orders you may open: your own and, for
    // the owner and Admins, those of people no longer on the team.
    const canOpen = await handles(prisma, req.organizationId, { userId: req.user.id, role: req.orgRole });
    res.json({ orders: rows.map((o) => ({ ...customerOrder(o), address: canOpen(o.userId) ? o.shippingAddress : null, placedBy: o.user.name, mine: o.userId === req.user.id, canOpen: canOpen(o.userId) })), total, page: paging.page, pages: Math.max(1, Math.ceil(total / paging.take)) });
  });
}
