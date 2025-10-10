import { existsSync, readFileSync } from 'node:fs';

const registries = new Set();
let requiresToken = false;

function addRegistry(value) {
  if (typeof value !== 'string') {
    return;
  }
  const match = value.match(/^[^:]+:\/\/(.*)$/);
  const registry = match ? match[1] : value;
  const host = registry.replace(/^\/\//, '').replace(/\/.*$/, '');
  if (!host) {
    return;
  }
  registries.add(host);
  if (host !== 'registry.npmjs.org') {
    requiresToken = true;
  }
}

function inspectDependencies(deps) {
  if (!deps) {
    return;
  }
  for (const value of Object.values(deps)) {
    if (typeof value !== 'string') {
      continue;
    }
    if (/https?:\/\//.test(value)) {
      addRegistry(value);
    }
    if (/npm\.pkg\.github\.com/.test(value)) {
      addRegistry('https://npm.pkg.github.com');
    }
  }
}

if (existsSync('.npmrc')) {
  const content = readFileSync('.npmrc', 'utf8');
  if (/_authToken|NPM_TOKEN|always-auth/.test(content)) {
    requiresToken = true;
  }
  const hostPattern = /^\s*\/\/([^\/:]+(?::\d+)?)\//gm;
  let match;
  while ((match = hostPattern.exec(content)) !== null) {
    addRegistry(match[1]);
  }
  const scopedPattern = /^\s*[^=]+=:?\s*https?:\/\/(.*)$/gm;
  while ((match = scopedPattern.exec(content)) !== null) {
    addRegistry(match[1]);
  }
}

if (existsSync('package.json')) {
  try {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    inspectDependencies(pkg.dependencies);
    inspectDependencies(pkg.devDependencies);
    inspectDependencies(pkg.optionalDependencies);
    if (pkg?.publishConfig?.registry) {
      addRegistry(pkg.publishConfig.registry);
    }
    if (pkg?.registry) {
      addRegistry(pkg.registry);
    }
  } catch (error) {
    console.warn('Unable to parse package.json for registry detection:', error);
  }
}

if (!requiresToken && registries.size === 0) {
  addRegistry('https://registry.npmjs.org');
}

console.log(`requires_token=${requiresToken ? 'true' : 'false'}`);
console.log(`registries=${Array.from(registries).join(',')}`);
