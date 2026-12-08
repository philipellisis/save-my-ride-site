// Keeps backend copies of the repo's shared files in sync with their single source of truth
// (../../shared/). These have to be real copies INSIDE backend/, not cross-boundary relative imports,
// because `sam build` only copies the CodeUri directory (backend/) into its isolated build scratch
// dir. It never sees sibling folders like shared/.
const { copyFileSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const shared = join(__dirname, '..', '..', 'shared');
const lib = join(__dirname, '..', 'src', 'lib');

copyFileSync(join(shared, 'repair-catalog.json'), join(lib, 'repair-catalog.json'));
console.log('Synced repair-catalog.json from shared/ into backend/src/lib/');

// esbuild has no loader for .html, so the agreement template is wrapped in JSON for a plain import.
const agreement = readFileSync(join(shared, 'membership-agreement.html'), 'utf8');
writeFileSync(join(lib, 'membership-agreement.json'), JSON.stringify({ html: agreement }) + '\n');
console.log('Synced membership-agreement.html from shared/ into backend/src/lib/membership-agreement.json');
