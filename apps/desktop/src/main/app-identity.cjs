const { repository } = require('./release-info.cjs');
const [releaseOwner, releaseRepository] = repository.split('/');

module.exports = {
  id: 'io.github.leconio.openbaka',
  releaseOwner,
  releaseRepository,
  releasePage: `https://github.com/${releaseOwner}/${releaseRepository}/releases`,
  releaseList: `https://api.github.com/repos/${releaseOwner}/${releaseRepository}/releases?per_page=30`,
};
