// An Electron main process for the smoke seed, which runs outside Electron. It points userData at IDX_CHART_USER_DATA as the app
// does, so the seed's safeStorage.encryptString (through Playwright's evaluate) uses the key the app will find in that folder.
const { app } = require('electron');
const { resolve } = require('node:path');

app.setPath('userData', resolve(process.env.IDX_CHART_USER_DATA));
