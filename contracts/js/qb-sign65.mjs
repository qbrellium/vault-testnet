// node qb-sign65.mjs <32-byte seed hex> <message hex> <context hex> -> abi.encode(bytes key of 38,112 bytes, bytes signature of 3,309 bytes)
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ethers } from 'ethers';
import { publicKeyToBlob65 } from './mldsa65.js';
const [seed, msg, ctx] = process.argv.slice(2);
const { publicKey, secretKey } = ml_dsa65.keygen(ethers.getBytes(seed));
const sig = ml_dsa65.sign(ethers.getBytes(msg), secretKey, { context: ethers.getBytes(ctx) });
process.stdout.write(ethers.AbiCoder.defaultAbiCoder().encode(['bytes', 'bytes'], [publicKeyToBlob65(publicKey), sig]));
