// Converts an older 24-word backup of a vault key into the backup code the page uses now.
// Same key, different writing. Run it on your own machine, offline:
//
//   npm install
//   node tools/words-to-code.mjs
//
// It asks for the words on the keyboard, prints the code, and stores nothing. Write the code on paper,
// then clear the screen. Never paste the words or the code into a website, a chat or a form.
import readline from 'node:readline/promises';
import { seedFromWords } from './legacy-words.mjs';
import { codeFromSeed, seedFromCode, toHex } from '../src/core.mjs';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const words = await rl.question('Type the 24 words of the old vault-key backup, then Enter:\n');
rl.close();
try {
  const seed = seedFromWords(words);
  const code = codeFromSeed(seed);
  if (toHex(seedFromCode(code)) !== toHex(seed)) throw new Error('self-check failed');
  console.log('\nBackup code for the same key (14 groups of 4):\n\n  ' + code + '\n\nWrite it on paper, then clear this screen.');
} catch (e) {
  console.error('\nCould not convert: ' + e.message);
  process.exitCode = 1;
}
