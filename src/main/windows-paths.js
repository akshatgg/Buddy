'use strict';

/**
 * Where Windows' own programs are. A program started by its bare name is looked for in the folder it is started from
 * first, so a file named powershell.exe in the home folder would run instead of Windows' own: Buddy always starts these
 * by their full path under %SystemRoot%.
 */

const path = require('node:path');

const win = path.win32;
const FALLBACK_ROOT = 'C:\\Windows';

/** The Windows folder (%SystemRoot%, else %windir%, else C:\Windows). */
const systemRoot = (env = process.env) => env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR || FALLBACK_ROOT;

/** A program under the Windows folder: systemExe(env, 'System32', 'taskkill.exe'). */
const systemExe = (env, ...parts) => win.join(systemRoot(env), ...parts);

const powershellExe = (env) => systemExe(env, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const taskkillExe = (env) => systemExe(env, 'System32', 'taskkill.exe');
const regExe = (env) => systemExe(env, 'System32', 'reg.exe');

module.exports = { systemRoot, systemExe, powershellExe, taskkillExe, regExe };
