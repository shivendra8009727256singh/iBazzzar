// Email delivery adapter.
// - console: development only; messages are logged so links can be clicked locally. Never reports "delivered".
// - smtp:    any SMTP provider (SES, Postmark, Zoho, Gmail Workspace) via SMTP_URL.
// - file:    development and browser tests only; each email is appended as a JSON line to MAIL_FILE.
// - none:    email is switched off; flows that need email return a clear "not available" error.
export async function createMailer(mail, logger) {
  if (mail.provider === 'smtp') {
    const { default: nodemailer } = await import('nodemailer');
    const transport = nodemailer.createTransport(mail.smtpUrl);
    return {
      configured: true,
      provider: 'smtp',
      async send({ to, subject, text, html }) {
        const info = await transport.sendMail({ from: mail.from, to, subject, text, html });
        return { delivered: true, id: info.messageId };
      },
    };
  }
  if (mail.provider === 'file') {
    const fs = await import('node:fs');
    const path = await import('node:path');
    fs.mkdirSync(path.dirname(mail.file), { recursive: true });
    return {
      configured: true,
      provider: 'file',
      async send({ to, subject, text, html }) {
        fs.appendFileSync(mail.file, `${JSON.stringify({ to, subject, text, html, at: new Date().toISOString() })}
`);
        return { delivered: false, logged: true };
      },
    };
  }
  if (mail.provider === 'console') {
    return {
      configured: true,
      provider: 'console',
      async send({ to, subject, text }) {
        logger?.warn({ to, subject, text }, 'DEV MAILER: email not sent, logged instead');
        return { delivered: false, logged: true };
      },
    };
  }
  return {
    configured: false,
    provider: 'none',
    async send() {
      throw Object.assign(new Error('Email delivery is not configured'), { status: 503 });
    },
  };
}

/** Minimal branded HTML wrapper for transactional emails. */
export function emailHtml({ heading, body, actionLabel, actionUrl }) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  return `<!doctype html><html><body style="margin:0;background:#F8F4E8;font-family:Arial,sans-serif;color:#14251B">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:12px;border:1px solid #DFE4DA">
<tr><td style="background:#092C20;color:#E7BE67;padding:20px 28px;font-size:20px;font-weight:bold;border-radius:12px 12px 0 0">iBazzzar</td></tr>
<tr><td style="padding:28px"><h1 style="font-size:20px;margin:0 0 12px">${esc(heading)}</h1><p style="font-size:15px;line-height:1.6;margin:0 0 20px">${esc(body)}</p>
${actionUrl ? `<a href="${esc(actionUrl)}" style="display:inline-block;background:#092C20;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold">${esc(actionLabel)}</a>` : ''}
<p style="font-size:12px;color:#66766D;margin:24px 0 0">If you didn’t expect this email, you can ignore it.</p></td></tr></table></td></tr></table></body></html>`;
}

/**
 * The sign-in code email for the Admin and staff: the 6-digit code large and easy to copy, how long it lasts, where the
 * sign-in came from, and a clear "never share it" warning. Returns { subject, text, html }.
 */
export function signInCodeEmail({ name, code, minutes, device, ip, when, console: consoleName = 'Admin console' }) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const digits = String(code).split('').map((d) => `<td style="width:44px;height:56px;background:#F8F4E8;border:1px solid #DFE4DA;border-radius:10px;text-align:center;font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:bold;color:#092C20">${esc(d)}</td>`).join('<td style="width:8px"></td>');
  const details = [['Signing in to', consoleName], ['Device', device], ['Time', `${when} IST`], ...(ip ? [['IP address', ip]] : [])]
    .map(([k, v]) => `<tr><td style="padding:6px 0;color:#66766D;font-size:13px;width:120px">${esc(k)}</td><td style="padding:6px 0;font-size:13px;color:#14251B;font-weight:bold">${esc(v)}</td></tr>`).join('');
  const subject = `${code} is your IBazzzar sign-in code`;
  const text = [
    `Hi ${name},`, '',
    `Your IBazzzar sign-in code is: ${code}`, '',
    `It works once, for ${minutes} minutes.`,
    `Signing in to: ${consoleName}`, `Device: ${device}`, `Time: ${when} IST`, ...(ip ? [`IP address: ${ip}`] : []), '',
    'IBazzzar will never ask you for this code by phone, chat or email. Don’t share it with anyone.',
    'If you didn’t try to sign in, someone has your password: change it now and tell the IBazzzar team.',
  ].join('\n');
  const html = `<!doctype html><html><head><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"></head>
<body style="margin:0;padding:0;background:#F8F4E8;font-family:Arial,Helvetica,sans-serif;color:#14251B">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">Your sign-in code is ${esc(code)}. It works for ${minutes} minutes.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:14px;border:1px solid #DFE4DA;overflow:hidden">
<tr><td style="background:#092C20;padding:22px 28px">
  <span style="font-size:22px;font-weight:bold;color:#E7BE67;letter-spacing:0.5px">iBazzzar</span>
  <span style="float:right;margin-top:4px;font-size:11px;font-weight:bold;letter-spacing:1.5px;color:#092C20;background:#E7BE67;border-radius:20px;padding:4px 10px">SECURE SIGN-IN</span>
</td></tr>
<tr><td style="padding:32px 28px 8px">
  <h1 style="font-size:22px;line-height:1.3;margin:0 0 10px;color:#092C20">Your sign-in code</h1>
  <p style="font-size:15px;line-height:1.6;margin:0 0 24px;color:#14251B">Hi ${esc(name)}, enter this code on the IBazzzar sign-in page to finish signing in.</p>
  <table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto"><tr>${digits}</tr></table>
  <p style="text-align:center;font-size:13px;color:#66766D;margin:14px 0 28px">Works once, for <strong style="color:#14251B">${minutes} minutes</strong>.</p>
</td></tr>
<tr><td style="padding:0 28px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #DFE4DA;border-bottom:1px solid #DFE4DA;padding:10px 0">${details}</table>
</td></tr>
<tr><td style="padding:22px 28px 8px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFF6E0;border:1px solid #F0D9A0;border-radius:10px"><tr><td style="padding:14px 16px;font-size:13px;line-height:1.6;color:#5C4210">
    <strong>Never share this code.</strong> IBazzzar will never ask for it by phone, chat or email.<br>
    Didn’t try to sign in? Someone has your password: change it now and tell the IBazzzar team.
  </td></tr></table>
</td></tr>
<tr><td style="padding:20px 28px 28px;font-size:12px;color:#66766D;line-height:1.6">This is an automatic security email from IBazzzar. You get one every time your account signs in to the ${esc(consoleName)}.</td></tr>
</table>
<p style="font-size:11px;color:#8A968F;margin:16px 0 0">© IBazzzar · Intelligent Digital Mall</p>
</td></tr></table></body></html>`;
  return { subject, text, html };
}
