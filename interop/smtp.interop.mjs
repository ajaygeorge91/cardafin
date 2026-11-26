// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The production mailer (SmtpMailer, on nodemailer) in a real SMTP
// conversation, with a minimal SMTP server on a local socket standing in
// for the mail provider. Checks what actually goes over the wire: the
// envelope, the headers, and that the sign-in code arrives intact.
//
//   npm run test:interop

import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test from 'node:test';

import { SmtpMailer } from '../src/adapters/smtp/mailer.ts';

/** Just enough of RFC 5321 to accept one message and remember it. */
function fakeSmtp() {
  const received = [];
  const server = createServer((socket) => {
    let envelope = { from: '', to: [], data: '' };
    let inData = false;
    let buffer = '';
    socket.write('220 mail.example.test ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (true) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          envelope.data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          received.push(envelope);
          envelope = { from: '', to: [], data: '' };
          socket.write('250 2.0.0 queued\r\n');
          continue;
        }
        const eol = buffer.indexOf('\r\n');
        if (eol === -1) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') socket.write('250-mail.example.test\r\n250 8BITMIME\r\n');
        else if (verb === 'MAIL') { envelope.from = line; socket.write('250 2.1.0 ok\r\n'); }
        else if (verb === 'RCPT') { envelope.to.push(line); socket.write('250 2.1.5 ok\r\n'); }
        else if (verb === 'DATA') { inData = true; socket.write('354 go ahead\r\n'); }
        else if (verb === 'QUIT') { socket.end('221 bye\r\n'); return; }
        else socket.write('250 ok\r\n');
      }
    });
  });
  return { server, received };
}

test('a sign-in email goes out over SMTP with the right envelope, headers and code', async (t) => {
  const { server, received } = fakeSmtp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const mailer = new SmtpMailer({
    url: `smtp://127.0.0.1:${server.address().port}?ignoreTLS=true`,
    from: 'cardafin <no-reply@example.com>',
  });
  await mailer.send({
    to: 'ajay@example.com',
    subject: '481 092 is your cardafin sign-in code',
    text: 'Your cardafin sign-in code is 481 092.',
    html: '<p>Your cardafin sign-in code is <b>481 092</b>.</p>',
  });
  mailer.close();

  assert.equal(received.length, 1);
  const [mail] = received;
  assert.match(mail.from, /^MAIL FROM:<no-reply@example\.com>/);
  assert.deepEqual(mail.to.map((r) => r.replace(/\s.*$/, '')), ['RCPT']);
  assert.match(mail.to[0], /<ajay@example\.com>/);
  assert.match(mail.data, /^Subject: 481 092 is your cardafin sign-in code$/m);
  assert.match(mail.data, /^From: cardafin <no-reply@example\.com>$/m);
  assert.match(mail.data, /^To: ajay@example\.com$/m);
  assert.match(mail.data, /multipart\/alternative/);
  assert.match(mail.data, /Your cardafin sign-in code is 481 092\./);
});

test('a mail server that refuses the message is an error, not silence', async (t) => {
  const server = createServer((socket) => {
    socket.write('220 ready\r\n');
    socket.on('data', (chunk) => {
      const line = chunk.toString();
      if (/^EHLO/i.test(line)) socket.write('250 ok\r\n');
      else if (/^MAIL/i.test(line)) socket.write('550 5.7.1 sender rejected\r\n');
      else socket.write('250 ok\r\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const mailer = new SmtpMailer({ url: `smtp://127.0.0.1:${server.address().port}?ignoreTLS=true`, from: 'no-reply@example.com' });
  await assert.rejects(mailer.send({ to: 'ajay@example.com', subject: 'x', text: 'x' }), /sender rejected|550/);
  mailer.close();
});
