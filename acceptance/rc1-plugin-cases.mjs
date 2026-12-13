export const pluginMethods = {
  pluginManager: [
    'listBundles', 'listPlugins', 'listVersionExemptions', 'registries', 'inspect', 'listVersions',
    'readBundleDetail', 'waitForInstall', 'setVersionExemption', 'setPluginEnabled', 'setBundleEnabled',
    'installBundle', 'updateBundle', 'removeBundle', 'cancelInstall',
  ],
  pluginInventory: ['list'],
  pluginRegistryProbe: ['fastest'],
  actionCards: ['act'],
  pluginRecommendations: ['describe'],
};

export const cardSample = {
  prose: 'M10 visible answer',
  code: 'm10_visible_code',
  hidden: 'm10_private_card_marker',
};
