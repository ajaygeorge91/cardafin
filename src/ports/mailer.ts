// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Sending email. Sign-in codes are the first use, communication with the
// person behind a profile the lasting one.
//
// In tests and the dev console the adapter is a test inbox the console
// shows; in production it is SMTP. Nothing that sends a code may log it.

export type OutgoingEmail = {
  to: string;
  subject: string;
  /** Plain text, always. */
  text: string;
  html?: string;
};

export interface Mailer {
  /** Resolves once the message is accepted for delivery; rejects if it was not. */
  send(email: OutgoingEmail): Promise<void>;
}
