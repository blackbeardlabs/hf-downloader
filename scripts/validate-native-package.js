const fs = require('fs');
const path = require('path');
const { inspectNativeBinary } = require('./build-all');

function findNativeModules(root) {
  const results = [];
  const visit = (directory) => {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(entryPath);
      else if (entry.isFile() && entry.name === 'better_sqlite3.node') results.push(entryPath);
    }
  };
  visit(root);
  return results.sort();
}

function parseArgs(argv) {
  const options = {
    dist: path.resolve('dist'),
    platform: process.platform,
    arch: process.arch
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--dist') options.dist = path.resolve(argv[++index]);
    else if (argument === '--platform') options.platform = argv[++index];
    else if (argument === '--arch') options.arch = argv[++index];
    else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!options.platform || !options.arch) {
    throw new Error('Expected --platform and --arch values');
  }
  return options;
}

function validateNativePackage({
  dist = path.resolve('dist'),
  platform = process.platform,
  arch = process.arch
} = {}) {
  const modules = findNativeModules(dist);
  if (!modules.length) {
    throw new Error(`No packaged better_sqlite3.node files found under ${dist}`);
  }
  for (const modulePath of modules) {
    const actual = inspectNativeBinary(fs.readFileSync(modulePath));
    if (actual.platform !== platform || actual.arch !== arch) {
      throw new Error(
        `Wrong packaged better-sqlite3 binary in ${modulePath}: ` +
        `expected ${platform}/${arch}, found ${actual.platform}/${actual.arch}`
      );
    }
    console.log(`Verified ${modulePath}: ${actual.platform}/${actual.arch}`);
  }
  return modules;
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2));
    validateNativePackage(options);
    console.log(`Validated packaged native module(s) for ${options.platform}/${options.arch}.`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

module.exports = { findNativeModules, parseArgs, validateNativePackage };
