// Set these to your own GitHub owner and release-only repository before
// publishing updates. The app id is used by installers and the data directory.
const releaseOwner = 'your-github-name';
const releaseRepository = 'OPENBAKA-releases';

module.exports = {
  id: 'com.example.kakabaka',
  releaseOwner,
  releaseRepository,
  releasePage: `https://github.com/${releaseOwner}/${releaseRepository}/releases`,
  releaseList: `https://api.github.com/repos/${releaseOwner}/${releaseRepository}/releases?per_page=30`,
};
