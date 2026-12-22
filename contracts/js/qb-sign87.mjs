// node qb-sign87.mjs <32-byte seed hex> <message hex> <context hex> -> abi.encode(bytes key of 67,680 bytes, bytes signature of 4,627 bytes)
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { ethers } from 'ethers';
import { publicKeyToBlob87 } from './mldsa87.js';
const [seed, msg, ctx] = process.argv.slice(2);
const { publicKey, secretKey } = ml_dsa87.keygen(ethers.getBytes(seed));
const sig = ml_dsa87.sign(ethers.getBytes(msg), secretKey, { context: ethers.getBytes(ctx) });
process.stdout.write(ethers.AbiCoder.defaultAbiCoder().encode(['bytes', 'bytes'], [publicKeyToBlob87(publicKey), sig]));
