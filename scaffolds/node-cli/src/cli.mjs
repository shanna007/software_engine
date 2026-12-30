#!/usr/bin/env node
/** 解析 --name 与 --shout 参数并输出问候。 */
export function parseArgs(argv) {
  const out = {name: 'world', shout: false};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--name') out.name = argv[++i] ?? out.name;
    else if (argv[i] === '--shout') out.shout = true;
  }
  return out;
}
export function greet(name, shout = false) {
  const text = 'Hello, ' + name + '!';
  return shout ? text.toUpperCase() : text;
}
if (process.argv[1] && process.argv[1].endsWith('cli.mjs')) {
  const opts = parseArgs(process.argv.slice(2));
  console.log(greet(opts.name, opts.shout));
}
