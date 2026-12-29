import { readFileSync } from "node:fs";

const json = path => JSON.parse(readFileSync(path, "utf8"));
const version = json("package.json").version;
const tauri = json("src-tauri/tauri.conf.json").version;
const cargo = readFileSync("src-tauri/Cargo.toml", "utf8").match(/^version\s*=\s*"([^"]+)"/m)?.[1];
const lock = json("package-lock.json").packages?.[""]?.version;
const cargoLock = readFileSync("src-tauri/Cargo.lock", "utf8")
  .match(/\[\[package\]\]\s*name\s*=\s*"gaming-hub"\s*version\s*=\s*"([^"]+)"/)?.[1];
if (!/^\d+\.\d+\.\d+$/.test(version) || [tauri, cargo, lock, cargoLock].some(v => v !== version)) {
  throw new Error("Les versions de package.json, package-lock.json, Cargo.toml, Cargo.lock et tauri.conf.json doivent correspondre.");
}
const tag = process.argv[2];
if (tag && tag !== `v${version}`) throw new Error(`Le tag ${tag} ne correspond pas à v${version}.`);
console.log(`Version vérifiée : ${version}`);
