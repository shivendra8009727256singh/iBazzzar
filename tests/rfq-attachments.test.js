// RFQ documents are private: the buying team and the sellers asked to quote can download them; nobody else can, and the
// public media link refuses them. Public images (products, reviews) keep working.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createContext } from './setup/context.js';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');

let ctx;
let owner;
let teammate;
let otherBiz;
let seller;
let otherSeller;
let rfqId;
let assetId;
beforeAll(async () => {
  ctx = await createContext();
  owner = await ctx.register('business');
  otherBiz = await ctx.register('business');
  teammate = await ctx.register();
  await ctx.approveAll();
  await owner.agent.post('/api/business/members').send({ email: teammate.email, role: 'BUYER' });
  await ctx.acceptInvitations(teammate);
  seller = await ctx.register();
  otherSeller = await ctx.register();
  const store = await ctx.prisma.sellerStore.findUnique({ where: { slug: 'the-everyday-collective' } });
  const other = await ctx.prisma.sellerStore.findUnique({ where: { slug: 'objects-and-spaces' } });
  await ctx.prisma.sellerMember.create({ data: { storeId: store.id, userId: seller.user.id, role: 'OWNER' } });
  await ctx.prisma.sellerMember.create({ data: { storeId: other.id, userId: otherSeller.user.id, role: 'OWNER' } });

  const up = await owner.agent.raw.post('/api/business/attachments').set('Origin', 'http://127.0.0.1:3000').set('Content-Type', 'application/pdf').set('X-File-Name', 'Specification sheet.pdf').send(PDF);
  expect(up.status).toBe(201);
  expect(up.body.attachment).not.toHaveProperty('url');
  assetId = up.body.attachment.id;
  const product = await ctx.prisma.catalogProduct.findUnique({ where: { slug: 'notebook-work-set' } });
  const rfq = await owner.agent.post('/api/business/rfqs').send({ title: 'Notebooks with our logo', deliveryPincode: '411002', notes: 'See the attached specification.', items: [{ catalogProductId: product.id, description: 'Notebook work set', quantity: 100 }], attachmentIds: [assetId] });
  expect(rfq.status).toBe(201);
  rfqId = rfq.body.rfq.id;
});
afterAll(async () => { await ctx?.close(); });

const businessUrl = () => `/api/business/rfqs/${rfqId}/attachments/${assetId}`;
const sellerUrl = () => `/api/seller/rfqs/${rfqId}/attachments/${assetId}`;

describe('RFQ documents', () => {
  it('the buying team downloads them through a private link', async () => {
    const detail = await owner.agent.get(`/api/business/rfqs/${rfqId}`);
    expect(detail.body.attachments).toEqual([expect.objectContaining({ id: assetId, name: 'Specification sheet.pdf', url: businessUrl() })]);
    for (const who of [owner, teammate]) {
      const res = await who.agent.raw.get(businessUrl()).buffer(true);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^application\/pdf/);
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="Specification sheet\.pdf"/);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(res.body, PDF)).toBe(0);
    }
  });

  it('a seller asked to quote can download them; another seller can’t', async () => {
    const list = await seller.agent.get('/api/seller/rfqs');
    const req = list.body.requests.find((r) => r.rfqId === rfqId);
    expect(req.attachments).toEqual([{ name: 'Specification sheet.pdf', url: sellerUrl() }]);
    expect((await seller.agent.get(sellerUrl())).status).toBe(200);
    expect((await otherSeller.agent.get(sellerUrl())).status).toBe(404);
  });

  it('nobody else gets them, and the public media link refuses them', async () => {
    expect((await otherBiz.agent.get(businessUrl())).status).toBe(404);
    expect((await (await ctx.register()).agent.get(businessUrl())).status).toBe(403);
    expect((await ctx.agent().get(businessUrl())).status).toBe(401);
    expect((await ctx.agent().get(sellerUrl())).status).toBe(401);
    const asset = await ctx.prisma.mediaAsset.findUnique({ where: { id: assetId } });
    expect(asset.url).toBe('private');
    expect((await request(ctx.app).get(`/api/media/${asset.storageKey}`)).status).toBe(404);
    // Another business can't attach this file to its own request to get at it.
    const product = await ctx.prisma.catalogProduct.findUnique({ where: { slug: 'notebook-work-set' } });
    const steal = await otherBiz.agent.post('/api/business/rfqs').send({ title: 'Borrowing a file', deliveryPincode: '411002', notes: 'Trying to attach a file that is not mine.', items: [{ catalogProductId: product.id, description: 'Notebook', quantity: 10 }], attachmentIds: [assetId] });
    expect(steal.status).toBe(403);
  });

  it('public images are still served by the media link', async () => {
    const key = '00000000-0000-4000-8000-00000000abcd.webp';
    ctx.files.set(key, Buffer.from('RIFF....WEBP'));
    await ctx.prisma.mediaAsset.create({ data: { ownerType: 'PLATFORM', uploadedBy: owner.user.id, storageKey: key, url: `/api/media/${key}`, mime: 'image/webp', bytes: 12 } });
    const res = await request(ctx.app).get(`/api/media/${key}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toMatch(/public/);
  });
});
