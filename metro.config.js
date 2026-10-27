const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// Face models ship as bundled .tflite assets (react-native-fast-tflite).
config.resolver.assetExts.push('tflite');

module.exports = config;
