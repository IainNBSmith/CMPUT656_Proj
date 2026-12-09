// Writes the participant list used by STUDY_MODE: IDs P-01 to P-NN, half randomly assigned to
// counterfactuals and half not. With an odd number, the extra participant's condition is random.
//
//   node scripts/assign-participants.js 10            writes participants.csv
//   node scripts/assign-participants.js 10 --force    replaces an existing list
//
// The file is participants.csv in this project, or PARTICIPANTS_CSV when that is set.

import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const force = args.includes('--force');
const count = Number(args.find((arg) => arg !== '--force'));

if (!Number.isInteger(count) || count < 1) {
  console.error('Give the number of participants, e.g. node scripts/assign-participants.js 10');
  process.exit(1);
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.resolve(process.env.PARTICIPANTS_CSV || path.join(root, 'participants.csv'));

// Replacing a list in use would lose the record of who was in which condition.
if (fs.existsSync(file) && !force) {
  console.error(`${file} already exists. Add --force to replace it.`);
  process.exit(1);
}

// Half true and half false, the odd one decided by a coin flip, then shuffled (Fisher-Yates).
const half = Math.floor(count / 2);
const conditions = [...Array(half).fill(true), ...Array(half).fill(false)];
if (count % 2 === 1) conditions.push(randomInt(2) === 1);
for (let i = conditions.length - 1; i > 0; i -= 1) {
  const j = randomInt(i + 1);
  [conditions[i], conditions[j]] = [conditions[j], conditions[i]];
}

const width = Math.max(2, String(count).length); // P-01 ... P-10, or P-001 ... P-100
const rows = conditions.map((condition, index) => `P-${String(index + 1).padStart(width, '0')},${condition}`);
fs.writeFileSync(file, `participant_id,counterfactual\n${rows.join('\n')}\n`);

const shown = conditions.filter(Boolean).length;
console.log(`Wrote ${count} participants to ${file}`);
console.log(`  with counterfactuals: ${shown}, without: ${count - shown}`);
