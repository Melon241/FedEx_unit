const appJson = require('./app.json').expo;

const googleMapsApiKey =
  process.env.GOOGLE_MAPS_API_KEY || process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY;

module.exports = {
  expo: {
    ...appJson,
    owner: 'melon241',
    extra: {
      ...appJson.extra,
      eas: {
        ...appJson.extra?.eas,
        projectId: '8c5550fc-8041-47c4-9413-4151d6568f6a',
      },
    },
    android: {
      ...appJson.android,
      ...(googleMapsApiKey
        ? {
            config: {
              ...appJson.android?.config,
              googleMaps: { apiKey: googleMapsApiKey },
            },
          }
        : {}),
    },
  },
};
