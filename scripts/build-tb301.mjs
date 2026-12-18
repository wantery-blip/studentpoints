import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const output = resolve(process.argv[2] || '../outputs/TB301 查分（全班成長卡）.exe');
const work = resolve('../work/tb301-desktop');
mkdirSync(work, { recursive: true });
const demo = resolve(work, 'demo.json');
writeFileSync(demo, JSON.stringify({
  students: [18, 44, 96, 125, 205, 336, 487, 615, 780].map((score, index) => ({
    seat: String(index + 1), name: ['林○安', '陳○晴', '王○宇'][index % 3],
    availablePoints: score - 10, performanceTotal: score, rank: 9 - index,
    stage: [1, 2, 4, 5, 7, 10, 13, 15, 18][index]
  }))
}));

const assets = {
  'classroom.html': resolve('server/tb301-classroom.html'),
  'demo.json': demo,
  'images/leaves.png': resolve('public/forest-assets/student-card-leaves-top-right.png'),
  'images/grass-left.png': resolve('public/forest-assets/student-card-grass-bottom-left.png'),
  'images/grass-right.png': resolve('public/forest-assets/student-card-grass-bottom-right.png')
};
for (let stage = 1; stage <= 18; stage++) {
  const number = String(stage).padStart(2, '0');
  assets[`images/stage-${number}.png`] = resolve(`public/forest-assets/growth-stages-18/student-growth-stage-${number}.png`);
}
const config = resolve(work, 'sea.json');
writeFileSync(config, JSON.stringify({
  main: resolve('server/tb301-desktop.mjs'), mainFormat: 'module', output, assets,
  execArgvExtension: 'none', disableExperimentalSEAWarning: true
}));
const result = spawnSync(process.execPath, [`--build-sea=${config}`], { stdio: 'inherit' });
process.exitCode = result.status ?? 1;
