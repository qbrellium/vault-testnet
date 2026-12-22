// The ZKNox key encoders only call ethers.hexlify; this shim keeps ethers out of the page bundle.
const hexlify = (b) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const ethers = { hexlify };
