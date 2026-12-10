import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import sharp from 'sharp';
import { createContext } from './setup/context.js';

let ctx;
let jpeg;
let admin;
const upload = (agent, buffer = jpeg, type = 'image/jpeg') => agent.raw.post('/api/auth/avatar').set('Origin', ctx.config.origin).set('Content-Type', type).send(buffer);
const keyOf = (url) => url.split('/').pop();

beforeAll(async () => {
  ctx = await createContext({ demo: false });
  jpeg = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#3a7' } }).jpeg().toBuffer();
  admin = await ctx.admin();
});
afterAll(async () => { await ctx?.close(); });

describe('Profile photo', () => {
  it('is optional, stored as a 512 × 512 WebP and shown on the session', async () => {
    const { agent, user } = await ctx.register();
    expect(user.avatarUrl).toBeNull();

    const res = await upload(agent);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.avatarUrl).toMatch(/^\/api\/media\/[0-9a-f-]{36}\.webp$/);
    const stored = ctx.files.get(keyOf(res.body.avatarUrl));
    const meta = await sharp(stored).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 512, 512]);
    expect((await agent.get('/api/auth/me')).body.user.avatarUrl).toBe(res.body.avatarUrl);
    expect((await ctx.agent().get(res.body.avatarUrl)).status).toBe(200);
  });

  it('changing the photo replaces the old file; removing it goes back to initials', async () => {
    const { agent, user } = await ctx.register();
    const first = (await upload(agent)).body.avatarUrl;
    const second = (await upload(agent, await sharp(jpeg).png().toBuffer(), 'image/png')).body.avatarUrl;
    expect(second).not.toBe(first);
    expect(ctx.files.has(keyOf(first))).toBe(false);
    expect(await ctx.prisma.mediaAsset.count({ where: { ownerType: 'AVATAR', uploadedBy: user.id } })).toBe(1);

    const removed = await agent.delete('/api/auth/avatar');
    expect(removed.status).toBe(200);
    expect(ctx.files.has(keyOf(second))).toBe(false);
    expect((await agent.get('/api/auth/me')).body.user.avatarUrl).toBeNull();
    expect(await ctx.prisma.mediaAsset.count({ where: { ownerType: 'AVATAR', uploadedBy: user.id } })).toBe(0);
  });

  it('two quick uploads keep exactly one photo', async () => {
    const { agent, user } = await ctx.register();
    const [a, b] = await Promise.all([upload(agent), upload(agent)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const assets = await ctx.prisma.mediaAsset.findMany({ where: { ownerType: 'AVATAR', uploadedBy: user.id } });
    expect(assets).toHaveLength(1);
    expect((await ctx.prisma.user.findUnique({ where: { id: user.id } })).avatarUrl).toBe(assets[0].url);
  });

  it('refuses signed-out uploads, non-images, disguised files and tiny pictures', async () => {
    const anon = ctx.agent();
    expect((await anon.raw.post('/api/auth/avatar').set('Origin', ctx.config.origin).set('Content-Type', 'image/jpeg').send(jpeg)).status).toBe(401);
    const { agent } = await ctx.register();
    expect((await upload(agent, Buffer.from('<svg onload=alert(1)>'), 'image/png')).status).toBe(415);
    expect((await upload(agent, Buffer.from('%PDF-1.4 hello'), 'image/jpeg')).status).toBe(415);
    const tiny = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#000' } }).png().toBuffer();
    const small = await upload(agent, tiny, 'image/png');
    expect(small.status).toBe(400);
    expect(small.body.error).toMatch(/at least 96/);
  });

  it('sellers, business buyers and staff can set one too', async () => {
    for (const kind of ['seller', 'business']) {
      const { agent } = await ctx.register(kind);
      expect((await upload(agent)).status).toBe(201);
    }
    const res = await upload(admin.agent);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const named = await admin.agent.patch('/api/auth/profile').send({ name: 'Founder Rao' });
    expect(named.body.user).toMatchObject({ name: 'Founder Rao', avatarUrl: res.body.avatarUrl });
  });

  it('is removed with the account', async () => {
    const { agent, user } = await ctx.register();
    const url = (await upload(agent)).body.avatarUrl;
    const del = await agent.post('/api/account/delete').send({ password: 'Correct horse battery 9', confirm: 'DELETE' });
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(ctx.files.has(keyOf(url))).toBe(false);
    expect((await ctx.prisma.user.findUnique({ where: { id: user.id } })).avatarUrl).toBeNull();
  });

  it('staff can take down an unsuitable photo from the media library; the person is told why', async () => {
    const { agent, user } = await ctx.register();
    const url = (await upload(agent)).body.avatarUrl;
    const asset = await ctx.prisma.mediaAsset.findFirst({ where: { url } });
    const res = await admin.agent.delete(`/api/admin/media/${asset.id}`).send({ reason: 'Profile photos must show a person, not an advert.' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await agent.get('/api/auth/me')).body.user.avatarUrl).toBeNull();
    expect(ctx.files.has(keyOf(url))).toBe(false);
    const note = await ctx.prisma.notification.findFirst({ where: { userId: user.id, title: 'Your profile photo was removed' } });
    expect(note?.body).toMatch(/advert/);
  });
});
