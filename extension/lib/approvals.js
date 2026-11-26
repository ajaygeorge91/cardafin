// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Requests waiting for the person: connect, signTx, signData, cardafinLogin.
// A queue, shown one at a time: the first gets a window (`openWindow(id)` ->
// windowId, which the background implements as ui/approve.html?id=… in a
// 360 × 620 popup); when it is settled the next one opens.
//
// request(fields, onApprove) returns a promise for what onApprove(password)
// returns. Approving runs onApprove — it checks the password, signs, records
// the connection — and if it throws (BAD_PASSWORD), the error goes back to the
// approve page and the request stays open for another try. Rejecting, or
// closing the window, rejects the promise with Declined.

import { fail } from './storage.js';

export class Declined extends Error {
  constructor(message = 'the person declined') {
    super(message);
    this.name = 'Declined';
    this.declined = true;
  }
}

const publicView = ({ id, origin, kind, network, account, summary }) => structuredClone({ id, origin, kind, network, account, summary });

export function createApprovals({ openWindow = async () => undefined, closeWindow = async () => {}, newId = () => globalThis.crypto.randomUUID() } = {}) {
  const queue = []; // entries in arrival order; queue[0] is the one showing
  const byId = new Map();

  async function showNext() {
    const head = queue[0];
    if (!head || head.shown) return;
    head.shown = true;
    try {
      head.windowId = await openWindow(head.id);
    } catch {
      settle(head, { error: new Declined('the approval window could not open') });
    }
  }

  function settle(entry, outcome) {
    if (entry.settled) return;
    entry.settled = true;
    byId.delete(entry.id);
    const i = queue.indexOf(entry);
    if (i >= 0) queue.splice(i, 1);
    if ('error' in outcome) entry.reject(outcome.error);
    else entry.resolve(outcome.value);
    if (outcome.close && entry.windowId !== undefined) Promise.resolve(closeWindow(entry.windowId)).catch(() => {});
    void showNext();
  }

  return {
    /** Queue a request. Resolves to onApprove's result; rejects with Declined. */
    request(fields, onApprove) {
      const id = newId();
      return new Promise((resolve, reject) => {
        const entry = { ...fields, id, onApprove, resolve, reject, shown: false, settled: false, busy: false, windowId: undefined };
        queue.push(entry);
        byId.set(id, entry);
        void showNext();
      });
    },

    /** What the approve page shows. Never carries anything secret. */
    current(id) {
      const entry = byId.get(id);
      if (!entry) throw fail('NOT_FOUND', 'this request is no longer waiting');
      return publicView(entry);
    },

    /** The person's answer. Approve errors (a wrong password) go back to the page; the request stays. */
    async resolve(id, { approve, password } = {}) {
      const entry = byId.get(id);
      if (!entry) throw fail('NOT_FOUND', 'this request is no longer waiting');
      if (!approve) {
        settle(entry, { error: new Declined(), close: true });
        return {};
      }
      if (entry.busy) throw fail('INVALID', 'this request is already being approved');
      entry.busy = true;
      try {
        const value = await entry.onApprove(password);
        settle(entry, { value, close: true });
        return {};
      } catch (error) {
        if (error?.declined) {
          settle(entry, { error, close: true });
          return {};
        }
        // A wrong (or missing) password: the page asks again. Anything else ends the request.
        if (error?.code !== 'BAD_PASSWORD' && !(error?.code === 'INVALID' && !password)) {
          settle(entry, { error, close: true });
        }
        throw error;
      } finally {
        entry.busy = false;
      }
    },

    /** The window closed: a reject, unless the request was already settled. */
    windowClosed(windowId) {
      for (const entry of [...queue]) {
        if (entry.windowId === windowId && !entry.busy) settle(entry, { error: new Declined('the approval window was closed') });
      }
    },

    /** Reject everything waiting (e.g. on lock-down). */
    rejectAll(reason = 'cancelled') {
      for (const entry of [...queue]) settle(entry, { error: new Declined(reason), close: true });
    },

    pending: () => queue.map(publicView),
  };
}
