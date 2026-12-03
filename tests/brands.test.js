// Brand logo and description: staff with catalogue rights upload a logo and write a description, change or remove
// them later, and the storefront's brand list carries both. Logos must be uploaded here, never outside links.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import sharp from 'sharp';
import { createContext } from './setup/context.js';

let ctx;
let ops;
let brand; // a demo brand that has products on sale, so it appears in the public list
let logo;
beforeAll(async () => {
  ctx = await createContext();
  ops = await ctx.staff('OPERATIONS');
  brand = await ctx.prisma.brand.findFirst({ where: { products: { some: { status: 'APPROVED' } } } });
  logo = await sharp({ create: { width: 240, height: 240, channels: 4, background: { r: 23, g: 75, b: 55, alpha: 1 } } }).png().toBuffer();
});
afterAll(async () => { await ctx?.close(); });

const uploadLogo = (agent, data = logo, type = 'image/png') => agent.raw.post('/api/admin/brands/logo').set('Origin', 'http://127.0.0.1:3000').set('Content-Type', type).set('X-File-Name', 'logo.png').send(data);
const publicBrand = async (slug) => (await request(ctx.app).get('/api/brands')).body.brands.find((b) => b.slug === slug);

describe('brand logo and description', () => {
  it('uploads a logo, adds a description, and the storefront shows both', async () => {
    const up = await uploadLogo(ops.agent);
    expect(up.status).toBe(201);
    expect(up.body.url).toMatch(/^\/api\/media\/[0-9a-f-]{36}\.webp$/);
    expect((await request(ctx.app).get(up.body.url)).status).toBe(200);
    const saved = await ops.agent.patch(`/api/admin/brands/${brand.id}`).send({ logoUrl: up.body.url, description: '  Handwoven home textiles from Karnataka.  ' });
    expect(saved.status).toBe(200);
    expect(await publicBrand(brand.slug)).toMatchObject({ logoUrl: up.body.url, description: 'Handwoven home textiles from Karnataka.' });
    const listed = (await ops.agent.get(`/api/admin/brands?q=${encodeURIComponent(brand.name)}`)).body.brands[0];
    expect(listed).toMatchObject({ logoUrl: up.body.url, description: 'Handwoven home textiles from Karnataka.' });
  });

  it('changes and removes them later', async () => {
    const next = (await uploadLogo(ops.agent)).body.url;
    await ops.agent.patch(`/api/admin/brands/${brand.id}`).send({ logoUrl: next, description: 'Updated introduction.' });
    expect(await publicBrand(brand.slug)).toMatchObject({ logoUrl: next, description: 'Updated introduction.' });
    expect((await ops.agent.patch(`/api/admin/brands/${brand.id}`).send({ logoUrl: null, description: '' })).status).toBe(200);
    expect(await publicBrand(brand.slug)).toMatchObject({ logoUrl: null, description: null });
  });

  it('a new brand can be created with a logo and description', async () => {
    const url = (await uploadLogo(ops.agent)).body.url;
    const res = await ops.agent.post('/api/admin/brands').send({ name: 'Monsoon Mills', verified: false, description: 'Cotton bedding.', logoUrl: url });
    expect(res.status).toBe(201);
    expect(res.body.brand).toMatchObject({ name: 'Monsoon Mills', slug: 'monsoon-mills', description: 'Cotton bedding.', logoUrl: url });
  });

  it('refuses outside links, other kinds of upload, long descriptions and bad files', async () => {
    expect((await ops.agent.patch(`/api/admin/brands/${brand.id}`).send({ logoUrl: 'https://tracker.example/pixel.png' })).status).toBe(400);
    await ctx.prisma.mediaAsset.create({ data: { ownerType: 'REVIEW', uploadedBy: ops.user.id, storageKey: '00000000-0000-4000-8000-0000000000aa.webp', url: '/api/media/00000000-0000-4000-8000-0000000000aa.webp', mime: 'image/webp', bytes: 10 } });
    expect((await ops.agent.patch(`/api/admin/brands/${brand.id}`).send({ logoUrl: '/api/media/00000000-0000-4000-8000-0000000000aa.webp' })).status).toBe(400);
    expect((await ops.agent.patch(`/api/admin/brands/${brand.id}`).send({ description: 'x'.repeat(501) })).status).toBe(400);
    expect((await uploadLogo(ops.agent, Buffer.from('not an image at all'))).status).toBe(415);
    const tiny = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#fff' } }).png().toBuffer();
    expect((await uploadLogo(ops.agent, tiny)).status).toBe(400);
  });

  it('only staff with catalogue rights can upload or change brands', async () => {
    const finance = await ctx.staff('FINANCE');
    expect((await uploadLogo(finance.agent)).status).toBe(403);
    expect((await finance.agent.patch(`/api/admin/brands/${brand.id}`).send({ description: 'Not mine to change' })).status).toBe(403);
    const shopper = await ctx.register();
    expect((await uploadLogo(shopper.agent)).status).toBe(403);
  });
});
