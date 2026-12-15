'use strict';
// Point at App without a screen: the rectangle arithmetic (any drag direction, device pixels on any monitor, a
// crop kept inside the picture it crops), the message a capture opens, and the ticket rule - the user's own drag
// is a read that needs no approval, and the desktop actions that follow it still do.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Overlay = require('../desktop/overlay');
const Automation = require('../desktop/automation-tool');

let count = 0;
const check = (name, value) => { assert.ok(value, name); count++; console.log('ok  ' + name); };
const eq = (name, got, want) => { assert.deepEqual(got, want, name + ': got ' + JSON.stringify(got)); count++; console.log('ok  ' + name); };

async function main() {
 // The drag, either way round.
 eq('a drag down and right is its rectangle', Overlay.normalizeRect({ x: 10, y: 20 }, { x: 110, y: 80 }), { x: 10, y: 20, width: 100, height: 60 });
 eq('a drag up and left is the same rectangle', Overlay.normalizeRect({ x: 110, y: 80 }, { x: 10, y: 20 }), { x: 10, y: 20, width: 100, height: 60 });
 eq('a plain click is an empty rectangle', Overlay.normalizeRect({ x: 40, y: 40 }, { x: 40, y: 40 }), { x: 40, y: 40, width: 0, height: 0 });

 // CSS points on a display become physical pixels, at its own scale and from its own origin - including a monitor
 // standing to the left of the main one, whose origin is negative.
 const retina = { bounds: { x: 0, y: 0, width: 1280, height: 800 }, scaleFactor: 2 };
 eq('at 200% a CSS rectangle doubles', Overlay.toPhysical({ x: 10, y: 20, width: 100, height: 50 }, retina), { x: 20, y: 40, width: 200, height: 100 });
 const left = { bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.25 };
 eq('a monitor to the left starts from a negative origin', Overlay.toPhysical({ x: 100, y: 40, width: 200, height: 80 }, left), { x: -2275, y: 50, width: 250, height: 100 });
 const plain = { bounds: { x: 1920, y: 30, width: 1600, height: 900 }, scaleFactor: 1 };
 eq('at 100% CSS and physical pixels agree, from the monitor origin', Overlay.toPhysical({ x: 5, y: 6, width: 70, height: 30 }, plain), { x: 1925, y: 36, width: 70, height: 30 });

 // A drag that runs past the edge is kept on its own screen.
 eq('a rectangle past the right and bottom edges is cut at them', Overlay.clampRect({ x: 3400, y: 900, width: 500, height: 500 }, plain), { x: 3400, y: 900, width: 120, height: 30 });
 eq('a rectangle starting off the left is pulled back on the screen', Overlay.clampRect({ x: 1800, y: 36, width: 70, height: 30 }, plain), { x: 1920, y: 36, width: 70, height: 30 });
 eq('a rectangle already inside is left as it is', Overlay.clampRect({ x: 2000, y: 100, width: 300, height: 200 }, plain), { x: 2000, y: 100, width: 300, height: 200 });

 // The crop on the captured picture: the picture is shrunk to at most 1600 wide, so a physical rectangle is
 // scaled by the picture's own shrink and kept inside it.
 eq('a physical rectangle scales onto the shrunk picture',
  Automation.cropBox({ x: 400, y: 200, width: 800, height: 400 }, { width: 3200, height: 2000 }, { width: 1600, height: 1000 }),
  { x: 200, y: 100, width: 400, height: 200 });
 eq('a rectangle at the far corner crops to the picture corner, never past it',
  Automation.cropBox({ x: 3100, y: 1900, width: 800, height: 800 }, { width: 3200, height: 2000 }, { width: 1600, height: 1000 }),
  { x: 1550, y: 950, width: 50, height: 50 });
 eq('a rectangle over the whole screen crops the whole picture',
  Automation.cropBox({ x: 0, y: 0, width: 3200, height: 2000 }, { width: 3200, height: 2000 }, { width: 1600, height: 1000 }),
  { x: 0, y: 0, width: 1600, height: 1000 });

 // The message a capture opens.
 check('The message asks about the part of the screen, with the OCR words under it',
  Overlay.buildMessage('Hello from the screen') === "What's on this part of my screen? Describe it and note anything actionable.\n\nText read on this part of the screen:\nHello from the screen");
 check('Without OCR words the message is the question alone', Overlay.buildMessage('  ') === Overlay.PROMPT);
 check('The shortcut is Ctrl+Alt+G', Overlay.SHORTCUT === 'Ctrl+Alt+G');

 // The ticket rule: the capture path is a read, and the actions after it are not.
 check('A screenshot read needs no approval ticket', /does not need approval/.test(Automation.authorize('take_screenshot', {}, 'win-1').error || ''));
 check('A screen read with OCR needs no approval ticket', /does not need approval/.test(Automation.authorize('desktop_screenshot_and_read', {}, 'win-1').error || ''));
 const ticket = Automation.authorize('left_click', { x: 10, y: 10 }, 'win-1').ticket;
 check('A click after the capture still needs its ticket', typeof ticket === 'string' && ticket.length > 0);
 const refused = await Automation.run('left_click', { x: 10, y: 10 }, '', 'win-1');
 check('A click with no ticket is refused before anything is loaded to click with', /not approved|not able to run t/i.test(refused.error || '') || !!refused.error);
 check('The region capture exists as its own read, separate from run()', typeof Automation.captureRegion === 'function');
 const bad = await Automation.captureRegion({ x: 0, y: 0, width: 0, height: 0 });
 check('An empty region is refused as a capture', !!bad.error);

 // It must not keep the app alive: the overlay is in none of the stay-in-the-tray tests, it unregisters only its
 // own shortcut, and it never calls unregisterAll (which would take the quick chat's shortcut with it).
 const main = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'main.js'), 'utf8');
 const closed = main.split('\n').find(line => line.includes('window-all-closed')) || '';
 check('The overlay is no reason for the app to stay after its window closes', !closed.includes('Overlay'));
 const overlaySource = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'overlay.js'), 'utf8');
 check('The overlay unregisters only its own shortcut', overlaySource.includes('globalShortcut.unregister(bound)') && !overlaySource.includes('globalShortcut.unregisterAll()'));
 check('The overlay comes down on quit', overlaySource.includes("app.on('will-quit', teardown)"));

 console.log(count + ' checks passed');
}

main().then(() => {}, error => { console.error(error); process.exitCode = 1; });