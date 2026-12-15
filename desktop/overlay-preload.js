'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Point at App's own pages (overlay.html, overlay-select.html): the button asks for selection mode or says how far
// it was dragged, and the selection window sends back the rectangle in its own CSS pixels, or that it was cancelled.
contextBridge.exposeInMainWorld('overlayPoint', {
 select: () => ipcRenderer.send('overlay:select'),
 drag: (phase, dx = 0, dy = 0) => ipcRenderer.send('overlay:drag', phase, dx, dy),
 picked: rect => ipcRenderer.send('overlay:picked', rect),
 cancel: () => ipcRenderer.send('overlay:cancel'),
});
