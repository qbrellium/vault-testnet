// For the contract interop test (forge FFI). Never used by the page.
// node cli.mjs register <level> "<24 words>" <chainId> <vault> <account>
// node cli.mjs withdraw <level> "<24 words>" <chainId> <vault> <account> <to> <amount> <nonce> <deadline>
// prints abi.encode(bytes pk, bytes sig) as hex
import { seedFromPhrase, keyFromSeed, sign, registerMessage, withdrawMessage, word, concat, toHex } from './src/core.mjs';
const [action, level, phrase, chainId, vault, account, to, amount, nonce, deadline] = process.argv.slice(2);
const key = keyFromSeed(level, seedFromPhrase(phrase));
const msg = action === 'register'
  ? registerMessage({ chainId, vault, account, level: Number(level), pkHash: key.pkHash })
  : withdrawMessage({ chainId, vault, account, to, amount, nonce, deadline });
const sig = sign(key, msg);
const pad = (b) => concat([b, new Uint8Array((32 - (b.length % 32)) % 32)]);
const a = concat([word(key.pk.length), pad(key.pk)]);
process.stdout.write(toHex(concat([word(64), word(64 + a.length), a, word(sig.length), pad(sig)])));
