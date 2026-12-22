// Instinct's logo, circling the top of the buddy's head while Instinct works on a request, as the dizzy stars do.
// It is one round badge in the symbols' container (symbols.js createSymbols: the class buddy-symbols and the variables
// --head-x, --head-y and --head-w, which size and place it), beside them, not among them: symbols.play() and stop()
// never take it away. It follows the stars' ring (RING) on keyframes of its own (buddy-instinct-orbit, instinct-orbit.css:
// the logo stays upright), once in ORBIT_TURN seconds; instinct-orbit.css gives it its look and keeps it still for reduced
// motion. Hidden (display none) it runs no animation: that is when Instinct is not working, and while the page is paused.

import { RING } from './symbols.js';

/** One turn round the ring, in seconds: the animation-duration of .buddy-instinct in instinct-orbit.css. */
export const ORBIT_TURN = 2.4;

/**
 * The badge in `root`. set(working) shows or hides it (only `true` shows); pause(paused) hides it while the page is
 * paused and shows it again after, if Instinct is working.
 */
export function createInstinctOrbit(root) {
  const doc = root.ownerDocument;
  const el = doc.createElement('span');
  el.className = 'buddy-instinct';
  el.setAttribute('aria-hidden', 'true');
  // Where the ring starts, which is where the keyframes begin and where reduced motion leaves it.
  el.style.setProperty('--x', String(RING.a));
  el.style.setProperty('--y', String(RING.y));
  const img = doc.createElement('img');
  img.src = '../common/instinct-logo.png';
  img.alt = '';
  el.append(img);
  root.append(el);

  let working = false;
  let paused = false;
  const render = () => {
    el.style.display = working && !paused ? '' : 'none';
  };
  render();

  return {
    set(on) {
      working = on === true;
      render();
    },
    pause(on) {
      paused = on === true;
      render();
    },
  };
}
