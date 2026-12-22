import process from 'node:process';

const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
const required = {major: 24, minor: 4};
if (major < required.major || (major === required.major && minor < required.minor)) {
  console.error([
    `当前 Node.js 版本：${process.versions.node}`,
    `项目要求：Node.js >= ${required.major}.${required.minor}.0`,
    '请切换到 Node.js 24.4 或更新的 24.x LTS，再重新运行 npm run setup / typecheck / verify:gates / test。',
    'Windows 可使用 nvm-windows：nvm install 24.12.0；nvm use 24.12.0。',
  ].join('\\n'));
  process.exit(1);
}
console.log(`Node.js ${process.versions.node} 满足项目运行要求。`);
