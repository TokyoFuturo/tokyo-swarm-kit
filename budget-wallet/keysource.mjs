// How the HOLDER hands a key to the budget wallet. Tokyo and this kit never hold it.
//   fromEnvVar("NAME")  : reads the key from an environment variable of your own process.
//   fromKeyFile(path)   : reads a file you point to (the key on line 1, hex). The kit never prints, logs or copies it.
// Prefer a fresh wallet funded with only the budget. Never reuse a wallet that holds more.
import { Wallet } from "ethers";
import { readFileSync } from "node:fs";
export function fromEnvVar(name, provider) {
  const v = process.env[name]; if (!v) throw new Error(`${name} is not set in this process`);
  return new Wallet(v.trim(), provider);
}
export function fromKeyFile(path, provider) {
  const v = readFileSync(path, "utf8").split(/\r?\n/)[0].trim();
  return new Wallet(v, provider);
}
