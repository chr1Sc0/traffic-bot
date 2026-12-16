// Scope: configuration for authorized lab traffic and customer-consented PoCs.
// Public configuration API. Require it as config/index: a bare require of the config
// directory would load the repository's config.json instead.
const { helpText } = require('./schema');
const { resolveConfig, resolveSettings, loadConfiguration } = require('./sources');
const { validateUrls, loadUrls, resolveJourneyInputs } = require('./urls');

module.exports = {
  resolveConfig,
  resolveSettings,
  loadConfiguration,
  validateUrls,
  loadUrls,
  resolveJourneyInputs,
  helpText
};
