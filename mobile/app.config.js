const appJson = require('./app.json').expo;

module.exports = {
  expo: {
    ...appJson,
    owner: 'melon241',
    plugins: [...(appJson.plugins ?? []), '@maplibre/maplibre-react-native'],
    updates: {
      url: 'https://u.expo.dev/8c5550fc-8041-47c4-9413-4151d6568f6a',
    },
    runtimeVersion: {
      policy: 'appVersion',
    },
    extra: {
      ...appJson.extra,
      eas: {
        ...appJson.extra?.eas,
        projectId: '8c5550fc-8041-47c4-9413-4151d6568f6a',
      },
    },
  },
};
