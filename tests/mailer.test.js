// The SMTP mailer against a real (local) SMTP conversation: the SMTP_URL is parsed correctly — including a user name
// that is an email address and a password with special characters — it logs in, and the whole message arrives.
// Also sends through the email outbox the way the API does.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import net from 'node:net';
import { createMailer } from '../apps/api/src/integrations/mailer.js';
import { dispatchEmails } from '../apps/api/src/lib/email.js';
import { createContext } from './setup/context.js';

/** A minimal SMTP server: EHLO, AUTH PLAIN/LOGIN, MAIL, RCPT, DATA, QUIT. Records what it receives. */
function smtpSink() {
  const received = [];
  const server = net.createServer((socket) => {
    const session = { auth: null, from: null, to: [], data: '' };
    let mode = 'cmd';
    let buffer = '';
    const say = (line) => socket.write(`${line}\r\n`);
    say('220 sink.test ESMTP');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (true) {
        if (mode === 'data') {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          session.data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          received.push({ ...session, to: [...session.to] });
          session.to = [];
          mode = 'cmd';
          say('250 2.0.0 queued as SINK1');
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl === -1) return;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        if (mode === 'login-user') { session.auth = { user: Buffer.from(line, 'base64').toString() }; mode = 'login-pass'; say('334 UGFzc3dvcmQ6'); continue; }
        if (mode === 'login-pass') { session.auth.pass = Buffer.from(line, 'base64').toString(); mode = 'cmd'; say('235 2.7.0 Authenticated'); continue; }
        const [verb, ...rest] = line.split(' ');
        switch (verb.toUpperCase()) {
          case 'EHLO': socket.write('250-sink.test\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n'); break;
          case 'HELO': say('250 sink.test'); break;
          case 'AUTH':
            if (rest[0].toUpperCase() === 'PLAIN') {
              const [, user, pass] = Buffer.from(rest[1], 'base64').toString().split('\u0000');
              session.auth = { user, pass };
              say('235 2.7.0 Authenticated');
            } else { mode = 'login-user'; say('334 VXNlcm5hbWU6'); }
            break;
          case 'MAIL': session.from = line.match(/<([^>]*)>/)[1]; say('250 OK'); break;
          case 'RCPT': session.to.push(line.match(/<([^>]*)>/)[1]); say('250 OK'); break;
          case 'DATA': mode = 'data'; say('354 End data with <CR><LF>.<CR><LF>'); break;
          case 'RSET': say('250 OK'); break;
          case 'QUIT': say('221 Bye'); socket.end(); break;
          default: say('502 Not implemented');
        }
      }
    });
    socket.on('error', () => {});
  });
  return { server, received };
}

let sink;
let port;
beforeAll(async () => {
  sink = smtpSink();
  await new Promise((resolve) => sink.server.listen(0, '127.0.0.1', resolve));
  port = sink.server.address().port;
});
afterAll(async () => { await new Promise((resolve) => sink.server.close(resolve)); });

// Brevo/SES-style credentials: the user name is an email address, the password has ':' '@' and '/'.
const smtpUrl = () => `smtp://${encodeURIComponent('relay-user@ibazzzar.com')}:${encodeURIComponent('p@ss:w/rd-9')}@127.0.0.1:${port}`;

describe('SMTP mailer', () => {
  it('parses SMTP_URL, logs in and delivers the whole message', async () => {
    const mailer = await createMailer({ provider: 'smtp', smtpUrl: smtpUrl(), from: 'IBazzzar <no-reply@ibazzzar.com>' });
    const result = await mailer.send({ to: 'asha@example.test', subject: 'Order IBZ-2026-12-000001 confirmed', text: 'Thanks for your order.', html: '<p>Thanks for your <strong>order</strong>.</p>' });
    expect(result.delivered).toBe(true);
    expect(result.id).toMatch(/@/);
    const msg = sink.received.at(-1);
    expect(msg.auth).toEqual({ user: 'relay-user@ibazzzar.com', pass: 'p@ss:w/rd-9' });
    expect(msg.from).toBe('no-reply@ibazzzar.com');
    expect(msg.to).toEqual(['asha@example.test']);
    expect(msg.data).toMatch(/^Subject: Order IBZ-2026-12-000001 confirmed$/m);
    expect(msg.data).toMatch(/^From: IBazzzar <no-reply@ibazzzar.com>$/m);
    expect(msg.data).toContain('multipart/alternative');
    expect(msg.data).toContain('Thanks for your order.');
  });

  it('reports a refused login as an error instead of claiming delivery', async () => {
    const refusing = net.createServer((s) => {
      s.write('220 no.test ESMTP\r\n');
      s.on('data', (d) => {
        const line = d.toString();
        if (/^EHLO/i.test(line)) s.write('250-no.test\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH/i.test(line)) s.write('535 5.7.8 Authentication failed\r\n');
        else if (/^QUIT/i.test(line)) s.end('221 Bye\r\n');
      });
      s.on('error', () => {});
    });
    await new Promise((resolve) => refusing.listen(0, '127.0.0.1', resolve));
    try {
      const mailer = await createMailer({ provider: 'smtp', smtpUrl: `smtp://u:wrong@127.0.0.1:${refusing.address().port}`, from: 'IBazzzar <no-reply@ibazzzar.com>' });
      await expect(mailer.send({ to: 'a@example.test', subject: 'x', text: 'y' })).rejects.toThrow();
    } finally {
      await new Promise((resolve) => refusing.close(resolve));
    }
  });

  it('the email outbox sends queued messages through SMTP and records them as sent', async () => {
    const ctx = await createContext({ demo: false });
    try {
      const mailer = await createMailer({ provider: 'smtp', smtpUrl: smtpUrl(), from: 'IBazzzar <no-reply@ibazzzar.com>' });
      const row = await ctx.prisma.emailOutbox.create({ data: { to: 'ravi@example.test', kind: 'test.outbox', subject: 'Your parcel is on its way', text: 'Track it from your account.', html: '<p>Track it from your account.</p>' } });
      const before = sink.received.length;
      const { sent, failed } = await dispatchEmails(ctx.prisma, mailer);
      expect({ sent, failed }).toEqual({ sent: 1, failed: 0 });
      expect(sink.received.length).toBe(before + 1);
      expect(sink.received.at(-1).to).toEqual(['ravi@example.test']);
      expect((await ctx.prisma.emailOutbox.findUnique({ where: { id: row.id } })).status).toBe('SENT');
    } finally {
      await ctx.close();
    }
  });
});
