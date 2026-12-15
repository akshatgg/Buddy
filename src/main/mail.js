'use strict';

/**
 * Starts a new mail draft in the person's mail app: Gmail in the browser when a browser handles `mailto:` (the common
 * Mac setup), or a `mailto:` link for Mail, Outlook, Spark and the rest. Never sends anything.
 */

const MAX_URL = 6000;
const BROWSERS = ['chrome', 'chromium', 'safari', 'firefox', 'arc', 'brave', 'edge', 'opera', 'vivaldi'];

/** Whether `name` (the default handler for mailto:) is a web browser or unknown/empty. */
function isBrowser(name) {
  const lower = String(name || '').trim().toLowerCase();
  return !lower || BROWSERS.some((b) => lower.includes(b));
}

/** Build the Gmail compose URL or mailto: URL for a mail draft, leaving out empty parameters. */
function mailUrl({ to = '', subject = '', text = '' } = {}, browser = true) {
  const cleanTo = String(to || '').trim();
  const cleanSubject = String(subject || '').trim();
  const cleanBody = String(text || '').trim();
  if (browser) {
    const params = ['view=cm', 'fs=1'];
    if (cleanTo) params.push(`to=${encodeURIComponent(cleanTo)}`);
    if (cleanSubject) params.push(`su=${encodeURIComponent(cleanSubject)}`);
    if (cleanBody) params.push(`body=${encodeURIComponent(cleanBody)}`);
    return `https://mail.google.com/mail/?${params.join('&')}`;
  }
  const params = [];
  if (cleanSubject) params.push(`subject=${encodeURIComponent(cleanSubject)}`);
  if (cleanBody) params.push(`body=${encodeURIComponent(cleanBody.replace(/\r\n|\r|\n/g, '\r\n'))}`);
  const query = params.length ? `?${params.join('&')}` : '';
  return `mailto:${cleanTo ? encodeURIComponent(cleanTo) : ''}${query}`;
}

/** Open a mail draft using `openUrl`; falls back to omitting the body if the URL exceeds 6000 characters. */
function createMail({ openUrl, handler = () => '' }) {
  async function start({ to = '', subject = '', text = '' } = {}) {
    let browser;
    try {
      browser = isBrowser(handler());
    } catch {
      browser = true;
    }
    let url = mailUrl({ to, subject, text }, browser);
    let bodyLeftOut = false;
    if (url.length > MAX_URL && String(text || '').trim()) {
      url = mailUrl({ to, subject, text: '' }, browser);
      bodyLeftOut = true;
    }
    try {
      await openUrl(url);
      return { ok: true, bodyLeftOut };
    } catch {
      return { ok: false };
    }
  }

  return { start };
}

module.exports = { createMail, mailUrl, isBrowser, MAX_URL };
