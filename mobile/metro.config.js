const path = require('path')
const { getDefaultConfig } = require('expo/metro-config')
const withBareKit = require('expo-bare-kit/metro')

const root = path.resolve(__dirname, '..')
const config = getDefaultConfig(__dirname)

// The page and the core live one directory up, shared with the desktop app.
config.watchFolders = [root]
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, 'node_modules'),
  path.resolve(root, 'node_modules')
]

module.exports = withBareKit(config)
