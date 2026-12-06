import { cpus } from "node:os";
import { Worker } from "node:worker_threads";
import bcrypt from "bcryptjs";

type HashResult = { index: number; hash: string };

const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const bcrypt = require(workerData.bcryptPath);
(async () => {
  const results = [];
  for (const item of workerData.items) {
    results.push({ index: item.index, hash: await bcrypt.hash(item.password, workerData.rounds) });
  }
  parentPort.postMessage(results);
})().catch((error) => { throw error; });
`;

function runWorker(items: Array<{ index: number; password: string }>, rounds: number) {
  return new Promise<HashResult[]>((resolve, reject) => {
    const worker = new Worker(workerSource, {
      eval: true,
      workerData: { items, rounds, bcryptPath: require.resolve("bcryptjs") },
    });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code !== 0) reject(new Error(`Password hashing worker stopped with code ${code}`));
    });
  });
}

export async function hashPasswordBatch(passwords: string[], rounds = 10) {
  if (!passwords.length) return [];
  const workerCount = Math.min(passwords.length, 4, Math.max(1, cpus().length - 1));
  const buckets = Array.from({ length: workerCount }, () => [] as Array<{ index: number; password: string }>);
  passwords.forEach((password, index) => buckets[index % workerCount].push({ index, password }));
  try {
    const results = (await Promise.all(buckets.map((items) => runWorker(items, rounds)))).flat();
    return results.sort((left, right) => left.index - right.index).map((result) => result.hash);
  } catch (error) {
    console.error("Parallel password hashing unavailable; using the safe sequential fallback", error);
    const hashes: string[] = [];
    for (const password of passwords) hashes.push(await bcrypt.hash(password, rounds));
    return hashes;
  }
}
