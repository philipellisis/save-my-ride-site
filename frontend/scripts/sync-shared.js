// Keeps public/ copies of the repo's shared files in sync with their single source of truth
// (../shared/) so they're never hand-edited in two places.
const { copyFileSync } = require('node:fs');
const { join } = require('node:path');

const shared = join(__dirname, '..', '..', 'shared');
const pub = join(__dirname, '..', 'public');

for (const file of ['repair-catalog.json', 'membership-agreement.html']) {
  copyFileSync(join(shared, file), join(pub, file));
  console.log(`Synced ${file} from shared/ into public/`);
}
