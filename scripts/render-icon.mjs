// Renders build/icon.svg to build/icon.png (512 x 512, transparent corners), which electron-builder turns into the Windows
// icon. Run it after changing the SVG, from idx-chart/:
//   npx electron scripts/render-icon.mjs
// It draws the SVG on a canvas in Electron's own Chromium, so it needs no image library.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';

const SIZE = 512;
const root = join(import.meta.dirname, '..');
const svgUrl = `data:image/svg+xml;base64,${readFileSync(join(root, 'build', 'icon.svg')).toString('base64')}`;

const draw = `new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = c.height = ${SIZE};
    c.getContext('2d').drawImage(img, 0, 0, ${SIZE}, ${SIZE});
    resolve(c.toDataURL('image/png'));
  };
  img.onerror = () => reject(new Error('the SVG did not load'));
  img.src = ${JSON.stringify(svgUrl)};
})`;

app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false });
    await win.loadURL('data:text/html,<!doctype html><title>icon</title>');
    const png = String(await win.webContents.executeJavaScript(draw));
    writeFileSync(join(root, 'build', 'icon.png'), Buffer.from(png.slice(png.indexOf(',') + 1), 'base64'));
    console.log(`wrote build/icon.png (${SIZE} x ${SIZE})`);
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  }
  app.quit();
});
