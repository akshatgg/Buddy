'use strict';

/**
 * Keeps Buddy's own windows out of the pictures a job takes (all-platforms spec §5.5): while a job runs on Windows,
 * every window of Buddy has content protection on (Windows' WDA_EXCLUDEFROMCAPTURE), so that neither the helper's
 * screenshots nor anything else that captures the screen shows the buddy, its bubble or the panel. The helper cannot do
 * this from outside, since only a window's own process may set it. A window made while a job runs is covered too.
 * The Mac needs none: its helper leaves Buddy's windows out by itself.
 */

function createShield({ app, BrowserWindow, platform = process.platform }) {
  if (platform !== 'win32') return { set() {}, active: () => false };
  let on = false;

  const apply = (win) => {
    try { if (!win.isDestroyed()) win.setContentProtection(on); } catch { /* a window that is going away */ }
  };
  app.on('browser-window-created', (_event, win) => { if (on) apply(win); });

  return {
    set(value) {
      on = value === true;
      for (const win of BrowserWindow.getAllWindows()) apply(win);
    },
    active: () => on,
  };
}

module.exports = { createShield };
