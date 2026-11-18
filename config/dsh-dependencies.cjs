const { posix } = require('node:path');

const dshCli = 'node_modules/@deepseek-ai/dsh';
const omittedProfiles = new Set([
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-experimental-inspector-profile',
]);

function resolveDependency(packages, owner, name) {
  for (let directory = owner; directory && directory !== '.'; directory = posix.dirname(directory)) {
    if (posix.basename(directory) === 'node_modules') continue;
    const candidate = `${directory}/node_modules/${name}`;
    if (packages[candidate]) return candidate;
  }
  const candidate = `node_modules/${name}`;
  return packages[candidate] ? candidate : undefined;
}

function reachablePackages(packages, skipProfiles, omittedDependencies = [], omittedEdges = {}) {
  const reached = new Set();
  function visit(owner) {
    if (owner === undefined || reached.has(owner)) return;
    reached.add(owner);
    const { dependencies, optionalDependencies, peerDependencies } = packages[owner];
    for (const name of Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies })) {
      if (omittedDependencies.includes(name)) continue;
      if (omittedEdges[owner]?.includes(name)) continue;
      if (skipProfiles && owner === dshCli && omittedProfiles.has(name)) continue;
      visit(resolveDependency(packages, owner, name));
    }
  }
  for (const owner of Object.keys(packages)) {
    if (!owner.split('/').includes('node_modules')) visit(owner);
  }
  return reached;
}

module.exports = function dshDependencyExclusions(
  packages,
  { omittedDependencies = [], omittedEdges = {} } = {},
) {
  // OPENBAKA launches the SDK profile. Recheck the profile split when upgrading DSH.
  if (packages[dshCli]?.version !== '0.2.1-rc.5') return [];
  const kept = reachablePackages(packages, true, omittedDependencies, omittedEdges);
  return [...reachablePackages(packages, false)]
    .filter((file) => file.startsWith('node_modules/') && !kept.has(file))
    .filter((file) => ![...kept].some((dependency) => dependency.startsWith(`${file}/node_modules/`)))
    .sort()
    .map((file) => `${file.slice('node_modules/'.length)}{,/**}`);
};
module.exports.omittedProfiles = [...omittedProfiles];
