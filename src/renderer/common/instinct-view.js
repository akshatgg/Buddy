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
 * `status.problem` ('no_answer') is what the last Allow found when Messages did not answer; the status itself never has it.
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
    const line = status.problem === 'no_answer' // the last Allow got no answer from Messages: not a no from macOS
      ? "Messages didn't answer. Open Messages, check it's signed in, then press Allow again."
      : 'Click Allow. Your Mac asks once if Buddy may control Messages.';
    Object.assign(sendingRow, { badge: 'Not checked yet', line, button: { label: 'Allow', action: 'allow' } });
  } else if (sending === 'denied') {
    Object.assign(sendingRow, { badge: 'Not allowed yet', line: 'Turn on Messages for Buddy under Automation in System Settings, then press Check again.', button: { label: 'Allow', action: 'allow' } });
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

/**
 * What the "Check again" click does for the answer remembered: macOS cannot ask a second time, so after a 'denied' it runs Allow
 * again (which finds the okay the person has since turned on); any other time it only looks at the status.
 */
instinctView.checkAgainAllows = (sending) => sending === 'denied';

if (typeof module !== 'undefined') module.exports = instinctView;
