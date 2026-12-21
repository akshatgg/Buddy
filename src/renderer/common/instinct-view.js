'use strict';
/* global module */
/* exported instinctView */

/**
 * What Settings → Instinct shows for the status main gives it (src/main/instinct.js status(), through 'instinct:status'):
 * three rows in the order of the steps, each with a badge, a line under its title, and a button when there is something
 * to click. The Settings page loads this as a script; the unit tests require it.
 *
 *   { available, ready, rows: [{ key: 'chat' | 'sending' | 'reading', ok, badge, line, button: null | { label, action } }] }
 *
 * `action` is what the page does: 'open-site' (instinct.com), 'allow' (macOS asks if Buddy may control Messages) or
 * 'open-disk' (System Settings, Full Disk Access).
 */
function instinctView(status) {
  if (!status || status.available !== true) return { available: false, ready: false, rows: [] };
  const reading = status.reading === true;
  const chat = status.chat === true;
  const sending = ['allowed', 'denied'].includes(status.sending) ? status.sending : 'unknown';

  const chatRow = { key: 'chat', ok: chat, badge: chat ? 'Found' : 'Not found yet', line: "Instinct's chat is in Messages on this Mac.", button: null };
  if (!chat && reading) {
    chatRow.line = 'Sign up at instinct.com and text Instinct once from Messages on this Mac.';
    chatRow.button = { label: 'Open instinct.com', action: 'open-site' };
  } else if (!chat) {
    chatRow.line = "Buddy can't look in Messages until it can read it (step 3).";
  }

  const sendingRow = { key: 'sending', ok: sending === 'allowed', badge: 'Allowed', line: 'Buddy can send what you say to Instinct through Messages.', button: null };
  if (sending === 'unknown') {
    Object.assign(sendingRow, { badge: 'Not checked yet', line: 'Click Allow. Your Mac asks once if Buddy may control Messages.', button: { label: 'Allow', action: 'allow' } });
  } else if (sending === 'denied') {
    Object.assign(sendingRow, { badge: 'Not allowed yet', line: 'Turn on Messages for Buddy under Automation in System Settings, then check again.', button: { label: 'Allow', action: 'allow' } });
  }

  const readingRow = { key: 'reading', ok: reading, badge: 'Allowed', line: "Buddy can read Instinct's answers.", button: null };
  if (!reading) {
    Object.assign(readingRow, {
      badge: 'Not allowed yet',
      line: 'Turn on Buddy under Full Disk Access, then open Buddy again.',
      button: { label: 'Open System Settings', action: 'open-disk' },
    });
  }

  const rows = [chatRow, sendingRow, readingRow];
  return { available: true, ready: rows.every((r) => r.ok), rows };
}

if (typeof module !== 'undefined') module.exports = instinctView;
