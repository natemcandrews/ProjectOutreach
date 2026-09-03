const path = require('path');

// Where the app's JSON state files live. Defaults to the repo root so local
// development is unchanged; containers set DATA_DIR to a mounted volume.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..');

module.exports = { DATA_DIR };
